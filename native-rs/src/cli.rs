use std::fs;
use std::io::{self, Read, Write};
use std::thread;
use std::time::Duration;

use serde_json::{Value, json};

use crate::client::{
    ApiError, Pairing, call, call_ok, call_with_progress, display_name, idempotency_key, load_token, pair_command,
    pending_pairing, request_pairing, token_path,
};
use crate::protocol::{EXIT_FAILURE, EXIT_PENDING, Error, PROTOCOL, Result, is_action_id};
use crate::render::{Outcome, action_summary, approval_summary, clean, host_of, scopes_summary};

/// Parsed command line: positional arguments and `--flags`.
#[derive(Debug, Default)]
pub struct Args {
    pub positional: Vec<String>,
    pub json: bool,
    pub client: Option<String>,
    pub write: bool,
    pub no_wait: bool,
    pub force: bool,
    pub remove: bool,
    pub no_pair: bool,
    pub install: bool,
    pub limit: Option<u64>,
    pub reason: Option<String>,
    pub wait: Option<u64>,
    pub name: Option<String>,
}

impl Args {
    pub fn parse(raw: &[String]) -> Result<Args> {
        let mut args = Args::default();
        let mut iter = raw.iter();
        let mut flags = true;
        while let Some(arg) = iter.next() {
            if !flags || !arg.starts_with("--") {
                args.positional.push(arg.clone());
                continue;
            }
            if arg == "--" {
                flags = false;
                continue;
            }
            let (flag, inline) = match arg.split_once('=') {
                Some((flag, value)) => (flag, Some(value.to_owned())),
                None => (arg.as_str(), None),
            };
            let mut value = || {
                inline
                    .clone()
                    .or_else(|| iter.next().cloned())
                    .ok_or_else(|| Error::Usage(format!("{flag} needs a value.")))
            };
            let number = |text: String| {
                text.parse::<u64>()
                    .map_err(|_| Error::Usage(format!("{flag} needs a whole number, not {text:?}.")))
            };
            match flag {
                "--json" => args.json = true,
                "--write" => args.write = true,
                "--no-wait" => args.no_wait = true,
                "--force" => args.force = true,
                "--remove" => args.remove = true,
                "--no-pair" => args.no_pair = true,
                "--install" => args.install = true,
                "--client" => args.client = Some(value()?),
                "--name" => args.name = Some(value()?),
                "--reason" => args.reason = Some(value()?),
                "--limit" => args.limit = Some(number(value()?)?),
                "--wait" => args.wait = Some(number(value()?)?),
                _ => return Err(Error::Usage(format!("Unknown option {flag}."))),
            }
        }
        Ok(args)
    }

    pub fn client(&self, default: &str) -> String {
        self.client.clone().unwrap_or_else(|| default.to_owned())
    }

    pub fn expect(&self, min: usize, max: usize) -> Result<()> {
        let count = self.positional.len();
        if count < min || count > max {
            return Err(Error::Usage("Wrong number of arguments.".into()));
        }
        Ok(())
    }
}

fn print_json(out: &mut impl Write, value: &Value) -> Result<()> {
    writeln!(
        out,
        "{}",
        serde_json::to_string_pretty(value).map_err(|error| error.to_string())?
    )?;
    Ok(())
}

fn token(args: &Args) -> Result<String> {
    load_token(&args.client("cli"))
}

