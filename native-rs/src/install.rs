use std::fs;
use std::io::Write;
use std::os::unix::fs::{FileTypeExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::{env, io};

use serde_json::{Value, json};

use crate::EXIT_FAILURE;
use crate::host::running_host;
use crate::paths::{home, private_directory, root_dir, socket_path};
use crate::protocol::{EXTENSION_ID, HOST_NAME, Result};

fn manifest_path() -> Result<PathBuf> {
    let file = format!("{HOST_NAME}.json");
    if cfg!(target_os = "macos") {
        Ok(home()
            .join("Library/Application Support/Mozilla/NativeMessagingHosts")
            .join(file))
    } else if cfg!(target_os = "linux") {
        Ok(home().join(".mozilla/native-messaging-hosts").join(file))
    } else {
        Err(format!("install does not support {} yet", env::consts::OS).into())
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

fn current_executable() -> io::Result<PathBuf> {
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

/// Whether a registered path starts a Context Tree host: this binary, another copy of it, or bridge.py's launcher.
fn ours(path: &str, executable: &Path) -> bool {
    path.is_empty()
        || Path::new(path) == executable
        || Path::new(path)
            .file_name()
            .is_some_and(|name| name == "context-tree")
        || Path::new(path) == root_dir().join("launch")
}

pub fn install(out: &mut impl Write) -> Result<i32> {
    let target = manifest_path()?;
    let executable = current_executable()?;
    private_directory(&root_dir())?;
    let previous = read_manifest(&target);
    if let Some(Some(previous)) = &previous
        && !ours(&previous.path, &executable)
    {
        return Err(format!(
            "{} registers a different program ({}). \
             If it is an old Context Tree install, delete the file and run install again.",
            target.display(),
            previous.path
        )
        .into());
    }
    let value = json!({
        "name": HOST_NAME,
        "description": "Local Context Tree socket",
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
        writeln!(
            out,
            "Replaced an outdated registration in {}",
            target.display()
        )?;
    }
    writeln!(out, "Registered {}", target.display())?;
    writeln!(out, "Firefox will start {}", executable.display())?;
    writeln!(
        out,
        "Reload Context Tree in Firefox or click Connect local clients in its settings."
    )?;
    Ok(0)
}

pub fn doctor(out: &mut impl Write) -> Result<i32> {
    let mut failures = 0;
    let mut report = |level: &str, message: String| -> io::Result<()> {
        if level == "FAIL" {
            failures += 1;
        }
        writeln!(out, "{level:<5}{message}")
    };
    let fix = "Run `context-tree install`.";
    let target = match manifest_path() {
        Ok(target) => target,
        Err(error) => {
            report("FAIL", error.to_string())?;
            return Ok(EXIT_FAILURE);
        }
    };
    let shown = target.display();
    match read_manifest(&target) {
        None => report("FAIL", format!("{shown} is missing. {fix}"))?,
        Some(None) => report(
            "FAIL",
            format!("{shown} is not valid JSON. Delete it, then run `context-tree install`."),
        )?,
        Some(Some(Registration { path, value })) => {
            let mut problems = 0;
            if value["name"] != HOST_NAME || value["type"] != "stdio" {
                problems += 1;
                report(
                    "FAIL",
                    format!("{shown} must have name \"{HOST_NAME}\" and type \"stdio\". {fix}"),
                )?;
            }
            let allowed = &value["allowed_extensions"];
            if !allowed
                .as_array()
                .is_some_and(|ids| ids.iter().any(|id| id == EXTENSION_ID))
            {
                problems += 1;
                report(
                    "FAIL",
                    format!("{shown} allows {allowed}, not \"{EXTENSION_ID}\". {fix}"),
                )?;
            }
            if let Err(reason) = check_executable(&path) {
                problems += 1;
                report("FAIL", format!("{shown} starts {path}: {reason}. {fix}"))?;
            } else if let Ok(executable) = current_executable()
                && Path::new(&path) != executable
            {
                report(
                    "warn",
                    format!(
                        "{shown} starts {path}, not this binary ({}).",
                        executable.display()
                    ),
                )?;
            }
            if problems == 0 {
                report("ok", format!("{shown} starts {path} for {EXTENSION_ID}"))?;
            }
        }
    }
    let socket = socket_path();
    match running_host() {
        None => report(
            "warn",
            "No host is running. Click Connect local clients in Context Tree settings.".into(),
        )?,
        Some(pid) => {
            let listening =
                fs::symlink_metadata(&socket).is_ok_and(|info| info.file_type().is_socket());
            if listening {
                report(
                    "ok",
                    format!(
                        "Host is running (PID {pid}) and listening on {}",
                        socket.display()
                    ),
                )?;
            } else {
                report(
                    "FAIL",
                    format!(
                        "A host is running (PID {pid}) but {} is missing. Stop it and connect again.",
                        socket.display()
                    ),
                )?;
            }
        }
    }
    Ok(if failures > 0 { EXIT_FAILURE } else { 0 })
}

fn check_executable(path: &str) -> std::result::Result<(), &'static str> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err("the path is not absolute");
    }
    let info = fs::metadata(path).map_err(|_| "it does not exist")?;
    let mode = info.permissions().mode();
    if info.is_dir() || mode & 0o111 == 0 {
        return Err("it is not executable");
    }
    if mode & 0o022 != 0 {
        return Err("other users can modify it");
    }
    Ok(())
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
        assert_eq!(
            stable_executable(&binary).unwrap(),
            dir.join("bin/context-tree")
        );

        let other = dir.join("Caskroom/context-tree/1.0/context-tree");
        fs::create_dir_all(other.parent().unwrap()).unwrap();
        fs::write(&other, "").unwrap();
        assert_eq!(stable_executable(&other).unwrap(), other);
        fs::remove_dir_all(dir).unwrap();
    }
}
