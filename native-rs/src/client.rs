use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::EXIT_FAILURE;
use crate::paths::{private_directory, review_token_path, sibling, socket_dir, socket_path, uid};
use crate::protocol::{
    Error, LineError, Object, REVIEW_PROTOCOL, Result, TIMEOUT, decode_object, hex, is_request_id,
    is_secret, random_hex, read_line, str_field, validate_request,
};

const UNAVAILABLE_HINT: &str = "Check that Firefox is running with Context Tree, then click Connect local clients \
     in Context Tree Settings → Security → Local connection. \
     If the host is not installed, run `context-tree install` and reload the extension.";
const UNEXPECTED_REPLY: &str = "Unexpected reply from the Context Tree host.";

/// One host reply: the raw line, for printing, and the decoded object.
pub struct Reply {
    pub line: Vec<u8>,
    pub object: Object,
}

impl Reply {
    pub fn ok(&self) -> bool {
        self.object.get("ok").and_then(Value::as_bool) == Some(true)
    }

    pub fn error(&self, fallback: &str) -> Error {
        match str_field(&self.object, "error") {
            Some(message) if !message.is_empty() => message.into(),
            _ => fallback.into(),
        }
    }

    pub fn result(&self) -> Option<&Object> {
        self.object.get("result").and_then(Value::as_object)
    }
}

/// Sends one validated envelope to the host and returns its reply.
pub fn request(envelope: Value) -> Result<Reply> {
    let Value::Object(object) = &envelope else {
        return Err(UNEXPECTED_REPLY.into());
    };
    validate_request(object)?;
    let mut encoded = serde_json::to_vec(&envelope).map_err(|error| error.to_string())?;
    encoded.push(b'\n');
    let path = socket_path();
    let stream = UnixStream::connect(&path).map_err(|error| match error.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused => Error::Unavailable(format!(
            "Context Tree socket is unavailable at {}. {UNAVAILABLE_HINT}",
            path.display()
        )),
        _ => error.into(),
    })?;
    let limit = Some(TIMEOUT + Duration::from_secs(2));
    stream.set_read_timeout(limit)?;
    stream.set_write_timeout(limit)?;
    (&stream).write_all(&encoded).map_err(|_| {
        Error::Unavailable(format!(
            "The Context Tree host closed the connection. {UNAVAILABLE_HINT}"
        ))
    })?;
    let line = read_line(&mut BufReader::new(&stream)).map_err(|error| match error {
        LineError::Io(error)
            if matches!(
                error.kind(),
                io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
            ) =>
        {
            Error::Unavailable(
                "Timed out waiting for the Context Tree host. Check that Firefox is responsive."
                    .into(),
            )
        }
        LineError::Closed => Error::Unavailable(error.message()),
        _ => Error::Failure(error.message()),
    })?;
    match decode_object(&line) {
        Some(object) if object.get("ok").is_some_and(Value::is_boolean) => {
            Ok(Reply { line, object })
        }
        _ => Err(UNEXPECTED_REPLY.into()),
    }
}

pub fn print_json(out: &mut impl Write, line: &[u8]) -> io::Result<()> {
    match serde_json::from_slice::<Value>(line)
        .and_then(|value| serde_json::to_string_pretty(&value))
    {
        Ok(text) => writeln!(out, "{text}"),
        Err(_) => out.write_all(line),
    }
}

fn digest_of(token: &str) -> String {
    hex(&Sha256::digest(token.as_bytes()))
}

/// A private file in the socket directory, removed on drop unless it was renamed into place first.
struct Secret(PathBuf);

impl Secret {
    fn create(prefix: &str, token: &str) -> Result<Self> {
        let dir = socket_dir();
        private_directory(&dir)?;
        loop {
            let path = dir.join(format!("{prefix}{}", random_hex(8)));
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&path)
            {
                Ok(mut file) => {
                    let secret = Secret(path);
                    file.write_all(format!("{token}\n").as_bytes())?;
                    return Ok(secret);
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error.into()),
            }
        }
    }

    fn persist(&self, target: &Path) -> Result<()> {
        Ok(fs::rename(&self.0, target)?)
    }
}

impl Drop for Secret {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub fn load_token(path: &Path, explicit: bool) -> Result<String> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|error| match error.kind() {
            io::ErrorKind::NotFound if explicit => {
                "Action credential not found. Propose a request first.".into()
            }
            io::ErrorKind::NotFound => {
                Error::from("Run pair-review and approve access in Context Tree settings.")
            }
            _ => error.into(),
        })?;
    let info = file.metadata()?;
    if !info.is_file() || info.uid() != uid() || info.permissions().mode() & 0o077 != 0 {
        return Err("The credential must be an owner-only regular file.".into());
    }
    let mut buf = Vec::with_capacity(66);
    File::take(file, 66).read_to_end(&mut buf)?;
    let token = String::from_utf8_lossy(&buf);
    let token = token.strip_suffix('\n').unwrap_or(&token);
    if !is_secret(token) {
        return Err("Invalid credential. Request access again in Context Tree settings.".into());
    }
    Ok(token.to_owned())
}