/// Pairs the client named by the argument, or by --client, or cli.
pub fn pair(out: &mut impl Write, err: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(0, 1)?;
    let client = match (args.positional.first(), &args.client) {
        (Some(_), Some(_)) => {
            return Err(Error::Usage("Name the client once: `context-tree pair NAME`.".into()));
        }
        (Some(name), None) => name.clone(),
        (None, _) => args.client("cli"),
    };
    let name = args.name.clone().unwrap_or_else(|| display_name(&client));
    let mut waiting = None;
    if !args.force
        && token_path(&client).exists()
        && let Ok(token) = load_token(&client)
        && let Ok(Ok(status)) = call("client.status", json!({}), Some(&token))
    {
        let has_write = status["scopes"]["write"].as_bool() == Some(true);
        if status["state"] == "paired" && (has_write || !args.write) {
            if args.json {
                print_json(out, &json!({"client": client, "status": status}))?;
            } else {
                writeln!(
                    out,
                    "{client} is already paired: {}.",
                    scopes_summary(&status["scopes"])
                )?;
                writeln!(out, "Use --force to pair again with a new token.")?;
            }
            return Ok(0);
        }
        // The card in Firefox can grant write either way, so a first request that is still waiting is reused.
        if status["state"] == "pending" {
            waiting = Some(Pairing {
                token,
                code: status["code"].as_str().unwrap_or_default().to_owned(),
                expires_at: status["expiresAt"].as_u64(),
            });
        }
    }
    // So is a request for more access that is still waiting.
    let pairing = match waiting.or_else(|| {
        pending_pairing(&client)
            .filter(|_| !args.force)
            .map(|(token, status)| Pairing {
                token,
                code: status["code"].as_str().unwrap_or_default().to_owned(),
                expires_at: status["expiresAt"].as_u64(),
            })
    }) {
        Some(pairing) => pairing,
        None => request_pairing(&client, &name, args.write)?,
    };
    if args.json && args.no_wait {
        print_json(
            out,
            &json!({"client": client, "state": "pending", "code": pairing.code, "expiresAt": pairing.expires_at}),
        )?;
        return Ok(0);
    }
    if !args.json {
        writeln!(out, "Pairing code: {}", pairing.code)?;
        writeln!(
            out,
            "In Firefox, compare this code in Context Tree Settings → Security → Clients, choose what “{name}” may read, \
             and approve it."
        )?;
    }
    if args.no_wait {
        return Ok(0);
    }
    wait_for_pairing(
        out,
        err,
        args,
        &client,
        &pairing.token,
        pairing.expires_at,
        &pairing.code,
    )
}

fn wait_for_pairing(
    out: &mut impl Write,
    err: &mut impl Write,
    args: &Args,
    client: &str,
    token: &str,
    expires_at: Option<u64>,
    code: &str,
) -> Result<i32> {
    let now = crate::render::now_ms();
    let until_expiry = expires_at.map_or(600, |at| at.saturating_sub(now) / 1000 + 1).min(600);
    let seconds = args.wait.unwrap_or(until_expiry);
    for _ in 0..=seconds {
        match call("client.status", json!({}), Some(token))? {
            Ok(status) if status["state"] == "paired" => {
                // Swaps an approved request for more access in for the old token.
                pending_pairing(client);
                if args.json {
                    print_json(out, &json!({"client": client, "status": status}))?;
                } else {
                    writeln!(
                        out,
                        "Paired {client}: {}; {}.",
                        scopes_summary(&status["scopes"]),
                        approval_summary(&status["approval"])
                    )?;
                }
                return Ok(0);
            }
            Ok(_) => {}
            Err(error) if error.code == "unauthorized" => {
                return Err(Error::NotAuthorized(format!(
                    "Firefox did not approve the pairing (rejected or expired). Run `{}` again.",
                    pair_command(client)
                )));
            }
            Err(error) => return Err(error.into_error()),
        }
        thread::sleep(Duration::from_secs(1));
    }
    if args.json {
        print_json(
            out,
            &json!({"client": client, "state": "pending", "code": code, "expiresAt": expires_at}),
        )?;
    } else {
        writeln!(
            err,
            "Still waiting for approval of code {code}. Run `context-tree status` to check later."
        )?;
    }
    Ok(EXIT_PENDING)
}

pub fn status(out: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(0, 0)?;
    let client = args.client("cli");
    let describe = call_ok("system.describe", json!({}), None)?;
    let token = load_token(&client);
    let status = match &token {
        Ok(token) => Some(call("client.status", json!({}), Some(token))?),
        Err(_) => None,
    };
    if args.json {
        let state = match &status {
            Some(Ok(status)) => status.clone(),
            Some(Err(error)) => json!({"state": "unpaired", "error": error.value}),
            None => json!({"state": "unpaired"}),
        };
        print_json(
            out,
            &json!({"extension": describe, "hostVersion": crate::VERSION, "client": client, "status": state}),
        )?;
    } else {
        writeln!(
            out,
            "Connected to Context Tree {} (protocol {}), host {}.",
            describe["extensionVersion"].as_str().unwrap_or("?"),
            describe["protocol"],
            crate::VERSION
        )?;
    }
    match status {
        Some(Ok(status)) if status["state"] == "paired" => {
            if !args.json {
                writeln!(
                    out,
                    "Client {client} is paired as “{}”: {}; {}.",
                    clean(status["name"].as_str().unwrap_or_default(), 60),
                    scopes_summary(&status["scopes"]),
                    approval_summary(&status["approval"])
                )?;
            }
            Ok(0)
        }
        Some(Ok(status)) => {
            let code = status["code"].as_str().unwrap_or_default();
            Err(Error::NotAuthorized(format!(
                "Client {client} is waiting for approval in Firefox: code {code}."
            )))
        }
        Some(Err(error)) if error.code == "unauthorized" => Err(Error::NotAuthorized(format!(
            "Firefox does not know client {client}'s token (revoked or never approved). Run `{}`.",
            pair_command(&client)
        ))),
        Some(Err(error)) => Err(error.into_error()),
        None => Err(token.err().unwrap_or_else(|| Error::Failure("Not paired.".into()))),
    }
}

