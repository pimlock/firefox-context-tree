use clap::builder::styling::{AnsiColor, Effects, Styles};
use clap::{CommandFactory, FromArgMatches, Parser, Subcommand};

use crate::browser::Browser;
use crate::cli::Args;

const STYLES: Styles = Styles::styled()
    .header(AnsiColor::Green.on_default().effects(Effects::BOLD))
    .usage(AnsiColor::Green.on_default().effects(Effects::BOLD))
    .literal(AnsiColor::Cyan.on_default().effects(Effects::BOLD))
    .placeholder(AnsiColor::Cyan.on_default())
    .error(AnsiColor::Red.on_default().effects(Effects::BOLD))
    .valid(AnsiColor::Cyan.on_default().effects(Effects::BOLD))
    .invalid(AnsiColor::Yellow.on_default().effects(Effects::BOLD));

const ABOUT: &str = "Context Tree's native messaging host, command line and MCP server.

AI agents: run `context-tree agents` for how to read and change tabs with this command.";

const AFTER_HELP: &str = "Your terminal, AI agents and `mcp` share the client cli; `--client NAME` uses \
~/.context-tree/clients/NAME.token instead.

Exit status:
  0  success
  1  the request failed or the browser rejected it
  2  invalid command-line usage
  3  the browser or the Context Tree host is not connected
  4  the action is still waiting for approval (or still running)
  5  this client is not paired or not allowed to do this";

#[derive(Parser)]
#[command(
    name = "context-tree",
    about = ABOUT,
    after_help = AFTER_HELP,
    styles = STYLES,
    arg_required_else_help = true,
    disable_version_flag = true,
    max_term_width = 100
)]
pub struct Cli {
    #[command(subcommand)]
    command: Command,
    /// Print machine-readable JSON
    #[arg(long, global = true)]
    json: bool,
    /// Act as another paired client (default: cli)
    #[arg(long, global = true, value_name = "NAME")]
    client: Option<String>,
}

/// Alfred runs only on macOS.
const PAIR_NAME: &str = if cfg!(target_os = "macos") {
    "Client to pair: cli, alfred, or a name of your own"
} else {
    "Client to pair: cli, or a name of your own"
};

#[derive(Subcommand)]
enum Command {
    /// Register with the browser, then pair this command line; run again to repair
    #[command(display_order = 1)]
    Setup {
        /// Browser to register with; the Chrome build is experimental
        #[arg(long, value_enum, default_value_t, value_name = "BROWSER")]
        browser: Browser,
        /// Also ask to propose changes
        #[arg(long)]
        write: bool,
        /// Give up instead of waiting for the browser to connect
        #[arg(long)]
        no_wait: bool,
        /// Only register, without pairing
        #[arg(long)]
        no_pair: bool,
        /// Remove the registration with the browser
        #[arg(long, conflicts_with_all = ["write", "no_wait", "no_pair", "wait"])]
        remove: bool,
        /// Seconds to wait for the browser to connect (default 300)
        #[arg(long, value_name = "SECONDS")]
        wait: Option<u64>,
    },
    /// Pair a client (default: this command line); approve the code in the browser
    #[command(display_order = 2)]
    Pair {
        #[arg(help = PAIR_NAME)]
        name: Option<String>,
        /// Ask to propose changes, not only read
        #[arg(long)]
        write: bool,
        /// Label the browser shows for the client
        #[arg(long = "name", value_name = "TEXT")]
        label: Option<String>,
        /// Print the code and return without waiting for approval
        #[arg(long)]
        no_wait: bool,
        /// Seconds to wait for approval (default: until the request expires)
        #[arg(long, value_name = "SECONDS")]
        wait: Option<u64>,
        /// Pair again with a new token, even if already paired or waiting
        #[arg(long)]
        force: bool,
    },
    /// Check the registration, the running host, the extension and pairing
    #[command(display_order = 3)]
    Doctor {
        /// Browser whose registration to check; the Chrome build is experimental
        #[arg(long, value_enum, default_value_t, value_name = "BROWSER")]
        browser: Browser,
    },
    /// Show the connection, this client's access and the approval mode
    #[command(display_order = 4)]
    Status,

