//! Alfred Script Filter JSON for the workflow in `alfred/`, and the actions its rows run.

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{Value, json};

use crate::browser::capitalized;
use crate::cli::tree_order;
use crate::client::{
    ApiError, call, call_ok, connect_hint, idempotency_key, load_token, pending_pairing, request_pairing,
};
use crate::host::{browser_in_messages, read_status, running_host};
use crate::program::program_path;
use crate::protocol::{Error, Result, str_field};
use crate::render::{Outcome, action_summary, ago, clean, date_time, host_of, now_ms};

const SEARCH_LIMIT: u64 = 50;
const SUBMIT_WAIT_MS: u64 = 3000;

pub fn run(raw: &[String]) -> i32 {
    let (client, raw) = match raw {
        [flag, name, rest @ ..] if flag == "--client" => (name.clone(), rest),
        _ => ("alfred".to_owned(), raw),
    };
    let Some((command, rest)) = raw.split_first() else {
        eprintln!("usage: context-tree alfred tabs|contexts|tab-actions|run ...");
        return 2;
    };
    let query = rest.join(" ");
    let alfred = Alfred::new(client);
    let output = match command.as_str() {
        "tabs" => alfred.filter(|alfred| alfred.tabs(&query)),
        "contexts" => alfred.filter(|alfred| alfred.contexts(&query)),
        "tab-actions" => match rest {
            [context, tab, more @ ..] => alfred.filter(|alfred| alfred.tab_actions(context, tab, &more.join(" "))),
            _ => {
                eprintln!("usage: context-tree alfred tab-actions CONTEXT TAB_ID [QUERY]");
                return 2;
            }
        },
        "run" => alfred.run_action(rest),
        _ => {
            eprintln!("usage: context-tree alfred tabs|contexts|tab-actions|run ...");
            return 2;
        }
    };
    let mut out = std::io::stdout();
    let _ = writeln!(out, "{output}");
    0
}

struct Alfred {
    client: String,
    icon: Option<Value>,
    /// What messages call the browser. One list can name it in every row.
    browser: String,
}

fn item(title: &str, subtitle: &str) -> Value {
    json!({"title": title, "subtitle": subtitle, "valid": false})
}

fn items(list: Vec<Value>) -> Value {
    json!({"skipknowledge": true, "items": list})
}

fn words_match(query: &str, text: &str) -> bool {
    let text = text.to_lowercase();
    query.to_lowercase().split_whitespace().all(|word| text.contains(word))
}

fn note_excerpt(note: &str, query: &str) -> String {
    let text: String = note.split_whitespace().collect::<Vec<_>>().join(" ");
    let chars: Vec<char> = text.chars().collect();
    let lower = text.to_lowercase();
    let first = query
        .to_lowercase()
        .split_whitespace()
        .filter_map(|word| lower.find(word))
        .min()
        .map_or(0, |byte| lower[..byte].chars().count());
    let start = first.saturating_sub(18).min(chars.len());
    let end = (start + 100).min(chars.len());
    let body: String = chars[start..end].iter().collect();
    format!(
        "{}{}{}",
        if start > 0 { "…" } else { "" },
        clean(&body, 100),
        if end < chars.len() { "…" } else { "" }
    )
}

/// Fields of a `run` argument. Alfred passes one string, so the rows join fields with tabs.
fn join(fields: &[&str]) -> String {
    fields
        .iter()
        .map(|field| field.replace(['\t', '\n', '\r'], " "))
        .collect::<Vec<_>>()
        .join("\t")
}

/// The Firefox that runs Context Tree: the host records its parent app; otherwise the usual install paths.
fn firefox_app() -> Option<String> {
    if let Some(status) = read_status()
        && let Some(browser) = str_field(&status, "browser")
        && browser.ends_with(".app")
        && Path::new(browser).exists()
    {
        return Some(browser.to_owned());
    }
    let home = crate::paths::home();
    ["Firefox.app", "Firefox Developer Edition.app", "Firefox Nightly.app"]
        .iter()
        .flat_map(|name| {
            [
                Path::new("/Applications").join(name),
                home.join("Applications").join(name),
            ]
        })
        .find(|path| path.exists())
        .map(|path| path.to_string_lossy().into_owned())
}

