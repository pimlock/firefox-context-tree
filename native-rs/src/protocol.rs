use std::fmt;
use std::io::{self, BufRead, Read, Write};
use std::time::Duration;

use serde_json::{Map, Value};

pub const EXTENSION_ID: &str = "context-tree@pimlock.github.io";
pub const HOST_NAME: &str = "context_tree";
pub const REVIEW_PROTOCOL: u64 = 2;
pub const MAX_MESSAGE: usize = 1024 * 1024;
pub const TIMEOUT: Duration = Duration::from_secs(30);
pub const READ_ONLY_ERROR: &str =
    "The socket accepts paired read-only requests and supported action requests only.";
const INVALID_ACTION: &str = "Invalid action request.";
const INVALID_REVIEW: &str = "Invalid review request.";

pub type Object = Map<String, Value>;

/// `Unavailable` maps to exit status 3 (Firefox or the host is not connected), `Failure` to 1.
#[derive(Debug, PartialEq)]
pub enum Error {
    Unavailable(String),
    Failure(String),
}

pub type Result<T> = std::result::Result<T, Error>;

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Unavailable(message) | Error::Failure(message) => f.write_str(message),
        }
    }
}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        Error::Failure(error.to_string())
    }
}

impl From<String> for Error {
    fn from(message: String) -> Self {
        Error::Failure(message)
    }
}

impl From<&str> for Error {
    fn from(message: &str) -> Self {
        Error::Failure(message.to_owned())
    }
}

#[derive(Debug, PartialEq)]
pub enum FrameError {
    /// A clean end of stream before any header byte.
    Eof,
    /// The frame was larger than 1 MB and has been drained, so the stream is still aligned.
    Oversized(usize),
    Invalid(&'static str),
}

// Firefox frames native messages with a 32-bit length in native byte order.
pub fn write_frame(w: &mut impl Write, payload: &[u8]) -> io::Result<()> {
    if payload.len() > MAX_MESSAGE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Message exceeds the Firefox message limit",
        ));
    }
    let mut buf = Vec::with_capacity(4 + payload.len());
    buf.extend_from_slice(&(payload.len() as u32).to_ne_bytes());
    buf.extend_from_slice(payload);
    w.write_all(&buf)
}

fn read_full(r: &mut impl Read, buf: &mut [u8]) -> io::Result<usize> {
    let mut filled = 0;
    while filled < buf.len() {
        match r.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
    Ok(filled)
}

pub fn read_frame(r: &mut impl Read) -> std::result::Result<Vec<u8>, FrameError> {
    let mut header = [0u8; 4];
    match read_full(r, &mut header) {
        Ok(0) => return Err(FrameError::Eof),
        Ok(4) => {}
        _ => return Err(FrameError::Invalid("Incomplete Firefox message header")),
    }
    let length = u32::from_ne_bytes(header) as usize;
    if length == 0 {
        return Err(FrameError::Invalid("Invalid Firefox message length"));
    }
    if length > MAX_MESSAGE {
        let drained = io::copy(&mut r.take(length as u64), &mut io::sink());
        if drained.ok() != Some(length as u64) {
            return Err(FrameError::Invalid("Incomplete Firefox message"));
        }
        return Err(FrameError::Oversized(length));
    }
    let mut payload = vec![0; length];
    match read_full(r, &mut payload) {
        Ok(n) if n == length => Ok(payload),
        _ => Err(FrameError::Invalid("Incomplete Firefox message")),
    }
}

#[derive(Debug)]
pub enum LineError {
    Io(io::Error),
    Closed,
    TooLong,
}

pub const LINE_TOO_LONG: &str = "Expected one JSON line of at most 1 MB";
pub const CONNECTION_CLOSED: &str = "The connection closed before a reply was received.";

impl LineError {
    pub fn message(&self) -> String {
        match self {
            LineError::Io(error) => error.to_string(),
            LineError::Closed => CONNECTION_CLOSED.to_owned(),
            LineError::TooLong => LINE_TOO_LONG.to_owned(),
        }
    }
}

/// Reads one newline-terminated JSON value of at most 1 MB, newline included.
pub fn read_line(r: &mut impl BufRead) -> std::result::Result<Vec<u8>, LineError> {
    let mut line = Vec::new();
    r.take(MAX_MESSAGE as u64 + 1)
        .read_until(b'\n', &mut line)
        .map_err(LineError::Io)?;
    if line.len() > MAX_MESSAGE {
        return Err(LineError::TooLong);
    }
    if line.last() != Some(&b'\n') {
        return Err(if line.is_empty() {
            LineError::Closed
        } else {
            LineError::TooLong
        });
    }
    Ok(line)
}

/// Parses a JSON object. Anything else (including NaN, which is not JSON) yields None.
pub fn decode_object(data: &[u8]) -> Option<Object> {
    match serde_json::from_slice(data) {
        Ok(Value::Object(object)) => Some(object),
        _ => None,
    }
}

fn is_hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn is_secret(value: &str) -> bool {
    is_hex(value, 64)
}

pub fn is_request_id(value: &str) -> bool {
    is_hex(value, 32)
}

fn is_stable_id(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn str_field<'a>(object: &'a Object, key: &str) -> Option<&'a str> {
    object.get(key).and_then(Value::as_str)
}

