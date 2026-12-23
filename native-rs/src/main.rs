mod alfred;
mod browser;
mod cli;
mod client;
mod command;
mod host;
#[cfg(feature = "mcp")]
mod mcp;
mod paths;
mod peercred;
mod program;
mod protocol;
mod render;
mod setup;

use std::io;
use std::process::ExitCode;

use serde_json::json;

use browser::Launch;
use cli::Args;
use protocol::{CHROME_EXTENSION_ORIGIN, EXIT_USAGE, EXTENSION_ID, Error, Result};

pub const VERSION: &str = match option_env!("CONTEXT_TREE_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    ExitCode::from(run(&args) as u8)
}

/// Firefox starts a native host with the manifest path, then the extension ID.
fn is_firefox_launch(args: &[String]) -> bool {
    args.first().is_some_and(|first| first.ends_with(".json")) && args.get(1).is_none_or(|id| id == EXTENSION_ID)
}

/// Chrome starts a native host with the calling extension's origin (and, on Windows, a parent window handle).
fn is_chrome_launch(args: &[String]) -> bool {
    args.first().is_some_and(|origin| origin == CHROME_EXTENSION_ORIGIN)
}

fn host_launch(args: &[String]) -> Option<Launch> {
    if is_firefox_launch(args) {
        Some(Launch::Firefox)
    } else if is_chrome_launch(args) {
        Some(Launch::Chrome)
    } else if args.first().is_some_and(|first| first == "host") {
        Some(Launch::Command)
    } else {
        None
    }
}

fn run(raw: &[String]) -> i32 {
    if let Some(launch) = host_launch(raw) {
        return report(host::serve(launch), false);
    }
    // The Alfred workflow passes its query through unchanged, so alfred parses its own arguments.
    if let Some(("alfred", rest)) = raw.split_first().map(|(first, rest)| (first.as_str(), rest)) {
        return alfred::run(rest);
    }
    if matches!(raw, [flag] if flag == "--version" || flag == "-V") {
        return report(cli::version(&mut io::stdout(), &Args::default()), false);
    }
    let (command, args) = match command::parse(raw.iter().map(String::as_str)) {
        Ok(cli) => cli.into_args(),
        Err(error) => {
            // Help goes to stdout with status 0; a usage mistake to stderr with status 2.
            let _ = error.print();
            return error.exit_code();
        }
    };
    let json = args.json;
    let outcome = match dispatch(command, &args) {
        // Commands that use this client's access say what to do when Firefox refuses it.
        Err(Error::NotAuthorized(message)) if USES_ACCESS.contains(&command) => Err(Error::NotAuthorized(
            client::explain_refusal(&args.client("cli"), &message, WRITES.contains(&command)),
        )),
        other => other,
    };
    report(outcome, json)
}

const USES_ACCESS: &[&str] = &[
    "contexts", "context", "search", "focus", "open", "apply", "wait", "action", "cancel",
];
const WRITES: &[&str] = &["apply", "wait", "cancel"];

fn report(outcome: Result<i32>, json: bool) -> i32 {
    match outcome {
        Ok(code) => code,
        Err(Error::Usage(message)) => {
            eprintln!("error: {message}\n\nFor more information, try '--help'.");
            EXIT_USAGE
        }
        Err(error) => {
            if json {
                let kind = match error {
                    Error::Failure(_) => "failure",
                    Error::Usage(_) => "usage",
                    Error::Unavailable(_) => "unavailable",
                    Error::NotAuthorized(_) => "not_authorized",
                };
                println!("{}", json!({"error": {"kind": kind, "message": error.message()}}));
            } else {
                eprintln!("error: {error}");
            }
            error.exit_code()
        }
    }
}

fn dispatch(command: &str, args: &Args) -> Result<i32> {
    let out = &mut io::stdout();
    let err = &mut io::stderr();
    match command {
        "setup" => setup::setup(out, err, args),
        "doctor" => setup::doctor(out, args.browser, &args.client("cli"), args.json),
        "pair" => cli::pair(out, err, args),
        "status" => cli::status(out, args),
        "contexts" => cli::contexts(out, args),
        "context" => cli::context(out, args),
        "search" => cli::search(out, args),
        "focus" => cli::focus(out, args),
        "open" => cli::open(out, args),
        "apply" => cli::apply(out, err, args),
        "wait" => cli::wait(out, err, args),
        "action" => cli::action(out, args),
        "cancel" => cli::cancel(out, args),
        "call" => cli::raw_call(out, args),
        #[cfg(feature = "mcp")]
        "mcp" => mcp::serve(&args.client("cli")),
        #[cfg(not(feature = "mcp"))]
        "mcp" => Err("This build has no MCP server. Install a release build of context-tree.".into()),
        "agents" => cli::agents(out, args),
        "version" => cli::version(out, args),
        other => Err(Error::Usage(format!("Unknown command {other:?}."))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn firefox_launch_arguments_select_host_mode() {
        assert!(is_firefox_launch(&args(&["/x/context_tree.json", EXTENSION_ID])));
        assert!(is_firefox_launch(&args(&["/x/context_tree.json"])));
        assert!(!is_firefox_launch(&args(&[
            "/x/context_tree.json",
            "other@example.com"
        ])));
        assert!(!is_firefox_launch(&args(&["contexts"])));
        assert!(!is_firefox_launch(&[]));
    }

    #[test]
    fn chrome_launch_arguments_select_host_mode() {
        assert!(is_chrome_launch(&args(&[CHROME_EXTENSION_ORIGIN])));
        assert!(is_chrome_launch(&args(&[CHROME_EXTENSION_ORIGIN, "--parent-window=0"])));
        assert!(!is_chrome_launch(&args(&[
            "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"
        ])));
        assert!(!is_chrome_launch(&args(&["contexts"])));
        assert!(!is_chrome_launch(&[]));
    }
}
