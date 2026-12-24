use std::fs;
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use std::{env, io, thread};

use serde_json::{Value, json};

use crate::browser::{Browser, capitalized};
use crate::cli::{self, Args};
use crate::client::{call, data_problem, load_token, not_paired_message, pairing_steps};
use crate::host::{browser_in_messages, read_status, reload_advice, running_browser, running_host};
use crate::paths::{private_directory, root_dir, socket_path, uid};
use crate::program::program;
use crate::protocol::{EXIT_FAILURE, Error, HOST_NAME, PROTOCOL, Result, str_field};
use crate::render::{approval_summary, scopes_summary};

/// The path the browser should start. Package managers keep each version in its own directory (Homebrew's
/// Cellar and Caskroom), so prefer the unversioned link that upgrades keep in place.
pub fn stable_executable(path: &Path) -> io::Result<PathBuf> {
    let text = path.to_string_lossy();
    for marker in ["/Cellar/", "/Caskroom/"] {
        if let Some((prefix, _)) = text.split_once(marker)
            && let Some(name) = path.file_name()
        {
            let link = Path::new(prefix).join("bin").join(name);
            if let (Ok(target), Ok(resolved)) = (fs::canonicalize(&link), fs::canonicalize(path))
                && target == resolved
            {
                return Ok(link);
            }
        }
    }
    std::path::absolute(path)
}

pub fn current_executable() -> io::Result<PathBuf> {
    stable_executable(&env::current_exe()?)
}

struct Registration {
    path: String,
    value: Value,
}

/// None when the file is missing; Some(None) when it exists but is not a JSON object.
fn read_manifest(path: &Path) -> Option<Option<Registration>> {
    let data = fs::read(path).ok()?;
    Some(match serde_json::from_slice::<Value>(&data) {
        Ok(value @ Value::Object(_)) => Some(Registration {
            path: value["path"].as_str().unwrap_or_default().to_owned(),
            value,
        }),
        _ => None,
    })
}

/// Whether a registered path starts a Context Tree host: this binary, another copy of it, or the Python bridge's launcher.
fn ours(path: &str, executable: &Path) -> bool {
    path.is_empty()
        || Path::new(path) == executable
        || Path::new(path).file_name().is_some_and(|name| name == "context-tree")
        || Path::new(path) == root_dir().join("launch")
}

/// Files the Python bridge (protocol 2) left in ~/.context-tree. Its per-request secrets are not used any more.
fn python_leftovers() -> Vec<PathBuf> {
    let root = root_dir();
    let mut found: Vec<PathBuf> = ["launch", "bridge.py", "review.token", "action-window.token"]
        .iter()
        .map(|name| root.join(name))
        .filter(|path| fs::symlink_metadata(path).is_ok())
        .collect();
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("action-") && name.ends_with(".token") && !found.contains(&entry.path()) {
                found.push(entry.path());
            }
        }
    }
    found
}

/// Writes the native messaging manifest that lets the browser start this binary.
fn register(out: &mut impl Write, browser: Browser) -> Result<()> {
    let target = browser.manifest_path()?;
    let executable = current_executable()?;
    private_directory(&root_dir())?;
    let previous = read_manifest(&target);
    if let Some(Some(previous)) = &previous
        && !ours(&previous.path, &executable)
    {
        return Err(format!(
            "{} registers a different program ({}). \
             If it is an old Context Tree install, delete the file and run `{}` again.",
            target.display(),
            previous.path,
            setup_command(browser)
        )
        .into());
    }
    let (allowed, extension) = browser.allowed();
    let value = json!({
        "name": HOST_NAME,
        "description": "Context Tree local socket host",
        "path": executable.to_string_lossy(),
        "type": "stdio",
        allowed: [extension],
    });
    if let Some(parent) = target.parent() {
        // Chrome keeps its whole profile here and creates the folder for its owner only.
        let mode = if browser == Browser::Firefox { 0o777 } else { 0o700 };
        fs::DirBuilder::new().recursive(true).mode(mode).create(parent)?;
    }
    let mut data = serde_json::to_vec_pretty(&value).map_err(|error| error.to_string())?;
    data.push(b'\n');
    fs::write(&target, data)?;
    fs::set_permissions(&target, fs::Permissions::from_mode(0o644))?;
    let replaced = match &previous {
        Some(Some(previous)) => Path::new(&previous.path) != executable,
        Some(None) => true,
        None => false,
    };
    if replaced {
        writeln!(out, "Replaced an outdated registration in {}", target.display())?;
    }
    // Firefox's old registration may still start them, so they stay until Firefox has a new one.
    let leftovers = if browser == Browser::Firefox {
        python_leftovers()
    } else {
        Vec::new()
    };
    for path in &leftovers {
        fs::remove_file(path)?;
    }
    if !leftovers.is_empty() {
        writeln!(out, "Removed {} files left by the Python bridge.", leftovers.len())?;
    }
    writeln!(out, "Registered {}", target.display())?;
    writeln!(out, "{} will start {}", browser.name(), executable.display())?;
    Ok(())
}