pub fn contexts(out: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(0, 0)?;
    let result = call_ok("context.list", json!({}), Some(&token(args)?))?;
    if args.json {
        print_json(out, &result)?;
        return Ok(0);
    }
    let list = result["contexts"].as_array().cloned().unwrap_or_default();
    if list.is_empty() {
        writeln!(out, "No contexts this client may read.")?;
    }
    for context in list {
        writeln!(
            out,
            "{:<7}{:>4} tabs  {}  [{}]",
            context["state"].as_str().unwrap_or_default(),
            context["tabCount"],
            clean(context["name"].as_str().unwrap_or_default(), 80),
            context["id"].as_str().unwrap_or_default()
        )?;
    }
    Ok(0)
}

fn tab_line(tab: &Value) -> String {
    let title = clean(tab["title"].as_str().unwrap_or_default(), 120);
    let url = tab["url"].as_str().unwrap_or_default();
    let title = if title.is_empty() { clean(url, 120) } else { title };
    let mut line = format!(
        "{title} — {}  [{}]",
        host_of(url),
        tab["id"].as_str().unwrap_or_default()
    );
    if tab["active"].as_bool() == Some(true) {
        line.push_str(" (active)");
    }
    if let Some(note) = tab["note"].as_str().filter(|note| !note.is_empty()) {
        line.push_str(&format!("  note: {}", clean(note, 80)));
    }
    line
}

pub fn context(out: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(1, 1)?;
    let result = call_ok(
        "context.get",
        json!({"context": args.positional[0]}),
        Some(&token(args)?),
    )?;
    if args.json {
        print_json(out, &result)?;
        return Ok(0);
    }
    let tabs = result["tabs"].as_array().cloned().unwrap_or_default();
    writeln!(
        out,
        "{} ({}, {} tabs)  [{}]",
        clean(result["name"].as_str().unwrap_or_default(), 80),
        result["state"].as_str().unwrap_or_default(),
        tabs.len(),
        result["id"].as_str().unwrap_or_default()
    )?;
    for (tab, depth) in tree_order(&tabs) {
        writeln!(out, "{}{}", "  ".repeat(depth + 1), tab_line(tab))?;
    }
    Ok(0)
}

/// Tabs in tree order with their depth. Tabs whose parent is missing count as top level.
pub fn tree_order(tabs: &[Value]) -> Vec<(&Value, usize)> {
    let ids: Vec<&str> = tabs.iter().map(|tab| tab["id"].as_str().unwrap_or_default()).collect();
    fn parent_of<'a>(tab: &'a Value, ids: &[&str]) -> Option<&'a str> {
        tab["parentId"].as_str().filter(|parent| ids.contains(parent))
    }
    let mut ordered = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut stack: Vec<(&Value, usize)> = tabs
        .iter()
        .filter(|tab| parent_of(tab, &ids).is_none())
        .rev()
        .map(|tab| (tab, 0))
        .collect();
    while let Some((tab, depth)) = stack.pop() {
        let id = tab["id"].as_str().unwrap_or_default();
        if !seen.insert(id) {
            continue;
        }
        ordered.push((tab, depth));
        stack.extend(
            tabs.iter()
                .filter(|child| parent_of(child, &ids) == Some(id))
                .rev()
                .map(|child| (child, depth + 1)),
        );
    }
    ordered
}

pub fn search(out: &mut impl Write, args: &Args) -> Result<i32> {
    if args.positional.is_empty() {
        return Err(Error::Usage("search needs a query.".into()));
    }
    let mut params = json!({"query": args.positional.join(" ")});
    if let Some(limit) = args.limit {
        params["limit"] = limit.into();
    }
    let result = call_ok("tab.search", params, Some(&token(args)?))?;
    if args.json {
        print_json(out, &result)?;
        return Ok(0);
    }
    let hits = result["tabs"].as_array().cloned().unwrap_or_default();
    if hits.is_empty() {
        writeln!(out, "No matching tabs.")?;
    }
    for hit in hits {
        let mut path = vec![clean(hit["context"]["name"].as_str().unwrap_or_default(), 60)];
        path.extend(
            hit["trail"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|t| clean(t.as_str().unwrap_or_default(), 40)),
        );
        let context_id = hit["context"]["id"].as_str().unwrap_or_default();
        writeln!(out, "{}  [{context_id}]", path.join(" › "))?;
        writeln!(out, "  {}", tab_line(&hit["tab"]))?;
    }
    Ok(0)
}