const NOT_CONNECTED: &str = "Context Tree is not connected";

/// The browser is not running, or its host stopped. The reason can be long, and `doctor` has it.
fn not_reachable(message: &str) -> bool {
    running_host().is_none() || message.ends_with(&connect_hint())
}

fn doctor_command() -> String {
    format!("{} doctor", program_path())
}

/// Ends with the command, which is easier to copy by hand there.
fn start_or_run(command: &str) -> String {
    format!("Start {}, or in a terminal, run: {command}", browser_in_messages())
}

/// The output a Run Script hands to the workflow's Conditional: Large Type, a notification, or nothing.
fn workflow_output(kind: &str, text: &str) -> Value {
    json!({"alfredworkflow": {"arg": text, "variables": {"ct_output": kind}}})
}

impl Alfred {
    fn new(client: String) -> Alfred {
        let icon = firefox_app().map(|path| json!({"type": "fileicon", "path": path}));
        Alfred {
            client,
            icon,
            browser: browser_in_messages(),
        }
    }

    fn token(&self) -> Result<String> {
        load_token(&self.client)
    }

    fn with_icon(&self, mut row: Value) -> Value {
        if let Some(icon) = &self.icon {
            row["icon"] = icon.clone();
        }
        row
    }

    fn filter(&self, build: impl FnOnce(&Alfred) -> Result<Vec<Value>>) -> Value {
        match build(self) {
            Ok(list) => items(list),
            Err(error) => items(self.error_rows(&error)),
        }
    }

    fn error_rows(&self, error: &Error) -> Vec<Value> {
        match error {
            Error::NotAuthorized(message) => self.pairing_rows(message),
            Error::Unavailable(message) if not_reachable(message) => {
                let command = doctor_command();
                let mut row = item(NOT_CONNECTED, &start_or_run(&command));
                row["text"] = json!({"copy": command, "largetype": command});
                vec![row]
            }
            Error::Unavailable(message) => vec![item(NOT_CONNECTED, &clean(message, 300))],
            other => vec![item("Context Tree error", &clean(other.message(), 300))],
        }
    }

    /// The one command that pairs Alfred, also after its access was removed.
    fn pair_command(&self) -> String {
        format!("{} pair {}", program_path(), self.client)
    }

    fn pairing_rows(&self, message: &str) -> Vec<Value> {
        let command = self.pair_command();
        let Ok(token) = self.token() else {
            return vec![json!({
                "title": "Pair Alfred with Context Tree",
                "subtitle": format!("Return to ask {} for read access, then approve the code there. Or run: {command}", self.browser),
                "arg": "pair",
                "valid": true,
                "text": {"copy": command, "largetype": command},
            })];
        };
        if let Ok(Ok(status)) = call("client.status", json!({}), Some(&token)) {
            if status["state"] == "pending" {
                let code = status["code"].as_str().unwrap_or_default();
                return vec![json!({
                    "title": format!("Waiting for approval in {}: code {code}", self.browser),
                    "subtitle": "Compare the code in Context Tree Settings → Tools and agents and approve it.",
                    "valid": false,
                    "text": {"copy": code, "largetype": code},
                })];
            }
            // Paired, but this context or tab is outside what Alfred may read.
            return vec![item("Not allowed", &clean(message, 300))];
        }
        vec![json!({
            "title": "Pair Alfred with Context Tree again",
            "subtitle": format!("{} no longer accepts Alfred's token. Return to pair again, or run: {command}", capitalized(&self.browser)),
            "arg": "pair",
            "valid": true,
            "text": {"copy": command, "largetype": command},
        })]
    }