    /// List the contexts this client may read
    #[command(display_order = 10)]
    Contexts,
    /// Show one context's tabs
    #[command(display_order = 11)]
    Context {
        /// Context ID or exact name
        #[arg(value_name = "CONTEXT")]
        context: String,
    },
    /// Find tabs whose title, URL or note contains every word
    #[command(display_order = 12)]
    Search {
        #[arg(required = true, value_name = "WORD")]
        query: Vec<String>,
        /// Most results to show
        #[arg(long, value_name = "N")]
        limit: Option<u64>,
    },
    /// Switch to a tab, opening its context first if it is parked
    #[command(display_order = 13)]
    Focus {
        /// Context ID or exact name
        context: String,
        /// Stable tab ID from `context` or `search`
        tab_id: String,
    },
    /// Switch to a context's window, opening it if it is parked
    #[command(display_order = 14)]
    Open {
        /// Context ID or exact name
        context: String,
    },

    /// Propose a batch of changes: a JSON array, or {"operations": [...]}
    #[command(display_order = 20)]
    Apply {
        /// JSON file, or - for standard input
        #[arg(value_name = "FILE|-")]
        file: String,
        /// Why, shown on the approval card
        #[arg(long, value_name = "TEXT")]
        reason: Option<String>,
        /// Seconds to wait for approval and the result
        #[arg(long, value_name = "SECONDS")]
        wait: Option<u64>,
    },
    /// Wait for a pending action to be approved and run
    #[command(display_order = 21)]
    Wait {
        action_id: String,
        /// Seconds to wait (default 120)
        #[arg(long, value_name = "SECONDS")]
        wait: Option<u64>,
    },
    /// Show an action's state (default: this client's latest)
    #[command(display_order = 22)]
    Action { action_id: Option<String> },
    /// Withdraw a pending action
    #[command(display_order = 23)]
    Cancel { action_id: String },

    /// Print the guide for AI agents
    #[command(display_order = 30)]
    Agents {
        /// Install it as a skill in ~/.claude/skills and ~/.agents/skills
        #[arg(long)]
        install: bool,
    },
    /// Run a stdio MCP server for AI agents
    #[command(display_order = 31)]
    Mcp,
    /// Send one raw protocol 3 request and print every reply line
    #[command(display_order = 32)]
    Call {
        method: String,
        /// Parameters as a JSON object
        params: Option<String>,
    },
    /// Alfred Script Filter output (used by the Alfred workflow)
    #[command(display_order = 33)]
    Alfred {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true, hide = true)]
        args: Vec<String>,
    },
    /// Print the version
    #[command(display_order = 34)]
    Version,
}

/// The top-level help lists commands under these headings; clap itself has a single heading for all of them.
const GROUPS: &[(&str, &[&str])] = &[
    ("Set up", &["setup", "pair", "doctor", "status"]),
    ("Read", &["contexts", "context", "search", "focus", "open"]),
    (
        "Change (needs write access; you approve each batch in the browser)",
        &["apply", "wait", "action", "cancel"],
    ),
    ("Other", &["agents", "mcp", "call", "alfred", "version"]),
];

/// The command-line definition, with the top-level help grouped by what each command does.
fn command() -> clap::Command {
    let command = Cli::command();
    let (header, literal) = (STYLES.get_header(), STYLES.get_literal());
    let width = GROUPS
        .iter()
        .flat_map(|(_, names)| names.iter())
        .map(|name| name.len())
        .max()
        .unwrap_or(0);
    let mut groups = String::new();
    for (title, names) in GROUPS {
        groups += &format!("{header}{title}:{header:#}\n");
        for name in *names {
            let about = command
                .find_subcommand(name)
                .and_then(clap::Command::get_about)
                .map(ToString::to_string)
                .unwrap_or_default();
            groups += &format!("  {literal}{name:<width$}{literal:#}  {about}\n");
        }
        groups += "\n";
    }
    let template = format!(
        "{{about-with-newline}}\n{{usage-heading}} {{usage}}\n\n{groups}{header}Options:{header:#}\n{{options}}\n\n\
         Run `context-tree COMMAND --help` for a command's arguments.{{after-help}}"
    );
    command.help_template(template)
}

/// Parses the command line (without the program name).
pub fn parse<'a>(raw: impl IntoIterator<Item = &'a str>) -> Result<Cli, clap::Error> {
    let matches = command().try_get_matches_from(std::iter::once("context-tree").chain(raw))?;
    Cli::from_arg_matches(&matches)
}