/// Names the switch as extension/_locales/en/messages.json labels it (`toolsConnect`, on the `optionsTools` page).
const TURN_ON: &str =
    "turn on “Let tools on this computer use Context Tree” in Context Tree Settings → Tools and agents";

/// Where the switch is, for a browser whose Settings are not in English.
const PLACE: &str = "If Settings is in another language, the switch is the first one on its sixth page.";

/// The extension connects by itself only once the user has turned the switch on.
fn reconnect(browser: Browser) -> String {
    format!("{TURN_ON} in {}, or reload the extension if it is on", browser.name())
}

fn setup_command(browser: Browser) -> String {
    format!("{} setup{}", program(), browser.flag())
}

/// Registers this binary with the browser, waits for the browser to start it, and pairs the client (cli by default).
/// Running it again repairs the registration and leaves a paired client as it is.
pub fn setup(out: &mut impl Write, err: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(0, 0)?;
    if args.remove {
        return unregister(out, args.browser);
    }
    let browser = args.browser;
    let command = setup_command(browser);
    register(out, browser)?;
    if args.no_pair {
        writeln!(
            out,
            "Next, {}. Then run `{command}` to pair this command line. {PLACE}",
            reconnect(browser)
        )?;
        return Ok(0);
    }
    if !connected(browser) {
        let not_connected = || {
            Error::Unavailable(format!(
                "{} is not connected yet. To finish, {}, then run `{command}` again. {PLACE}{}",
                browser.name(),
                reconnect(browser),
                in_the_way(browser)
            ))
        };
        if args.no_wait {
            return Err(not_connected());
        }
        writeln!(
            out,
            "Waiting for {} to connect: {}. {PLACE}{}",
            browser.name(),
            reconnect(browser),
            in_the_way(browser)
        )?;
        out.flush()?;
        let deadline = Instant::now() + Duration::from_secs(args.wait.unwrap_or(300));
        while !connected(browser) {
            if Instant::now() >= deadline {
                return Err(not_connected());
            }
            thread::sleep(Duration::from_millis(500));
        }
    }
    cli::pair(out, err, args)
}

fn connected(browser: Browser) -> bool {
    matches!(call("system.describe", json!({}), None), Ok(Ok(_))) && browser.may_be(running_browser().as_deref())
}

/// Says so when another browser's host keeps this browser from connecting.
fn in_the_way(browser: Browser) -> String {
    running_browser()
        .filter(|running| !browser.may_be(Some(running)))
        .map_or_else(String::new, |running| {
            format!(" The running host belongs to {running}: quit that browser, or turn off the switch there, first.")
        })
}