    fn tab_row(&self, context: &Value, tab: &Value, trail: &[String], query: &str, now: u64) -> Value {
        let context_id = context["id"].as_str().unwrap_or_default();
        let tab_id = tab["id"].as_str().unwrap_or_default();
        let url = tab["url"].as_str().unwrap_or_default();
        let title = clean(
            tab["title"].as_str().filter(|title| !title.is_empty()).unwrap_or(url),
            200,
        );
        let mut place = vec![clean(context["name"].as_str().unwrap_or_default(), 60)];
        place.extend(trail.iter().map(|title| clean(title, 40)));
        let mut details = vec![place.join(" › ")];
        if let Some(note) = tab["note"].as_str().filter(|note| !note.is_empty()) {
            details.push(format!("✎ {}", note_excerpt(note, query)));
        }
        details.push(host_of(url).to_owned());
        if tab["failed"].as_bool() == Some(true) {
            details.push("couldn't load".to_owned());
        }
        if let Some(opened) = tab["openedAt"].as_u64() {
            details.push(format!("opened {}", ago(opened, now)));
        }
        // Later than now, the clock was ahead then or is behind now, so the age would be wrong.
        if let Some(used) = tab["lastUsedAt"].as_u64().filter(|&used| used <= now + 60_000) {
            details.push(format!("used {}", ago(used, now)));
        }
        self.with_icon(json!({
            "uid": format!("{context_id}:{tab_id}"),
            "title": format!("{}{title}", if trail.is_empty() { "" } else { "↳ " }),
            "subtitle": details.join(" · "),
            "arg": join(&["focus", context_id, tab_id, url]),
            "autocomplete": format!("@{context_id}/{tab_id} "),
            "quicklookurl": url,
            "text": {"copy": url, "largetype": format!("{title}\n{url}")},
            "mods": {
                "cmd": {"arg": url, "subtitle": format!("Copy {url}"), "valid": true},
                "alt": {
                    "arg": join(&["close", context_id, tab_id]),
                    "subtitle": format!("Close this tab ({} asks you to approve unless changes are auto-approved)", self.browser),
                    "valid": true,
                },
            },
        }))
    }