fn has_exactly(object: &Object, keys: &[&str]) -> bool {
    object.len() == keys.len() && keys.iter().all(|key| object.contains_key(*key))
}

/// bridge.py compares with `== 2`, so 2 and 2.0 match but the string "2" does not.
pub fn is_version(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Number(n)) if n.as_f64() == Some(REVIEW_PROTOCOL as f64))
}

fn secret_field(object: &Object, key: &str) -> bool {
    str_field(object, key).is_some_and(is_secret)
}

/// Mirrors bridge.py: the host forwards only the review and action methods, with exact fields.
pub fn validate_request(request: &Object) -> std::result::Result<(), &'static str> {
    if !is_version(request.get("v")) {
        return Err(READ_ONLY_ERROR);
    }
    let Some(method) = str_field(request, "method") else {
        return Err(READ_ONLY_ERROR);
    };
    let valid = match method {
        "action.prepare" => {
            let allowed = ["v", "method", "digest", "operations", "windowToken"];
            let operations = request.get("operations").and_then(Value::as_array);
            let ok = request.keys().all(|key| allowed.contains(&key.as_str()))
                && secret_field(request, "digest")
                && operations.is_some_and(|ops| (1..=100).contains(&ops.len()))
                && (!request.contains_key("windowToken") || secret_field(request, "windowToken"));
            return if ok { Ok(()) } else { Err(INVALID_ACTION) };
        }
        "action.status" | "action.execute" => {
            let ok = has_exactly(request, &["v", "method", "id", "token"])
                && str_field(request, "id").is_some_and(is_request_id)
                && secret_field(request, "token");
            return if ok { Ok(()) } else { Err(INVALID_ACTION) };
        }
        "review.focus" => {
            has_exactly(request, &["v", "method", "token", "contextId", "tabId"])
                && secret_field(request, "token")
                && str_field(request, "contextId").is_some_and(is_stable_id)
                && str_field(request, "tabId").is_some_and(is_stable_id)
        }
        "review.pair" | "review.tabs" => {
            let field = if method == "review.pair" {
                "digest"
            } else {
                "token"
            };
            has_exactly(request, &["v", "method", field]) && secret_field(request, field)
        }
        _ => return Err(READ_ONLY_ERROR),
    };
    if valid { Ok(()) } else { Err(INVALID_REVIEW) }
}

pub fn random_hex(size: usize) -> String {
    let mut buf = vec![0u8; size];
    getrandom::fill(&mut buf).expect("the operating system random source failed");
    hex(&buf)
}