impl Cli {
    /// The command's name and its options in the form the commands read them.
    pub fn into_args(self) -> (&'static str, Args) {
        let mut args = Args {
            json: self.json,
            client: self.client,
            ..Args::default()
        };
        let name = match self.command {
            Command::Setup {
                browser,
                write,
                no_wait,
                no_pair,
                remove,
                wait,
            } => {
                args.browser = browser;
                (args.write, args.no_wait, args.no_pair, args.remove, args.wait) =
                    (write, no_wait, no_pair, remove, wait);
                "setup"
            }
            Command::Pair {
                name,
                write,
                label,
                no_wait,
                wait,
                force,
            } => {
                args.positional.extend(name);
                (args.write, args.name, args.no_wait, args.wait, args.force) = (write, label, no_wait, wait, force);
                "pair"
            }
            Command::Doctor { browser } => {
                args.browser = browser;
                "doctor"
            }
            Command::Status => "status",
            Command::Contexts => "contexts",
            Command::Context { context } => {
                args.positional.push(context);
                "context"
            }
            Command::Search { query, limit } => {
                args.positional = query;
                args.limit = limit;
                "search"
            }
            Command::Focus { context, tab_id } => {
                args.positional = vec![context, tab_id];
                "focus"
            }
            Command::Open { context } => {
                args.positional.push(context);
                "open"
            }
            Command::Apply { file, reason, wait } => {
                args.positional.push(file);
                (args.reason, args.wait) = (reason, wait);
                "apply"
            }
            Command::Wait { action_id, wait } => {
                args.positional.push(action_id);
                args.wait = wait;
                "wait"
            }
            Command::Action { action_id } => {
                args.positional.extend(action_id);
                "action"
            }
            Command::Cancel { action_id } => {
                args.positional.push(action_id);
                "cancel"
            }
            Command::Agents { install } => {
                args.install = install;
                "agents"
            }
            Command::Mcp => "mcp",
            Command::Call { method, params } => {
                args.positional.push(method);
                args.positional.extend(params);
                "call"
            }
            Command::Alfred { args: rest } => {
                args.positional = rest;
                "alfred"
            }
            Command::Version => "version",
        };
        (name, args)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(values: &[&str]) -> Result<(&'static str, Args), clap::Error> {
        parse(values.iter().copied()).map(Cli::into_args)
    }

    #[test]
    fn the_definition_is_consistent() {
        command().debug_assert();
    }

    #[test]
    fn the_help_lists_every_command_once() {
        let grouped: Vec<&str> = GROUPS.iter().flat_map(|(_, names)| names.iter().copied()).collect();
        let command = Cli::command();
        let mut defined: Vec<&str> = command
            .get_subcommands()
            .map(clap::Command::get_name)
            .filter(|name| *name != "help")
            .collect();
        let mut sorted = grouped.clone();
        sorted.sort_unstable();
        defined.sort_unstable();
        assert_eq!(sorted, defined);
    }

    #[test]
    fn global_flags_go_anywhere_and_positionals_keep_their_order() {
        let (name, args) = parsed(&["--json", "search", "pull", "--limit", "5", "request", "--client=alfred"]).unwrap();
        assert_eq!(name, "search");
        assert_eq!(args.positional, ["pull", "request"]);
        assert_eq!(
            (args.limit, args.json, args.client.as_deref()),
            (Some(5), true, Some("alfred"))
        );
        assert_eq!(parsed(&["search", "--", "--json"]).unwrap().1.positional, ["--json"]);
        assert_eq!(parsed(&["apply", "-"]).unwrap().1.positional, ["-"]);
    }

    #[test]
    fn mistakes_are_usage_errors() {
        for bad in [
            &["search"][..],
            &["search", "x", "--limit", "x"],
            &["contexts", "--bogus"],
            &["apply", "plan.json", "--reason"],
            &["setup", "--remove", "--write"],
            &["install"],
            &["doctor", "--browser", "netscape"],
            &["pair", "--browser", "chrome"],
        ] {
            let error = parsed(bad).err().unwrap_or_else(|| panic!("{bad:?} parsed"));
            assert_eq!(error.exit_code(), 2, "{bad:?}");
        }
    }
}
