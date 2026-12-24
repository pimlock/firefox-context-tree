use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

/// Where a submitted batch stands, from the client's point of view.
#[derive(Debug, PartialEq)]
pub enum Outcome {
    /// It ran to the end.
    Done,
    /// It started and has not finished.
    Running,
    /// It waits for the user to approve the code in Firefox.
    Pending { code: String },
    /// It ran and failed or was interrupted.
    Failed,
    /// It never ran: rejected, expired or cancelled.
    Ended,
}

/// Turns line breaks and tabs into spaces, removes other control and bidirectional formatting characters,
/// and caps the length of untrusted text.
pub fn clean(text: &str, max: usize) -> String {
    scrub(text, max, false)
}

/// The name a tool gives itself, without direction marks and control characters, which would scramble the text around
/// it. Right-to-left letters need no marks. Empty if nothing visible is left; joiners stay in other names. The
/// extension does the same (`toolName` in data-consent.js).
pub fn tool_name(name: &str) -> String {
    let name = clean(name, usize::MAX);
    if name.chars().all(shows_nothing) {
        return String::new();
    }
    name.trim().to_owned()
}

/// Whether a character is invisible: white space, Unicode's Default_Ignorable_Code_Point, and three more that are not in
/// that list: Braille's blank and the marks of annotations.
fn shows_nothing(c: char) -> bool {
    c.is_whitespace()
        || matches!(c,
            '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}'..='\u{1160}' | '\u{17b4}'..='\u{17b5}'
            | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}'
            | '\u{2800}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}'
            | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}')
}