pub fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(DIGITS[(byte >> 4) as usize] as char);
        out.push(DIGITS[(byte & 0xf) as usize] as char);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn secret() -> String {
        "a".repeat(64)
    }

    #[test]
    fn validate_request_matches_bridge_py() {
        let s = secret();
        let b32 = "b".repeat(32);
        let many = format!("{}1", "1,".repeat(100));
        let upper = format!("A{}", &s[1..]);
        let cases: Vec<(String, &str)> = vec![
            (
                format!(r#"{{"v":2,"method":"review.tabs","token":"{s}"}}"#),
                "",
            ),
            (
                format!(r#"{{"v":2.0,"method":"review.pair","digest":"{s}"}}"#),
                "",
            ),
            (
                format!(
                    r#"{{"v":2,"method":"review.focus","token":"{s}","contextId":"c1","tabId":"t_1-x"}}"#
                ),
                "",
            ),
            (
                format!(
                    r#"{{"v":2,"method":"action.prepare","digest":"{s}","operations":[{{}}]}}"#
                ),
                "",
            ),
            (
                format!(
                    r#"{{"v":2,"method":"action.prepare","digest":"{s}","operations":[{{}}],"windowToken":"{s}"}}"#
                ),
                "",
            ),
            (
                format!(r#"{{"v":2,"method":"action.execute","id":"{b32}","token":"{s}"}}"#),
                "",
            ),
            (
                format!(r#"{{"v":1,"method":"review.tabs","token":"{s}"}}"#),
                READ_ONLY_ERROR,
            ),
            (
                format!(r#"{{"v":"2","method":"review.tabs","token":"{s}"}}"#),
                READ_ONLY_ERROR,
            ),
            (
                r#"{"v":true,"method":"review.tabs"}"#.to_owned(),
                READ_ONLY_ERROR,
            ),
            (
                r#"{"v":2,"method":"tab.close"}"#.to_owned(),
                READ_ONLY_ERROR,
            ),
            (r#"{"v":2}"#.to_owned(), READ_ONLY_ERROR),
            (
                format!(r#"{{"v":2,"method":"review.tabs","token":"{s}","x":1}}"#),
                INVALID_REVIEW,
            ),
            (
                format!(r#"{{"v":2,"method":"review.tabs","token":"{upper}"}}"#),
                INVALID_REVIEW,
            ),
            (
                format!(
                    r#"{{"v":2,"method":"review.focus","token":"{s}","contextId":"c/1","tabId":"t"}}"#
                ),
                INVALID_REVIEW,
            ),
            (
                format!(r#"{{"v":2,"method":"action.prepare","digest":"{s}","operations":[]}}"#),
                INVALID_ACTION,
            ),
            (
                format!(r#"{{"v":2,"method":"action.prepare","digest":"{s}","operations":{{}}}}"#),
                INVALID_ACTION,
            ),
            (
                format!(
                    r#"{{"v":2,"method":"action.prepare","digest":"{s}","operations":[{many}]}}"#
                ),
                INVALID_ACTION,
            ),
            (
                format!(
                    r#"{{"v":2,"method":"action.prepare","digest":"{s}","operations":[1],"windowToken":5}}"#
                ),
                INVALID_ACTION,
            ),
            (
                format!(r#"{{"v":2,"method":"action.status","id":"short","token":"{s}"}}"#),
                INVALID_ACTION,
            ),
        ];
        for (request, want) in cases {
            let object = decode_object(request.as_bytes()).expect(&request);
            let got = validate_request(&object).err().unwrap_or("");
            assert_eq!(got, want, "{request}");
        }
    }

    #[test]
    fn non_json_numbers_are_rejected() {
        for value in ["NaN", "Infinity", "-Infinity"] {
            let data = format!(r#"{{"v":2,"operations":[{value}]}}"#);
            assert!(
                decode_object(data.as_bytes()).is_none(),
                "{value} was accepted"
            );
        }
    }

    #[test]
    fn frames_round_trip_and_oversized_frames_keep_the_stream_aligned() {
        let mut stream = Vec::new();
        stream.extend_from_slice(&((MAX_MESSAGE + 1) as u32).to_ne_bytes());
        stream.extend(std::iter::repeat_n(b'x', MAX_MESSAGE + 1));
        write_frame(&mut stream, br#"{"ok":true}"#).unwrap();
        let mut reader = stream.as_slice();
        assert_eq!(
            read_frame(&mut reader),
            Err(FrameError::Oversized(MAX_MESSAGE + 1))
        );
        assert_eq!(read_frame(&mut reader).unwrap(), br#"{"ok":true}"#);
        assert_eq!(read_frame(&mut reader), Err(FrameError::Eof));
        assert!(write_frame(&mut io::sink(), &vec![b'x'; MAX_MESSAGE + 1]).is_err());
    }

    #[test]
    fn truncated_frames_are_invalid() {
        assert_eq!(
            read_frame(&mut &[1u8, 0][..]),
            Err(FrameError::Invalid("Incomplete Firefox message header"))
        );
        let mut stream = 10u32.to_ne_bytes().to_vec();
        stream.extend_from_slice(b"abc");
        assert_eq!(
            read_frame(&mut stream.as_slice()),
            Err(FrameError::Invalid("Incomplete Firefox message"))
        );
    }

    #[test]
    fn lines_are_limited_to_one_megabyte() {
        assert_eq!(read_line(&mut &b"{}\n"[..]).unwrap(), b"{}\n");
        assert!(matches!(read_line(&mut &b""[..]), Err(LineError::Closed)));
        assert!(matches!(
            read_line(&mut &b"{}"[..]),
            Err(LineError::TooLong)
        ));
        let long = vec![b' '; MAX_MESSAGE + 1];
        assert!(matches!(
            read_line(&mut long.as_slice()),
            Err(LineError::TooLong)
        ));
    }
}
