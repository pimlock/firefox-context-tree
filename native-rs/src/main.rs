mod client;
mod host;
mod install;
#[cfg(feature = "mcp")]
mod mcp;
mod paths;
mod peercred;
mod protocol;

use std::io::{self, Write};
use std::process::ExitCode;

use protocol::{EXTENSION_ID, Error, READ_ONLY_ERROR, Result};

pub const EXIT_FAILURE: i32 = 1;
const EXIT_USAGE: i32 = 2;
const EXIT_UNAVAILABLE: i32 = 3;

pub const VERSION: &str = match option_env!("CONTEXT_TREE_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};

const USAGE: &str = "usage: context-tree COMMAND

Context Tree native messaging host and command-line client.

commands:
  install               Register the native messaging host with Firefox
  doctor                Check the Firefox registration and running host
  pair-review           Pair this client for read-only access; approve the code in Firefox
  review                Print web tabs in the approved named contexts as JSON
  propose PLAN          Request one-time Firefox approval for an exact JSON action batch
  action-status ID      Print the receipt of a proposed action batch
  execute ID            Execute an approved action batch once and print its receipt
  mcp                   Run a stdio MCP server for AI agents
  version               Print the version

exit status:
  0    success
  1    the request failed or Firefox rejected it
  2    invalid command-line usage
  3    Firefox or the Context Tree host is not connected
";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    ExitCode::from(run(&args) as u8)
}

/// Firefox starts a native host with the manifest path, then the extension ID.
fn is_firefox_launch(args: &[String]) -> bool {
    args.first().is_some_and(|first| first.ends_with(".json"))
        && args.get(1).is_none_or(|id| id == EXTENSION_ID)
}

fn run(args: &[String]) -> i32 {
    let host = ["host".to_owned()];
    let args = if is_firefox_launch(args) {
        &host[..]
    } else {
        args
    };
    let Some((command, rest)) = args.split_first() else {
        eprint!("{USAGE}");
        return EXIT_USAGE;
    };
    match dispatch(command, rest) {
        Ok(code) => code,
        Err(error) => {
            eprintln!("error: {error}");
            match error {
                Error::Unavailable(_) => EXIT_UNAVAILABLE,
                Error::Failure(_) => EXIT_FAILURE,
            }
        }
    }
}

fn dispatch(command: &str, rest: &[String]) -> Result<i32> {
    let want = match command {
        "propose" | "action-status" | "execute" => 1,
        _ => 0,
    };
    if rest.len() != want && command != "call" {
        eprint!("{USAGE}");
        return Ok(EXIT_USAGE);
    }
    let out = &mut io::stdout();
    let err = &mut io::stderr();
    match command {
        "host" => host::serve(),
        "install" => install::install(out),
        "doctor" => install::doctor(out),
        "pair-review" => client::pair_review(out),
        "review" => client::review(out),
        "propose" => client::propose(out, err, &rest[0]),
        "action-status" => client::action_command(out, err, "action.status", &rest[0]),
        "execute" => client::action_command(out, err, "action.execute", &rest[0]),
        "call" => {
            let reply = serde_json::json!({"ok": false, "error": READ_ONLY_ERROR});
            client::print_json(out, reply.to_string().as_bytes())?;
            Ok(EXIT_FAILURE)
        }
        #[cfg(feature = "mcp")]
        "mcp" => mcp::serve(),
        "version" | "--version" => {
            writeln!(out, "{VERSION}")?;
            Ok(0)
        }
        "-h" | "--help" | "help" => {
            write!(out, "{USAGE}")?;
            Ok(0)
        }
        _ => {
            eprint!("{USAGE}");
            Ok(EXIT_USAGE)
        }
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
        assert!(is_firefox_launch(&args(&[
            "/x/context_tree.json",
            EXTENSION_ID
        ])));
        assert!(is_firefox_launch(&args(&["/x/context_tree.json"])));
        assert!(!is_firefox_launch(&args(&[
            "/x/context_tree.json",
            "other@example.com"
        ])));
        assert!(!is_firefox_launch(&args(&["review"])));
        assert!(!is_firefox_launch(&[]));
    }
}