    fn tabs(&self, query: &str) -> Result<Vec<Value>> {
        if let Some(rows) = self.action_query(query) {
            return rows;
        }
        if query.trim().is_empty() {
            return Ok(vec![item(
                "Search tabs",
                "Type a title, URL, context or note. Tab on a result shows its actions.",
            )]);
        }
        let token = self.token()?;
        let result = call_ok(
            "tab.search",
            json!({"query": query.trim(), "limit": SEARCH_LIMIT}),
            Some(&token),
        )?;
        let now = now_ms();
        let rows: Vec<Value> = result["tabs"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|hit| {
                let trail: Vec<String> = hit["trail"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect();
                self.tab_row(&hit["context"], &hit["tab"], &trail, query, now)
            })
            .collect();
        Ok(if rows.is_empty() {
            vec![item("No matching tabs", "Try fewer words.")]
        } else {
            rows
        })
    }

    /// `@CONTEXT/TAB rest` is the query a tab row autocompletes to with Tab: that tab's actions.
    fn action_query(&self, query: &str) -> Option<Result<Vec<Value>>> {
        let rest = query.strip_prefix('@')?;
        let (target, more) = rest.split_once(' ').unwrap_or((rest, ""));
        let (context, tab) = target.split_once('/')?;
        if context.is_empty() || tab.is_empty() {
            return None;
        }
        Some(self.tab_actions(context, tab, more))
    }

    fn sorted_contexts(&self, token: &str) -> Result<Vec<Value>> {
        let result = call_ok("context.list", json!({}), Some(token))?;
        let mut list = result["contexts"].as_array().cloned().unwrap_or_default();
        list.sort_by_key(|context| {
            (
                context["state"] != "open",
                context["name"].as_str().unwrap_or_default().to_lowercase(),
                context["id"].as_str().unwrap_or_default().to_owned(),
            )
        });
        Ok(list)
    }

    fn contexts(&self, query: &str) -> Result<Vec<Value>> {
        if let Some(rows) = self.action_query(query) {
            return rows;
        }
        let token = self.token()?;
        let list = self.sorted_contexts(&token)?;
        if list.is_empty() {
            return Ok(vec![item(
                "No contexts to show",
                "Name a window in Context Tree, or allow Alfred more contexts in Context Tree Settings.",
            )]);
        }
        let trimmed = query.trim_start();
        if let Some((number, rest)) = trimmed.split_once('/')
            && let Ok(number) = number.parse::<usize>()
        {
            let Some(context) = number.checked_sub(1).and_then(|index| list.get(index)) else {
                return Ok(vec![item("No such context", "Pick a context from the list.")]);
            };
            return self.browse(&token, context, rest.trim());
        }
        let rows: Vec<Value> = list
            .iter()
            .enumerate()
            .filter(|(index, context)| {
                words_match(
                    query,
                    &format!(
                        "{} {} {}",
                        index + 1,
                        context["name"].as_str().unwrap_or_default(),
                        context["note"].as_str().unwrap_or_default(),
                    ),
                )
            })
            .map(|(index, context)| self.context_row(index + 1, context, query))
            .collect();
        Ok(if rows.is_empty() {
            vec![item("No matching contexts", "")]
        } else {
            rows
        })
    }

    fn context_row(&self, number: usize, context: &Value, query: &str) -> Value {
        let id = context["id"].as_str().unwrap_or_default();
        let name = clean(context["name"].as_str().unwrap_or_default(), 80);
        let count = context["tabCount"].as_u64().unwrap_or(0);
        let tabs = if count == 1 {
            "1 tab".to_owned()
        } else {
            format!("{count} tabs")
        };
        let note = context["note"]
            .as_str()
            .filter(|note| !note.is_empty())
            .map(|note| format!("✎ {}", note_excerpt(note, query)));
        let open = join(&["open", id]);
        if context["state"] == "parked" {
            let mut details = vec!["Parked".to_owned(), tabs];
            if let Some(note) = note {
                details.push(note);
            }
            details.push("Return to open it, Tab to browse its tabs".to_owned());
            self.with_icon(json!({
                "uid": id,
                "title": name,
                "subtitle": details.join(" · "),
                "arg": open,
                "valid": true,
                "autocomplete": format!("{number}/"),
            }))
        } else {
            let mut details = vec![tabs];
            if let Some(note) = note {
                details.push(note);
            }
            details.push("Return or Tab to browse, ⌥Return to switch to its window".to_owned());
            self.with_icon(json!({
                "uid": id,
                "title": name,
                "subtitle": details.join(" · "),
                "valid": false,
                "autocomplete": format!("{number}/"),
                "mods": {"alt": {"arg": open, "subtitle": "Switch to this context's window", "valid": true}},
            }))
        }
    }

    fn browse(&self, token: &str, summary: &Value, query: &str) -> Result<Vec<Value>> {
        let id = summary["id"].as_str().unwrap_or_default();
        let context = call_ok("context.get", json!({"context": id}), Some(token))?;
        let tabs = context["tabs"].as_array().cloned().unwrap_or_default();
        let now = now_ms();
        let mut trail: Vec<String> = Vec::new();
        let mut rows = Vec::new();
        for (tab, depth) in tree_order(&tabs) {
            trail.truncate(depth);
            let title = tab["title"]
                .as_str()
                .filter(|title| !title.is_empty())
                .or(tab["url"].as_str())
                .unwrap_or_default();
            let text = format!(
                "{title} {} {} {} {}",
                tab["url"].as_str().unwrap_or_default(),
                trail.join(" "),
                context["name"].as_str().unwrap_or_default(),
                tab["note"].as_str().unwrap_or_default()
            );
            if words_match(query, &text) {
                rows.push(self.tab_row(&context, tab, &trail, query, now));
            }
            trail.push(title.to_owned());
        }
        Ok(if rows.is_empty() {
            vec![item("No matching tabs", "")]
        } else {
            rows
        })
    }

    fn tab_actions(&self, context_ref: &str, tab_id: &str, query: &str) -> Result<Vec<Value>> {
        let token = self.token()?;
        let context = call_ok("context.get", json!({"context": context_ref}), Some(&token))?;
        let tabs = context["tabs"].as_array().cloned().unwrap_or_default();
        let ordered = tree_order(&tabs);
        let Some(position) = ordered.iter().position(|(tab, _)| tab["id"] == tab_id) else {
            return Ok(vec![item("This tab is gone", "It was closed or moved. Search again.")]);
        };
        let (tab, depth) = ordered[position];
        let mut trail = Vec::new();
        let mut want = depth;
        for (ancestor, level) in ordered[..position].iter().rev() {
            if *level < want {
                trail.push(ancestor["title"].as_str().unwrap_or_default().to_owned());
                want = *level;
            }
        }
        trail.reverse();
        let can_write = matches!(
            call("client.status", json!({}), Some(&token)),
            Ok(Ok(status)) if status["scopes"]["write"] == true
        );
        let context_id = context["id"].as_str().unwrap_or(context_ref).to_owned();
        let prefix = format!("@{context_id}/{tab_id} ");
        let (sub, rest) = query.trim_start().split_once(' ').unwrap_or((query.trim(), ""));
        match sub {
            "move" => self.move_rows(&token, &context_id, tab_id, rest, can_write),
            "note" => Ok(self.note_rows(&context_id, tab, rest, can_write)),
            "info" => Ok(self.info_rows(&context, tab, &trail)),
            _ => {
                let rows = self.action_rows(&context, tab, &prefix, can_write);
                Ok(rows
                    .into_iter()
                    .filter(|row| words_match(query, row["title"].as_str().unwrap_or_default()))
                    .collect())
            }
        }
    }

    fn needs_write(&self, title: &str) -> Value {
        if let Some((_, status)) = pending_pairing(&self.client) {
            let code = status["code"].as_str().unwrap_or_default();
            return json!({
                "title": format!("Waiting for approval in {}: code {code}", self.browser),
                "subtitle": "Compare the code in Context Tree Settings → Tools and agents and approve it.",
                "valid": false,
                "text": {"copy": code, "largetype": code},
            });
        }
        json!({
            "title": title,
            "subtitle": format!("Alfred may only read. Return to ask {} for write access: approve the new code there.", self.browser),
            "arg": "pair-write",
            "valid": true,
        })
    }

    fn action_rows(&self, context: &Value, tab: &Value, prefix: &str, can_write: bool) -> Vec<Value> {
        let context_id = context["id"].as_str().unwrap_or_default();
        let tab_id = tab["id"].as_str().unwrap_or_default();
        let url = tab["url"].as_str().unwrap_or_default();
        let title = clean(
            tab["title"].as_str().filter(|title| !title.is_empty()).unwrap_or(url),
            120,
        );
        let note = tab["note"].as_str().unwrap_or_default();
        let mut rows = vec![self.with_icon(json!({
            "title": "Switch to tab",
            "subtitle": title,
            "arg": join(&["focus", context_id, tab_id, url]),
            "valid": true,
        }))];
        rows.push(if can_write {
            json!({
                "title": "Close tab",
                "subtitle": format!("Close “{title}”. {} asks you to approve unless changes are auto-approved.", capitalized(&self.browser)),
                "arg": join(&["close", context_id, tab_id]),
                "valid": true,
            })
        } else {
            self.needs_write("Close tab")
        });
        rows.push(json!({
            "title": "Move to…",
            "subtitle": "Pick another context for this tab and the tabs under it",
            "valid": false,
            "autocomplete": format!("{prefix}move "),
        }));
        rows.push(json!({
            "title": if note.is_empty() { "Add note…" } else { "Edit note…" },
            "subtitle": if note.is_empty() { "Type the note after “note”".to_owned() } else { format!("Now: {}", clean(note, 100)) },
            "valid": false,
            "autocomplete": format!("{prefix}note {}", note.split_whitespace().collect::<Vec<_>>().join(" ")),
        }));
        rows.push(json!({
            "title": "More info",
            "subtitle": "When it was opened and last used, its place in the tree, its note",
            "valid": false,
            "autocomplete": format!("{prefix}info"),
        }));
        rows.push(json!({
            "title": "Copy URL",
            "subtitle": url,
            "arg": join(&["copy", url]),
            "valid": true,
        }));
        rows
    }

    fn move_rows(
        &self,
        token: &str,
        context_id: &str,
        tab_id: &str,
        query: &str,
        can_write: bool,
    ) -> Result<Vec<Value>> {
        if !can_write {
            return Ok(vec![self.needs_write("Move to…")]);
        }
        let rows: Vec<Value> = self
            .sorted_contexts(token)?
            .iter()
            .filter(|context| context["id"] != context_id)
            .filter(|context| words_match(query, context["name"].as_str().unwrap_or_default()))
            .map(|context| {
                let id = context["id"].as_str().unwrap_or_default();
                let name = clean(context["name"].as_str().unwrap_or_default(), 80);
                self.with_icon(json!({
                    "title": format!("Move to “{name}”"),
                    "subtitle": format!("{} · moves the tab and the tabs under it", context["state"].as_str().unwrap_or_default()),
                    "arg": join(&["move", context_id, tab_id, id]),
                    "valid": true,
                }))
            })
            .collect();
        Ok(if rows.is_empty() {
            vec![item("No other contexts match", "")]
        } else {
            rows
        })
    }

    fn note_rows(&self, context_id: &str, tab: &Value, text: &str, can_write: bool) -> Vec<Value> {
        if !can_write {
            return vec![self.needs_write("Set note")];
        }
        let tab_id = tab["id"].as_str().unwrap_or_default();
        let text = text.trim();
        let current = tab["note"].as_str().unwrap_or_default();
        if text.is_empty() {
            if current.is_empty() {
                return vec![item("Type the note", "Return saves it on the tab.")];
            }
            return vec![json!({
                "title": "Remove the note",
                "subtitle": clean(current, 120),
                "arg": join(&["note", context_id, tab_id, ""]),
                "valid": true,
            })];
        }
        vec![json!({
            "title": format!("Set the note to “{}”", clean(text, 100)),
            "subtitle": format!("{} asks you to approve unless changes are auto-approved", capitalized(&self.browser)),
            "arg": join(&["note", context_id, tab_id, text]),
            "valid": true,
        })]
    }

    fn info_rows(&self, context: &Value, tab: &Value, trail: &[String]) -> Vec<Value> {
        let now = now_ms();
        let when = |key: &str| {
            tab[key]
                .as_u64()
                .map(|at| format!("{} ({})", date_time(at), ago(at, now)))
        };
        let context_line = format!(
            "{} ({})",
            context["name"].as_str().unwrap_or_default(),
            context["state"].as_str().unwrap_or_default()
        );
        let fields = [
            ("Title", tab["title"].as_str().map(str::to_owned)),
            ("URL", tab["url"].as_str().map(str::to_owned)),
            ("Context", Some(context_line)),
            ("Under", (!trail.is_empty()).then(|| trail.join(" › "))),
            ("Opened", when("openedAt")),
            ("Last used", when("lastUsedAt")),
            (
                "Note",
                tab["note"].as_str().filter(|note| !note.is_empty()).map(str::to_owned),
            ),
            (
                "Ids",
                Some(format!(
                    "{} {}",
                    context["id"].as_str().unwrap_or_default(),
                    tab["id"].as_str().unwrap_or_default()
                )),
            ),
        ];
        fields
            .into_iter()
            .filter_map(|(label, value)| {
                let value = value?;
                let shown = clean(&value, 300);
                Some(json!({
                    "title": shown,
                    "subtitle": format!("{label} · Return copies it"),
                    "arg": join(&["copy", &value]),
                    "valid": true,
                    "text": {"copy": value, "largetype": shown},
                }))
            })
            .collect()
    }

    fn run_action(&self, raw: &[String]) -> Value {
        let fields: Vec<String> = match raw {
            [one] if one.contains('\t') => one.split('\t').map(str::to_owned).collect(),
            _ => raw.to_vec(),
        };
        let fields: Vec<&str> = fields.iter().map(String::as_str).collect();
        let outcome = match fields.as_slice() {
            ["focus", context, tab, rest @ ..] => self.focus(context, tab, rest.first().copied().unwrap_or_default()),
            ["open", context] => self.open(context),
            ["close", context, tab] => self.submit(
                json!([{"type": "close", "context": context, "tabIds": [tab]}]),
                "Close a tab from Alfred",
            ),
            ["move", context, tab, destination] => self.submit(
                json!([{"type": "move", "source": context, "destination": destination, "tabIds": [tab], "includeDescendants": true}]),
                "Move a tab from Alfred",
            ),
            ["note", context, tab, note @ ..] => self.submit(
                json!([{"type": "note", "context": context, "tabId": tab, "note": note.join(" ")}]),
                "Edit a tab note from Alfred",
            ),
            ["copy", text @ ..] => copy(&text.join(" ")).map(|()| workflow_output("none", "")),
            ["pair"] => self.pair(false),
            ["pair-write"] => self.pair(true),
            _ => Err(Error::Usage(format!("Unknown Alfred action {:?}.", fields.first().unwrap_or(&"")))),
        };
        outcome.unwrap_or_else(|error| workflow_output("notify", &self.explain(&error)))
    }

    fn not_paired(&self) -> String {
        format!("Alfred is not paired. In a terminal, run: {}", self.pair_command())
    }

    fn explain(&self, error: &Error) -> String {
        match error {
            Error::NotAuthorized(message) => {
                match self.token().map(|token| call("client.status", json!({}), Some(&token))) {
                    Ok(Ok(Ok(status))) if status["state"] == "pending" => format!(
                        "Alfred waits for approval in {}: code {}",
                        self.browser,
                        status["code"].as_str().unwrap_or_default()
                    ),
                    Ok(Ok(Ok(_))) => format!(
                        "{} For changes, pick a write action in a tab's action list.",
                        clean(message, 200)
                    ),
                    // A notification shows only a few lines, so it has the command and nothing after it.
                    Err(Error::NotAuthorized(_)) => self.not_paired(),
                    Ok(Ok(Err(error))) if error.code == "unauthorized" => self.not_paired(),
                    _ => clean(message, 200),
                }
            }
            Error::Unavailable(message) if not_reachable(message) => {
                format!("{NOT_CONNECTED}. {}", start_or_run(&doctor_command()))
            }
            other => clean(other.message(), 300),
        }
    }

    fn focus(&self, context: &str, tab: &str, url: &str) -> Result<Value> {
        let token = self.token()?;
        match call("tab.focus", json!({"context": context, "tabId": tab}), Some(&token))? {
            Ok(_) => {
                activate_firefox(None);
                Ok(workflow_output("none", ""))
            }
            Err(error) if error.code == "not_found" && (url.starts_with("https://") || url.starts_with("http://")) => {
                activate_firefox(Some(url));
                Ok(workflow_output(
                    "notify",
                    "The tab is gone, so its URL opened in a new tab.",
                ))
            }
            Err(error) => Err(error.into_error()),
        }
    }

    fn open(&self, context: &str) -> Result<Value> {
        let token = self.token()?;
        call_ok("context.open", json!({"context": context}), Some(&token))?;
        activate_firefox(None);
        Ok(workflow_output("none", ""))
    }

    fn submit(&self, operations: Value, reason: &str) -> Result<Value> {
        let token = self.token()?;
        let params = json!({
            "operations": operations,
            "idempotencyKey": idempotency_key(),
            "wait": "approval",
            "waitMs": SUBMIT_WAIT_MS,
            "reason": reason,
            "onDisconnect": "keep",
        });
        let result = call("action.submit", params, Some(&token))?.map_err(|error: ApiError| error.into_error())?;
        let (summary, outcome) = action_summary(&result, &self.browser);
        Ok(match outcome {
            Outcome::Pending { code } => workflow_output(
                "largetype",
                &format!(
                    "Approve in {}\n{code}\nThe change runs once you approve it.",
                    self.browser
                ),
            ),
            _ => workflow_output("notify", &summary),
        })
    }

    fn pair(&self, write: bool) -> Result<Value> {
        let code = match pending_pairing(&self.client) {
            Some((_, status)) => status["code"].as_str().unwrap_or_default().to_owned(),
            None => request_pairing(&self.client, "Alfred", write)?.code,
        };
        let what = if write { "read and propose changes" } else { "read tabs" };
        Ok(workflow_output(
            "largetype",
            &format!(
                "Pairing code\n{code}\nApprove it in {} (Context Tree Settings → Tools and agents) to let Alfred {what}.",
                self.browser
            ),
        ))
    }
}

fn copy(text: &str) -> Result<()> {
    let mut child = Command::new("pbcopy").stdin(Stdio::piped()).spawn()?;
    if let Some(stdin) = child.stdin.as_mut() {
        stdin.write_all(text.as_bytes())?;
    }
    child.wait()?;
    Ok(())
}

/// Brings Firefox to the front (Firefox cannot raise itself above other apps on macOS), optionally opening a URL.
fn activate_firefox(url: Option<&str>) {
    if !cfg!(target_os = "macos") || std::env::var_os("CONTEXT_TREE_NO_ACTIVATE").is_some() {
        return;
    }
    let mut command = Command::new("open");
    match firefox_app() {
        Some(app) => command.args(["-a", &app]),
        None => command.args(["-b", "org.mozilla.firefox"]),
    };
    if let Some(url) = url {
        command.arg(url);
    }
    let _ = command.stdout(Stdio::null()).stderr(Stdio::null()).status();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_fields_never_contain_separators() {
        assert_eq!(join(&["note", "c", "t", "a\tb\nc"]), "note\tc\tt\ta b c");
    }

    #[test]
    fn note_excerpts_start_near_the_match() {
        let note = format!("{} needle and more", "word ".repeat(20));
        let excerpt = note_excerpt(&note, "needle");
        assert!(excerpt.starts_with('…') && excerpt.contains("needle"), "{excerpt}");
        assert_eq!(note_excerpt("short note", ""), "short note");
    }

    #[test]
    fn queries_match_every_word() {
        assert!(words_match("pull FIX", "Fix login pull request"));
        assert!(!words_match("pull merge", "Fix login pull request"));
        assert!(words_match("", "anything"));
    }

    #[test]
    fn context_row_shows_note_excerpt_in_subtitle() {
        // Alfred::new would look for the browser in the user's own host status file.
        let alfred = Alfred {
            client: "Alfred".into(),
            icon: None,
            browser: "Firefox".into(),
        };
        let open = json!({"id": "c1", "name": "Work", "state": "open", "tabCount": 3, "note": "Sprint 42\nAuth PRs"});
        let row = alfred.context_row(1, &open, "auth");
        assert!(
            row["subtitle"].as_str().unwrap().contains("✎ Sprint 42 Auth PRs"),
            "{row}"
        );
        let parked = json!({"id": "c2", "name": "Trip", "state": "parked", "tabCount": 1, "note": "Book train"});
        let parked_row = alfred.context_row(2, &parked, "");
        assert!(
            parked_row["subtitle"]
                .as_str()
                .unwrap()
                .contains("Parked · 1 tab · ✎ Book train"),
            "{parked_row}"
        );
        let empty = json!({"id": "c3", "name": "Docs", "state": "open", "tabCount": 2, "note": ""});
        let empty_row = alfred.context_row(3, &empty, "");
        assert!(!empty_row["subtitle"].as_str().unwrap().contains('✎'), "{empty_row}");
    }
}