fn action_credential_path(id: &str) -> Result<PathBuf> {
    if !is_request_id(id) {
        return Err("Invalid action request ID.".into());
    }
    Ok(sibling(&format!("action-{id}.token")))
}

pub fn pair_review(out: &mut impl Write) -> Result<i32> {
    let token = random_hex(32);
    let digest = digest_of(&token);
    let temporary = Secret::create("review-pair-", &token)?;
    let reply = request(json!({"v": REVIEW_PROTOCOL, "method": "review.pair", "digest": digest}))?;
    if !reply.ok() {
        return Err(reply.error("Firefox rejected the pairing request."));
    }
    temporary.persist(&review_token_path())?;
    let code = [
        &digest[0..4],
        &digest[4..8],
        &digest[8..12],
        &digest[12..16],
    ]
    .join("-");
    writeln!(out, "Pairing code: {code}")?;
    writeln!(
        out,
        "In Firefox, open Context Tree Settings and compare the code before approving access."
    )?;
    Ok(0)
}

pub fn review(out: &mut impl Write) -> Result<i32> {
    let token = load_token(&review_token_path(), false)?;
    let reply = request(json!({"v": REVIEW_PROTOCOL, "method": "review.tabs", "token": token}))?;
    print_json(out, &reply.line)?;
    Ok(if reply.ok() { 0 } else { EXIT_FAILURE })
}

fn load_plan(path: &str) -> Result<Vec<Value>> {
    let data = fs::read(path).map_err(|error| match error.kind() {
        io::ErrorKind::NotFound => format!("Plan file not found: {path}").into(),
        _ => Error::from(error),
    })?;
    let plan: Value = serde_json::from_slice(&data)
        .map_err(|error| format!("Plan file {path} is not valid JSON: {error}"))?;
    match plan {
        Value::Array(operations) if (1..=100).contains(&operations.len()) => Ok(operations),
        _ => Err("The plan must be a JSON array of 1 to 100 operations.".into()),
    }
}

pub fn propose(out: &mut impl Write, err: &mut impl Write, plan_path: &str) -> Result<i32> {
    let operations = load_plan(plan_path)?;
    let token = random_hex(32);
    let temporary = Secret::create("action-pending-", &token)?;
    let mut envelope = json!({
        "v": REVIEW_PROTOCOL, "method": "action.prepare", "digest": digest_of(&token), "operations": operations,
    });
    let window_path = sibling("action-window.token");
    if fs::symlink_metadata(&window_path).is_ok() {
        envelope["windowToken"] = load_token(&window_path, true)?.into();
    }
    let reply = request(envelope)?;
    if !reply.ok() {
        return Err(reply.error("Firefox rejected the request."));
    }
    let proposal = reply.result().ok_or(UNEXPECTED_REPLY)?;
    let id = str_field(proposal, "id").ok_or(UNEXPECTED_REPLY)?;
    temporary.persist(&action_credential_path(id)?)?;
    print_json(out, &reply.line)?;
    let message = match (
        str_field(proposal, "state"),
        str_field(proposal, "approvalMode"),
    ) {
        (Some("approved"), Some("unrestricted")) => {
            "Approval prompts are disabled. Execute this request before it expires."
        }
        (Some("approved"), _) => {
            "Approved by the active five-minute window. Execute this request before it expires."
        }
        _ => {
            "In Context Tree Settings, compare the code and inspect the exact changes before approving."
        }
    };
    writeln!(err, "{message}")?;
    Ok(0)
}

pub fn action_command(
    out: &mut impl Write,
    err: &mut impl Write,
    method: &str,
    id: &str,
) -> Result<i32> {
    let token = load_token(&action_credential_path(id)?, true)?;
    let reply = request(json!({"v": REVIEW_PROTOCOL, "method": method, "id": id, "token": token}))?;
    print_json(out, &reply.line)?;
    let Some(receipt) = reply.result().filter(|_| reply.ok()) else {
        return Ok(EXIT_FAILURE);
    };
    if let Some(window) = receipt.get("approvalWindow").and_then(Value::as_object)
        && str_field(window, "scope") != Some("all-clients")
        && let Err(error) = Secret::create("action-window-", &token)
            .and_then(|secret| secret.persist(&sibling("action-window.token")))
    {
        writeln!(
            err,
            "Receipt received, but the automatic approval credential could not be cached: {error}"
        )?;
    }
    Ok(match str_field(receipt, "state") {
        Some("failed" | "interrupted" | "expired" | "rejected") => EXIT_FAILURE,
        _ => 0,
    })
}