fn unregister(out: &mut impl Write, browser: Browser) -> Result<i32> {
    let target = browser.manifest_path()?;
    match read_manifest(&target) {
        None => writeln!(out, "{} is not registered.", target.display())?,
        Some(Some(previous)) if !ours(&previous.path, &current_executable()?) => {
            return Err(format!(
                "{} registers a different program ({}); left it alone.",
                target.display(),
                previous.path
            )
            .into());
        }
        Some(_) => {
            fs::remove_file(&target)?;
            writeln!(out, "Removed {}", target.display())?;
        }
    }
    writeln!(
        out,
        "Client tokens stay in {}. Delete that folder to forget them, and revoke the clients in Context Tree Settings.",
        root_dir().join("clients").display()
    )?;
    Ok(0)
}

#[derive(Default)]
struct Report {
    checks: Vec<Value>,
    failures: usize,
}

impl Report {
    fn add(&mut self, out: &mut impl Write, json: bool, level: &str, check: &str, message: String) -> io::Result<()> {
        if level == "fail" {
            self.failures += 1;
        }
        let shown = match level {
            "fail" => "FAIL",
            other => other,
        };
        if !json {
            writeln!(out, "{shown:<5}{message}")?;
        }
        self.checks
            .push(json!({"level": level, "check": check, "message": message}));
        Ok(())
    }
}

/// Where the binary lives must not be writable by anyone else, or they could replace what the browser starts.
fn check_executable(path: &str) -> std::result::Result<(), String> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err("the path is not absolute".into());
    }
    for marker in ["/Cellar/", "/Caskroom/"] {
        if path.to_string_lossy().contains(marker) {
            return Err("the path is a versioned Homebrew folder that upgrades delete".into());
        }
    }
    let info = fs::metadata(path).map_err(|_| "it does not exist".to_owned())?;
    let mode = info.permissions().mode();
    if info.is_dir() || mode & 0o111 == 0 {
        return Err("it is not executable".into());
    }
    let resolved = fs::canonicalize(path).map_err(|error| error.to_string())?;
    for item in resolved.ancestors() {
        let Ok(info) = fs::metadata(item) else { continue };
        if info.uid() != uid() && info.uid() != 0 {
            return Err(format!("{} belongs to another user", item.display()));
        }
        if others_can_replace(info.permissions().mode(), info.gid(), info.is_dir()) {
            return Err(format!("other users can modify {}", item.display()));
        }
    }
    Ok(())
}

/// Groups whose members can already act as root, so their write access gives nothing away. Homebrew makes its
/// folders writable by macOS's admin group (80).
const ROOT_EQUIVALENT_GROUPS: &[u32] = if cfg!(target_os = "macos") { &[0, 80] } else { &[0] };

fn others_can_replace(mode: u32, gid: u32, is_dir: bool) -> bool {
    // A sticky directory such as /tmp only lets owners replace their own files.
    if is_dir && mode & 0o1000 != 0 {
        return false;
    }
    mode & 0o002 != 0 || (mode & 0o020 != 0 && !ROOT_EQUIVALENT_GROUPS.contains(&gid))
}

