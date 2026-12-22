use std::fs;
use std::io::Write;
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use std::{env, io, thread};

use serde_json::{Value, json};

use crate::cli::{self, Args};
use crate::client::{call, load_token, not_paired_message, pairing_steps};
use crate::host::{read_status, running_host};
use crate::paths::{home, private_directory, root_dir, socket_path, uid};
use crate::program::program;
use crate::protocol::{EXIT_FAILURE, EXTENSION_ID, Error, HOST_NAME, PROTOCOL, Result, str_field};
use crate::render::{approval_summary, scopes_summary};

pub fn manifest_path() -> Result<PathBuf> {
    let file = format!("{HOST_NAME}.json");
    if cfg!(target_os = "macos") {
        Ok(home()
            .join("Library/Application Support/Mozilla/NativeMessagingHosts")
            .join(file))
    } else if cfg!(target_os = "linux") {
        Ok(home().join(".mozilla/native-messaging-hosts").join(file))
    } else {
        Err(format!("setup does not support {} yet", env::consts::OS).into())
    }
}

/// The path Firefox should start. Package managers keep each version in its own directory (Homebrew's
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

/// Writes the native messaging manifest that lets Firefox start this binary.
fn register(out: &mut impl Write) -> Result<()> {
    let target = manifest_path()?;
    let executable = current_executable()?;
    private_directory(&root_dir())?;
    let previous = read_manifest(&target);
    if let Some(Some(previous)) = &previous
        && !ours(&previous.path, &executable)
    {
        return Err(format!(
            "{} registers a different program ({}). \
             If it is an old Context Tree install, delete the file and run `{} setup` again.",
            target.display(),
            previous.path,
            program()
        )
        .into());
    }
    let value = json!({
        "name": HOST_NAME,
        "description": "Context Tree local socket host",
        "path": executable.to_string_lossy(),
        "type": "stdio",
        "allowed_extensions": [EXTENSION_ID],
    });
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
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
    let leftovers = python_leftovers();
    for path in &leftovers {
        fs::remove_file(path)?;
    }
    if !leftovers.is_empty() {
        writeln!(out, "Removed {} files left by the Python bridge.", leftovers.len())?;
    }
    writeln!(out, "Registered {}", target.display())?;
    writeln!(out, "Firefox will start {}", executable.display())?;
    Ok(())
}

/// Names the switch as extension/_locales/en/messages.json labels it (`toolsConnect`, on the `optionsTools` page).
const TURN_ON: &str =
    "turn on “Let tools on this computer use Context Tree” in Context Tree Settings → Tools and agents";

fn reconnect() -> String {
    format!("reload Context Tree in Firefox, or {TURN_ON}")
}

/// Registers this binary with Firefox, waits for Firefox to start it, and pairs the client (cli by default).
/// Running it again repairs the registration and leaves a paired client as it is.
pub fn setup(out: &mut impl Write, err: &mut impl Write, args: &Args) -> Result<i32> {
    args.expect(0, 0)?;
    if args.remove {
        return unregister(out);
    }
    register(out)?;
    if args.no_pair {
        writeln!(
            out,
            "Next, {}. Then run `{} setup` to pair this command line.",
            reconnect(),
            program()
        )?;
        return Ok(0);
    }
    if !firefox_connected() {
        let not_connected = || {
            Error::Unavailable(format!(
                "Firefox is not connected yet. To finish, {}, then run `{} setup` again.",
                reconnect(),
                program()
            ))
        };
        if args.no_wait {
            return Err(not_connected());
        }
        writeln!(out, "Waiting for Firefox to connect: {}.", reconnect())?;
        out.flush()?;
        let deadline = Instant::now() + Duration::from_secs(args.wait.unwrap_or(300));
        while !firefox_connected() {
            if Instant::now() >= deadline {
                return Err(not_connected());
            }
            thread::sleep(Duration::from_millis(500));
        }
    }
    cli::pair(out, err, args)
}

fn firefox_connected() -> bool {
    matches!(call("system.describe", json!({}), None), Ok(Ok(_)))
}

fn unregister(out: &mut impl Write) -> Result<i32> {
    let target = manifest_path()?;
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

/// Where the binary lives must not be writable by anyone else, or they could replace what Firefox starts.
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

pub fn doctor(out: &mut impl Write, client: &str, json_output: bool) -> Result<i32> {
    let mut report = Report::default();
    let setup = format!("{} setup", program());
    let fix = format!("Run `{setup}`.");
    let target = match manifest_path() {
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
            let allowed = &value["allowed_extensions"];
            if !allowed
                .as_array()
                .is_some_and(|ids| ids.iter().any(|id| id == EXTENSION_ID))
            {
                problems += 1;
                let message = format!("{shown} allows {allowed}, not \"{EXTENSION_ID}\". {fix}");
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
                    format!("{shown} starts {path} for {EXTENSION_ID}"),
                )?;
            }
        }
    }
    let socket = socket_path();
    let status = read_status();
    match running_host() {
        None => {
            let reason = status
                .as_ref()
                .filter(|status| status.get("ok") == Some(&Value::Bool(false)))
                .and_then(|status| str_field(status, "message"))
                .map_or_else(
                    || format!("No host is running. Start Firefox with Context Tree, or {TURN_ON}."),
                    |message| format!("No host is running. The last one stopped: {message}"),
                );
            report.add(out, json_output, "fail", "host", reason)?;
            return finish(out, json_output, report);
        }
        Some(pid) => {
            if fs::symlink_metadata(&socket).is_ok_and(|info| info.file_type().is_socket()) {
                report.add(
                    out,
                    json_output,
                    "ok",
                    "host",
                    format!("Host is running (PID {pid}) on {}", socket.display()),
                )?;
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
                "Context Tree {version} in Firefox speaks protocol {PROTOCOL}; host {}",
                crate::VERSION
            );
            report.add(out, json_output, "ok", "extension", message)?;
        }
        Ok(Ok(describe)) => {
            let message = format!(
                "Context Tree in Firefox speaks protocol {}; this host needs {PROTOCOL}. Update the extension.",
                describe["protocol"]
            );
            report.add(out, json_output, "fail", "extension", message)?;
        }
        Ok(Err(error)) => {
            let reason = error.message.trim_end_matches('.');
            let message = format!("system.describe failed: {reason}. Update the extension.");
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
                    approval_summary(&status["approval"])
                );
                report.add(out, json_output, "ok", "pairing", message)?;
            }
            Ok(Ok(status)) => {
                let code = status["code"].as_str().unwrap_or_default();
                let message = format!("Client {client} waits for approval in Firefox: code {code}");
                report.add(out, json_output, "warn", "pairing", message)?;
            }
            Ok(Err(error)) if error.code == "unauthorized" => {
                let message = format!(
                    "Firefox no longer accepts client {client}'s token: it was revoked, or its pairing was rejected \
                     or expired. {}",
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