pub fn focus(out: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(2, 2)?;
    let params = json!({"context": args.positional[0], "tabId": args.positional[1]});
    focused(out, args, call_ok("tab.focus", params, Some(&token(args)?))?)
}

pub fn open(out: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(1, 1)?;
    let params = json!({"context": args.positional[0]});
    focused(out, args, call_ok("context.open", params, Some(&token(args)?))?)
}

fn focused(out: &mut impl Write, args: &Args, result: Value) -> Result<i32> {
    if args.json {
        print_json(out, &result)?;
    } else {
        let opened = if result["opened"].as_bool() == Some(true) {
            " (opened it first)"
        } else {
            ""
        };
        writeln!(
            out,
            "Switched to {}{opened}.",
            crate::render::context_name(&result["context"])
        )?;
    }
    Ok(0)
}

fn read_operations(source: &str) -> Result<(Value, Option<String>)> {
    let data = if source == "-" {
        let mut data = Vec::new();
        io::stdin().read_to_end(&mut data)?;
        data
    } else {
        fs::read(source).map_err(|error| Error::Failure(format!("Cannot read {source}: {error}")))?
    };
    let value: Value = serde_json::from_slice(&data).map_err(|error| format!("{source} is not valid JSON: {error}"))?;
    match value {
        operations @ Value::Array(_) => Ok((operations, None)),
        Value::Object(mut object) if object.contains_key("operations") => {
            let reason = object.get("reason").and_then(Value::as_str).map(str::to_owned);
            Ok((object.remove("operations").unwrap_or_default(), reason))
        }
        _ => Err("The changes must be a JSON array of operations, or an object with an \"operations\" array.".into()),
    }
}

fn wait_ms(seconds: u64) -> u64 {
    seconds.min(300) * 1000
}

fn print_progress(err: &mut impl Write, shown: &mut bool, progress: &Value) {
    if let Some(code) = progress["code"].as_str()
        && !*shown
    {
        *shown = true;
        let _ = writeln!(
            err,
            "Waiting for approval in Firefox: compare code {code} and approve it."
        );
    }
}

fn report_action(out: &mut impl Write, args: &Args, reply: crate::client::Reply) -> Result<i32> {
    let result = reply.map_err(ApiError::into_error)?;
    let (summary, outcome) = action_summary(&result);
    if args.json {
        print_json(out, &result)?;
    } else {
        writeln!(out, "{summary}")?;
        if let Outcome::Pending { .. } | Outcome::Running = outcome {
            let id = result["actionId"].as_str().unwrap_or_default();
            writeln!(out, "Then run: context-tree wait {id}")?;
        }
    }
    Ok(match outcome {
        Outcome::Done => 0,
        Outcome::Pending { .. } | Outcome::Running => EXIT_PENDING,
        Outcome::Failed | Outcome::Ended => EXIT_FAILURE,
    })
}

pub fn apply(out: &mut impl Write, err: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(1, 1)?;
    let (operations, file_reason) = read_operations(&args.positional[0])?;
    let mut params = json!({"operations": operations, "idempotencyKey": idempotency_key()});
    if let Some(reason) = args.reason.clone().or(file_reason) {
        params["reason"] = reason.into();
    }
    match args.wait {
        Some(seconds) if seconds > 0 => {
            params["wait"] = "approval".into();
            params["waitMs"] = wait_ms(seconds).into();
            params["onDisconnect"] = "cancel".into();
        }
        _ => params["wait"] = "none".into(),
    }
    let token = token(args)?;
    let mut shown = false;
    let reply = call_with_progress("action.submit", params, Some(&token), &mut |progress| {
        print_progress(err, &mut shown, progress)
    })?;
    report_action(out, args, reply)
}

fn action_id(args: &Args) -> Result<String> {
    let id = &args.positional[0];
    if !is_action_id(id) {
        return Err(Error::Usage(format!(
            "{id:?} is not an action id (32 lowercase hex characters)."
        )));
    }
    Ok(id.clone())
}

pub fn wait(out: &mut impl Write, err: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(1, 1)?;
    let params = json!({"actionId": action_id(args)?, "waitMs": wait_ms(args.wait.unwrap_or(120))});
    let token = token(args)?;
    let mut shown = false;
    let reply = call_with_progress("action.wait", params, Some(&token), &mut |progress| {
        print_progress(err, &mut shown, progress)
    })?;
    report_action(out, args, reply)
}