pub fn doctor(out: &mut impl Write, browser: Browser, client: &str, json_output: bool) -> Result<i32> {
    let mut report = Report::default();
    let setup = setup_command(browser);
    let (allowed_key, extension) = browser.allowed();
    let fix = format!("Run `{setup}`.");
    let target = match browser.manifest_path() {
        Ok(target) => target,
        Err(error) => {
            report.add(out, json_output, "fail", "manifest", error.to_string())?;
            return finish(out, json_output, report);
        }
    };
    let shown = target.display();
    match read_manifest(&target) {
        None => report.add(
            out,
            json_output,
            "fail",
            "manifest",
            format!("{shown} is missing. {fix}"),
        )?,
        Some(None) => report.add(
            out,
            json_output,
            "fail",
            "manifest",
            format!("{shown} is not valid JSON. Delete it, then run `{setup}`."),
        )?,
        Some(Some(Registration { path, value })) => {
            let mut problems = 0;
            if value["name"] != HOST_NAME || value["type"] != "stdio" {
                problems += 1;
                let message = format!("{shown} must have name \"{HOST_NAME}\" and type \"stdio\". {fix}");
                report.add(out, json_output, "fail", "manifest", message)?;
            }
            let allowed = &value[allowed_key];
            if !allowed
                .as_array()
                .is_some_and(|ids| ids.iter().any(|id| id == extension))
            {
                problems += 1;
                let message = format!("{shown} allows {allowed}, not \"{extension}\". {fix}");
                report.add(out, json_output, "fail", "manifest", message)?;
            }
            if let Err(reason) = check_executable(&path) {
                problems += 1;
                report.add(
                    out,
                    json_output,
                    "fail",
                    "binary",
                    format!("{shown} starts {path}: {reason}. {fix}"),
                )?;
            } else if let Ok(executable) = current_executable()
                && Path::new(&path) != executable
            {
                let message = format!("{shown} starts {path}, not this binary ({}).", executable.display());
                report.add(out, json_output, "warn", "binary", message)?;
            }
            if problems == 0 {
                report.add(
                    out,
                    json_output,
                    "ok",
                    "manifest",
                    format!("{shown} starts {path} for {extension}"),
                )?;
            }
        }
    }
    let socket = socket_path();
    let status = read_status();
    let running = running_browser();
    let in_browser = running.as_ref().map_or_else(String::new, |name| format!(" in {name}"));
    match running_host() {
        None => {
            let reason = status
                .as_ref()
                .filter(|status| status.get("ok") == Some(&Value::Bool(false)))
                .and_then(|status| str_field(status, "message"))
                .map_or_else(
                    || {
                        format!(
                            "No host is running. Start {} with Context Tree, or {TURN_ON}. {PLACE}",
                            browser.name()
                        )
                    },
                    |message| format!("No host is running. The last one stopped: {message}"),
                );
            report.add(out, json_output, "fail", "host", reason)?;
            return finish(out, json_output, report);
        }
        Some(pid) => {
            if fs::symlink_metadata(&socket).is_ok_and(|info| info.file_type().is_socket()) {
                let (level, message) = match running.as_deref().filter(|name| !browser.may_be(Some(name))) {
                    None => ("ok", format!("Host is running (PID {pid}) on {}", socket.display())),
                    Some(other) => (
                        "warn",
                        format!(
                            "The running host (PID {pid}) on {} belongs to {other}, so {} cannot connect. \
                             Quit that browser, or turn off Context Tree's connection in its Settings, then reconnect.",
                            socket.display(),
                            browser.name()
                        ),
                    ),
                };
                report.add(out, json_output, level, "host", message)?;
            } else {
                let message = format!(
                    "A host is running (PID {pid}) but {} is missing. Stop it and reconnect.",
                    socket.display()
                );
                report.add(out, json_output, "fail", "host", message)?;
                return finish(out, json_output, report);
            }
        }
    }
    match call("system.describe", json!({}), None) {
        Ok(Ok(describe)) if describe["protocol"] == PROTOCOL => {
            let version = describe["extensionVersion"].as_str().unwrap_or("?");
            let message = format!(
                "Context Tree {version}{in_browser} speaks protocol {PROTOCOL}; host {}",
                crate::VERSION
            );
            report.add(out, json_output, "ok", "extension", message)?;
        }
        Ok(Ok(describe)) => {
            let message = format!(
                "Context Tree{in_browser} speaks protocol {}; this host needs {PROTOCOL}. Update the extension in {}.",
                describe["protocol"],
                browser_in_messages()
            );
            report.add(out, json_output, "fail", "extension", message)?;
        }
        // The browser or the extension hangs. Asking about the pairing would only wait as long again.
        Ok(Err(error)) if error.code == "unavailable" => {
            let reason = error.message.trim_end_matches('.');
            let message = format!("{reason}. {}", reload_advice(&browser_in_messages()));
            report.add(out, json_output, "fail", "extension", message)?;
            return finish(out, json_output, report);
        }
        Ok(Err(error)) => {
            let reason = error.message.trim_end_matches('.');
            let browser = browser_in_messages();
            let advice = if error.code == "unknown_method" {
                format!("Update the extension in {browser}.")
            } else {
                reload_advice(&browser)
            };
            let message = format!("system.describe failed: {reason}. {advice}");
            report.add(out, json_output, "fail", "extension", message)?;
        }
        Err(error) => report.add(out, json_output, "fail", "extension", error.to_string())?,
    }
    match load_token(client) {
        Err(Error::NotAuthorized(_)) => {
            report.add(out, json_output, "warn", "pairing", not_paired_message(client))?;
        }
        Err(error) => report.add(out, json_output, "fail", "pairing", error.to_string())?,
        Ok(token) => match call("client.status", json!({}), Some(&token)) {
            Ok(Ok(status)) if status["state"] == "paired" => {
                let message = format!(
                    "Client {client} is paired: {}; {}",
                    scopes_summary(&status["scopes"]),
                    approval_summary(&status["approval"], &browser_in_messages())
                );
                report.add(out, json_output, "ok", "pairing", message)?;
                if let Some(problem) = data_problem(&status) {
                    report.add(out, json_output, "fail", "permission", problem)?;
                }
            }
            Ok(Ok(status)) => {
                let code = status["code"].as_str().unwrap_or_default();
                let message = format!(
                    "Client {client} waits for approval in {}: code {code}",
                    browser_in_messages()
                );
                report.add(out, json_output, "warn", "pairing", message)?;
            }
            Ok(Err(error)) if error.code == "unauthorized" => {
                let message = format!(
                    "{} no longer accepts client {client}'s token: it was revoked, or its pairing was rejected \
                     or expired. {}",
                    capitalized(&browser_in_messages()),
                    pairing_steps(client)
                );
                report.add(out, json_output, "warn", "pairing", message)?;
            }
            Ok(Err(error)) => {
                let reason = error.message.trim_end_matches('.');
                let message = format!("Client {client}: {reason}. {}", pairing_steps(client));
                report.add(out, json_output, "warn", "pairing", message)?;
            }
            Err(error) => report.add(out, json_output, "fail", "pairing", error.to_string())?,
        },
    }
    finish(out, json_output, report)
}