fn scrub(text: &str, max: usize, keep_lines: bool) -> String {
    let mut out = String::new();
    for (count, c) in text
        .chars()
        .map(|c| match c {
            '\n' | '\t' if keep_lines => c,
            '\r' if keep_lines => '\n',
            c if c.is_whitespace() => ' ',
            c => c,
        })
        .filter(|&c| {
            (keep_lines && matches!(c, '\n' | '\t'))
                || !c.is_control()
                    && !matches!(c, '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .enumerate()
    {
        if count == max {
            out.push('…');
            break;
        }
        out.push(c);
    }
    out
}

/// The longest string the API allows (a note), so agents read back exactly what they may write.
#[cfg(feature = "mcp")]
const MAX_VALUE_CHARS: usize = 10_000;

/// A copy of a reply with every string cleaned, for agents. JSON escapes line breaks, so notes keep theirs.
#[cfg(feature = "mcp")]
pub fn clean_value(value: &Value) -> Value {
    match value {
        Value::String(text) => Value::String(scrub(text, MAX_VALUE_CHARS, true)),
        Value::Array(items) => Value::Array(items.iter().map(clean_value).collect()),
        Value::Object(object) => Value::Object(object.iter().map(|(k, v)| (k.clone(), clean_value(v))).collect()),
        other => other.clone(),
    }
}

fn s<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn plural(count: usize, word: &str) -> String {
    if count == 1 {
        format!("1 {word}")
    } else {
        format!("{count} {word}s")
    }
}

pub fn context_name(label: &Value) -> String {
    format!("“{}”", clean(s(label, "name"), 80))
}

pub fn scopes_summary(scopes: &Value) -> String {
    let flag = |key| scopes.get(key).and_then(Value::as_bool) == Some(true);
    let mut parts = vec![if flag("allContexts") {
        "reads all contexts".to_owned()
    } else {
        let count = scopes.get("contextIds").and_then(Value::as_array).map_or(0, Vec::len);
        format!("reads {}", plural(count, "selected context"))
    }];
    if flag("parked") {
        parts.push("parked contexts".into());
    }
    if flag("notes") {
        parts.push("notes".into());
    }
    parts.push(if flag("write") {
        "may propose changes".into()
    } else {
        "read-only".into()
    });
    parts.join(", ")
}

/// `browser` is what to call the browser where the user approves.
pub fn approval_summary(approval: &Value, browser: &str) -> String {
    let auto = approval.get("auto").and_then(Value::as_bool) == Some(true);
    match s(approval, "mode") {
        "window" if auto => "changes are auto-approved for now (approval window)".into(),
        "policy" => {
            let kinds: Vec<&str> = approval
                .get("operations")
                .and_then(Value::as_array)
                .map(|list| list.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            if kinds.is_empty() {
                format!("changes need approval in {browser}")
            } else {
                format!(
                    "{} auto-approved; other changes need approval in {browser}",
                    kinds.join(", ")
                )
            }
        }
        _ => format!("changes need approval in {browser}"),
    }
}

fn receipt_line(receipt: &Value) -> String {
    let tab_count = receipt.get("tabs").and_then(Value::as_array).map_or(0, Vec::len);
    let tabs = plural(tab_count, "tab");
    let context = context_name(&receipt["context"]);
    match s(receipt, "type") {
        "close" => format!("Closed {tabs} in {context}"),
        "move" => format!(
            "Moved {tabs} from {context} to {}",
            context_name(&receipt["destination"])
        ),
        "note" if tab_count == 0 => format!("Set the note on {context}"),
        "note" => format!("Set the note on {tabs} in {context}"),
        "archive" => format!("Archived {context} with {tabs}"),
        "reparent" => format!("Re-parented {tabs} in {context}"),
        other => format!("{other} on {tabs} in {context}"),
    }
}

/// One-paragraph summary of an `ActionResult`, plus where it stands.
pub fn action_summary(result: &Value, browser: &str) -> (String, Outcome) {
    let id = s(result, "actionId");
    let state = s(result, "state");
    let receipts: Vec<String> = result
        .get("operations")
        .and_then(Value::as_array)
        .map(|list| list.iter().map(receipt_line).collect())
        .unwrap_or_default();
    let progress = format!(
        "{} of {} steps",
        result.get("completed").and_then(Value::as_u64).unwrap_or(0),
        result.get("total").and_then(Value::as_u64).unwrap_or(0)
    );
    let how = if result["approval"].get("auto").and_then(Value::as_bool) == Some(true) {
        " (auto-approved)"
    } else {
        ""
    };
    match state {
        "succeeded" => {
            let what = if receipts.is_empty() {
                "Applied the changes".to_owned()
            } else {
                receipts.join("; ")
            };
            (format!("Done. {what}{how}."), Outcome::Done)
        }
        "running" => (
            format!("Running in {browser}: {progress} done. Action {id}."),
            Outcome::Running,
        ),
        "failed" | "interrupted" => {
            let why = clean(s(&result["error"], "message"), 300);
            let why = if why.is_empty() {
                String::new()
            } else {
                format!(": {why}")
            };
            (
                format!(
                    "The batch {state} after {progress}{why}. Some steps may have run; check the contexts before retrying. \
                     Action {id}."
                ),
                Outcome::Failed,
            )
        }
        "pending" => {
            let code = s(result, "code").to_owned();
            let how_to = clean(s(&result["approval"], "howTo"), 200);
            let how_to = if how_to.is_empty() {
                String::new()
            } else {
                format!(" {how_to}")
            };
            (
                format!("Not applied yet. Approve code {code} in {browser}.{how_to} Action {id}."),
                Outcome::Pending { code },
            )
        }
        "rejected" => (
            format!("The user rejected action {id} in {browser}. Nothing changed."),
            Outcome::Ended,
        ),
        "expired" => (
            format!("Action {id} expired before it was approved. Nothing changed."),
            Outcome::Ended,
        ),
        "cancelled" => (format!("Action {id} was cancelled. Nothing changed."), Outcome::Ended),
        other => (format!("Action {id} is {other}."), Outcome::Ended),
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

/// "5 min ago", "3 h ago", "2 d ago".
pub fn ago(at_ms: u64, now_ms: u64) -> String {
    let seconds = now_ms.saturating_sub(at_ms) / 1000;
    match seconds {
        0..60 => "just now".into(),
        60..3600 => format!("{} min ago", seconds / 60),
        3600..86_400 => format!("{} h ago", seconds / 3600),
        86_400..5_184_000 => format!("{} d ago", seconds / 86_400),
        _ => format!("{} mo ago", seconds / 2_592_000),
    }
}

/// UTC date and time, "2026-12-14 09:30 UTC".
pub fn date_time(at_ms: u64) -> String {
    let seconds = at_ms / 1000;
    let days = (seconds / 86_400) as i64;
    let (hour, minute) = ((seconds % 86_400) / 3600, (seconds % 3600) / 60);
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02} UTC")
}

pub fn host_of(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    host.rsplit_once('@').map_or(host, |(_, host)| host)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[cfg(feature = "mcp")]
    #[test]
    fn clean_value_keeps_line_breaks_and_whole_notes_but_drops_controls() {
        let note = format!("a\r\n\tb\u{202e}\u{7}{}", "x".repeat(9_990));
        let cleaned = clean_value(&json!({"tabs": [{"note": note}]}));
        let kept = cleaned["tabs"][0]["note"].as_str().unwrap();
        assert!(kept.starts_with("a\n\n\tb"));
        assert_eq!(kept.chars().count(), 5 + 9_990);
        let over = clean_value(&json!("y".repeat(10_001)));
        assert!(over.as_str().unwrap().ends_with('…'));
    }

    #[test]
    fn clean_strips_controls_and_bidi_and_caps_length() {
        assert_eq!(clean("a\u{202e}b\nc\u{2066}d\u{7}\u{61c}", 10), "ab cd");
        assert_eq!(clean("abcdef", 3), "abc…");
    }

    #[test]
    fn a_name_with_nothing_visible_is_empty_and_joiners_stay_in_others() {
        for name in [
            "",
            " \n",
            "\u{202e}",
            "\u{200b}",
            "\u{200c}\u{200d}",
            "\u{feff}",
            "\u{3164}",
            "\u{2800}",
            "\u{e0041}",
        ] {
            assert_eq!(tool_name(name), "", "{name:?}");
        }
        for name in ["a", "می\u{200c}خواهم", "👩\u{200d}💻", "❤\u{fe0f}", "é", "2"] {
            assert_eq!(tool_name(name), name);
        }
    }

    #[test]
    fn summaries_say_what_happened() {
        let done = json!({"actionId": "a1", "state": "succeeded", "executed": true,
            "approval": {"mode": "window", "auto": true}, "completed": 1, "total": 1,
            "operations": [{"type": "close", "context": {"id": "c9", "name": "PR reviews"},
                "tabs": [{"id": "t1"}, {"id": "t2"}]}]});
        assert_eq!(
            action_summary(&done, "Firefox"),
            (
                "Done. Closed 2 tabs in “PR reviews” (auto-approved).".into(),
                Outcome::Done
            )
        );
        let ctx_note = json!({"actionId": "a2", "state": "succeeded", "executed": true,
            "approval": {"mode": "policy", "auto": true}, "completed": 1, "total": 1,
            "operations": [{"type": "note", "context": {"id": "c9", "name": "PR reviews"}, "tabs": []}]});
        assert_eq!(
            action_summary(&ctx_note, "Firefox"),
            (
                "Done. Set the note on “PR reviews” (auto-approved).".into(),
                Outcome::Done
            )
        );
        let pending = json!({"actionId": "a1", "state": "pending", "executed": false, "code": "4f2a-91c0",
            "approval": {"mode": "manual", "auto": false}});
        let (text, outcome) = action_summary(&pending, "Chromium");
        assert_eq!(
            outcome,
            Outcome::Pending {
                code: "4f2a-91c0".into()
            }
        );
        assert!(
            text.starts_with("Not applied yet. Approve code 4f2a-91c0 in Chromium"),
            "{text}"
        );
        assert_eq!(
            action_summary(&json!({"actionId": "a", "state": "rejected"}), "Firefox").1,
            Outcome::Ended
        );
    }

    #[test]
    fn times_read_naturally() {
        assert_eq!(ago(0, 30_000), "just now");
        assert_eq!(ago(0, 5 * 60_000), "5 min ago");
        assert_eq!(ago(0, 3 * 3_600_000), "3 h ago");
        assert_eq!(ago(0, 2 * 86_400_000), "2 d ago");
        assert_eq!(date_time(1_765_800_000_000), "2025-12-15 12:00 UTC");
        assert_eq!(date_time(0), "1970-01-01 00:00 UTC");
    }

    #[test]
    fn host_of_strips_scheme_path_and_credentials() {
        assert_eq!(host_of("https://docs.example/a?b"), "docs.example");
        assert_eq!(host_of("http://u:p@x.test:8080/"), "x.test:8080");
    }

    #[test]
    fn scopes_and_approval_read_naturally() {
        let scopes =
            json!({"allContexts": false, "contextIds": ["c9"], "notes": true, "parked": false, "write": false});
        assert_eq!(scopes_summary(&scopes), "reads 1 selected context, notes, read-only");
        let policy = json!({"mode": "policy", "auto": true, "operations": ["note"]});
        assert_eq!(
            approval_summary(&policy, "Firefox"),
            "note auto-approved; other changes need approval in Firefox"
        );
    }
}