pub fn action(out: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(0, 1)?;
    let params = if args.positional.is_empty() {
        json!({})
    } else {
        json!({"actionId": action_id(args)?})
    };
    report_action(out, args, call("action.get", params, Some(&token(args)?))?)
}

pub fn cancel(out: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(1, 1)?;
    let reply = call(
        "action.cancel",
        json!({"actionId": action_id(args)?}),
        Some(&token(args)?),
    )?;
    let result = reply.map_err(ApiError::into_error)?;
    if args.json {
        print_json(out, &result)?;
    } else {
        writeln!(out, "{}", action_summary(&result).0)?;
    }
    Ok(0)
}

pub fn raw_call(out: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(1, 2)?;
    let method = &args.positional[0];
    let params: Value = match args.positional.get(1) {
        Some(text) => serde_json::from_str(text).map_err(|error| Error::Usage(format!("params: {error}")))?,
        None => json!({}),
    };
    let auth = match method.as_str() {
        "client.pair" | "system.describe" => None,
        _ => Some(token(args)?),
    };
    let reply = call_with_progress(method, params, auth.as_deref(), &mut |progress| {
        let _ = writeln!(out, "{}", json!({"progress": progress}));
    })?;
    match reply {
        Ok(result) => {
            writeln!(out, "{}", json!({"ok": true, "result": result}))?;
            Ok(0)
        }
        Err(error) => {
            writeln!(out, "{}", json!({"ok": false, "error": error.value}))?;
            Ok(error.into_error().exit_code())
        }
    }
}

/// The guide for AI agents. The same file is this repository's skill, so both stay in step.
const AGENT_SKILL: &str = include_str!("../../.agents/skills/manage-context-tree/SKILL.md");
const SKILL_DIRS: &[&str] = &[".claude/skills", ".agents/skills"];

/// The guide without its front matter, which only agents that load skills read.
fn agent_guide() -> &'static str {
    AGENT_SKILL
        .strip_prefix("---\n")
        .and_then(|rest| rest.split_once("\n---\n"))
        .map_or(AGENT_SKILL, |(_, body)| body)
        .trim_start()
}

/// Prints the agent guide, or installs it as a skill for Claude Code and agents that read ~/.agents/skills.
pub fn agents(out: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(0, 0)?;
    if !args.install {
        write!(out, "{}", agent_guide())?;
        return Ok(0);
    }
    let home = std::env::var_os("HOME").ok_or("HOME is not set.")?;
    for base in SKILL_DIRS {
        let dir = std::path::Path::new(&home).join(base).join("manage-context-tree");
        fs::create_dir_all(&dir)?;
        let path = dir.join("SKILL.md");
        let verb = if path.exists() { "Updated" } else { "Installed" };
        fs::write(&path, AGENT_SKILL)?;
        writeln!(out, "{verb} {}", path.display())?;
    }
    Ok(0)
}

pub fn version(out: &mut impl Write, args: &Args) -> Result<i32> {
    if args.json {
        print_json(out, &json!({"version": crate::VERSION, "protocol": PROTOCOL}))?;
    } else {
        writeln!(out, "{}", crate::VERSION)?;
    }
    Ok(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(values: &[&str]) -> Result<Args> {
        Args::parse(&values.iter().map(|value| (*value).to_owned()).collect::<Vec<_>>())
    }

    #[test]
    fn flags_and_positionals() {
        let args = parse(&["pull", "--limit", "5", "request", "--json", "--client=alfred"]).unwrap();
        assert_eq!(args.positional, ["pull", "request"]);
        assert_eq!(
            (args.limit, args.json, args.client.as_deref()),
            (Some(5), true, Some("alfred"))
        );
        assert_eq!(parse(&["--", "--json"]).unwrap().positional, ["--json"]);
        assert!(matches!(parse(&["--limit", "x"]), Err(Error::Usage(_))));
        assert!(matches!(parse(&["--bogus"]), Err(Error::Usage(_))));
        assert!(matches!(parse(&["--reason"]), Err(Error::Usage(_))));
    }

    #[test]
    fn tree_order_nests_children_and_keeps_orphans() {
        let tabs = vec![
            json!({"id": "a", "parentId": null}),
            json!({"id": "b", "parentId": "a"}),
            json!({"id": "c", "parentId": "gone"}),
            json!({"id": "d", "parentId": "b"}),
        ];
        let order: Vec<(&str, usize)> = tree_order(&tabs)
            .into_iter()
            .map(|(tab, depth)| (tab["id"].as_str().unwrap(), depth))
            .collect();
        assert_eq!(order, [("a", 0), ("b", 1), ("d", 2), ("c", 0)]);
    }
}
