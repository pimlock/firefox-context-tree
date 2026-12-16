mod alfred;
mod cli;
mod client;
mod host;
#[cfg(feature = "mcp")]
mod mcp;
mod paths;
mod peercred;
mod protocol;
mod render;
mod setup;

use std::io::{self, Write};
use std::process::ExitCode;

use serde_json::json;

use cli::Args;
use protocol::{EXIT_USAGE, EXTENSION_ID, Error, Result};

pub const VERSION: &str = match option_env!("CONTEXT_TREE_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};

const USAGE: &str = "usage: context-tree COMMAND [ARGS] [--json] [--client NAME]

Context Tree native messaging host, command line and MCP server.
AI agents: run `context-tree agents` for how to read and change tabs with this command.

setup:
  setup [--write] [--no-wait] [--no-pair]
                            Register with Firefox, then pair this command line; run again to repair
  setup --remove            Remove the registration with Firefox
  pair [NAME] [--write] [--name TEXT] [--no-wait] [--force]
                            Pair a client (default cli); approve the code in Firefox.
                            --write asks to propose changes
  doctor                    Check the registration, the running host, the extension and pairing
  status                    Show the connection, this client's scopes and the approval mode

read:
  contexts                  List the contexts this client may read
  context REF               Show one context's tabs (REF is a context id or exact name)
  search QUERY [--limit N]  Find tabs whose title, URL or note contains every word
  focus CONTEXT TAB_ID      Switch to a tab, opening its context first if it is parked
  open CONTEXT              Switch to a context's window, opening it if it is parked

change (needs a client paired with --write; you approve in Firefox):
  apply FILE|- [--reason TEXT] [--wait SECONDS]
                            Submit operations (a JSON array, or {\"operations\": [...]})
  wait ACTION_ID [--wait SECONDS]
                            Wait for a pending action to be approved and run (default 120 s)
  action [ACTION_ID]        Show an action's state (default: this client's latest)
  cancel ACTION_ID          Withdraw a pending action

other:
  call METHOD [PARAMS_JSON] Send one raw protocol 3 request and print every reply line
  agents [--install]        Print the guide for AI agents; --install adds it as a skill for
                            Claude Code (~/.claude/skills) and other agents (~/.agents/skills)
  mcp [--client NAME]       Run a stdio MCP server for AI agents
  alfred ...                Alfred Script Filter output (used by the Alfred workflow)
  version                   Print the version

--client NAME picks the credential in ~/.context-tree/clients/NAME.token
(default: cli, shared by your terminal, AI agents and mcp; alfred for the alfred commands).
--json prints machine-readable output.

exit status:
  0  success
  1  the request failed or Firefox rejected it
  2  invalid command-line usage
  3  Firefox or the Context Tree host is not connected
  4  the action is still waiting for approval (or still running)
  5  this client is not paired or not allowed to do this
";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    ExitCode::from(run(&args) as u8)
}

/// Firefox starts a native host with the manifest path, then the extension ID.
fn is_firefox_launch(args: &[String]) -> bool {
    args.first().is_some_and(|first| first.ends_with(".json")) && args.get(1).is_none_or(|id| id == EXTENSION_ID)
}

fn run(raw: &[String]) -> i32 {
    if is_firefox_launch(raw) || raw.first().map(String::as_str) == Some("host") {
        return report(host::serve(), false);
    }
    let Some((command, rest)) = raw.split_first() else {
        eprint!("{USAGE}");
        return EXIT_USAGE;
    };
    if command == "alfred" {
        return alfred::run(rest);
    }
    let args = match Args::parse(rest) {
        Ok(args) => args,
        Err(error) => return report(Err(error), false),
    };
    let json = args.json;
    let outcome = match dispatch(command, &args) {
        // Commands that use this client's access say what to do when Firefox refuses it.
        Err(Error::NotAuthorized(message)) if USES_ACCESS.contains(&command.as_str()) => Err(Error::NotAuthorized(
            client::explain_refusal(&args.client("cli"), &message, WRITES.contains(&command.as_str())),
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
            eprintln!("error: {message}\n");
            eprint!("{USAGE}");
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
        "doctor" => setup::doctor(out, &args.client("cli"), args.json),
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
        "version" | "--version" => cli::version(out, args),
        "help" | "--help" | "-h" => {
            write!(out, "{USAGE}")?;
            Ok(0)
        }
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
}