fn finish(out: &mut impl Write, json_output: bool, report: Report) -> Result<i32> {
    if json_output {
        let text = serde_json::to_string_pretty(&json!({"ok": report.failures == 0, "checks": report.checks}))
            .map_err(|error| error.to_string())?;
        writeln!(out, "{text}")?;
    }
    Ok(if report.failures > 0 { EXIT_FAILURE } else { 0 })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn homebrew_cellar_paths_map_to_the_stable_bin_link() {
        let dir = std::env::temp_dir().join(format!("ct-stable-{}", std::process::id()));
        let cellar = dir.join("Cellar/context-tree/1.0/bin");
        fs::create_dir_all(&cellar).unwrap();
        fs::create_dir_all(dir.join("bin")).unwrap();
        let binary = cellar.join("context-tree");
        fs::write(&binary, "").unwrap();
        symlink(&binary, dir.join("bin/context-tree")).unwrap();
        assert_eq!(stable_executable(&binary).unwrap(), dir.join("bin/context-tree"));

        let other = dir.join("Caskroom/context-tree/1.0/context-tree");
        fs::create_dir_all(other.parent().unwrap()).unwrap();
        fs::write(&other, "").unwrap();
        assert_eq!(stable_executable(&other).unwrap(), other);
        assert!(
            check_executable(&other.to_string_lossy())
                .unwrap_err()
                .contains("versioned")
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_groups_that_can_act_as_root_may_write_to_the_binary_path() {
        assert!(!others_can_replace(0o755, 20, true));
        assert!(others_can_replace(0o775, 20, true), "a group that cannot become root");
        assert!(!others_can_replace(0o775, 0, true));
        assert_eq!(
            others_can_replace(0o775, 80, true),
            !cfg!(target_os = "macos"),
            "Homebrew's admin folders"
        );
        assert!(others_can_replace(0o757, 80, true), "world-writable");
        assert!(!others_can_replace(0o1777, 20, true), "sticky, like /tmp");
        assert!(others_can_replace(0o1777, 20, false), "sticky means nothing on a file");
    }
}
