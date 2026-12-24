use std::fmt;
use std::io::{self, BufRead, Read, Write};
use std::sync::OnceLock;
use std::time::Duration;

use serde::de::{self, DeserializeSeed, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Number, Value, json};

pub const EXTENSION_ID: &str = "context-tree@pimlock.github.io";
/// The Chrome build's ID, fixed by the public key in its manifest.
pub const CHROME_EXTENSION_ORIGIN: &str = "chrome-extension://dlnnjcldaipfcbliieliajbkgbbkhfpb/";
pub const HOST_NAME: &str = "context_tree";
pub const PROTOCOL: u64 = 3;
pub const MAX_MESSAGE: usize = 1024 * 1024;
pub const TIMEOUT: Duration = Duration::from_secs(30);
pub const MAX_WAIT_MS: u64 = 300_000;
pub const SCHEMA_TEXT: &str = include_str!("../../api/v3.schema.json");

pub type Object = Map<String, Value>;

/// How a command failed. Each kind has its own exit status.
#[derive(Debug, PartialEq)]
pub enum Error {
    /// Exit 1: the request failed or Firefox rejected it.
    Failure(String),
    /// Exit 2: invalid command-line usage.
    Usage(String),
    /// Exit 3: Firefox or the Context Tree host is not connected.
    Unavailable(String),
    /// Exit 5: this client is not paired, or not allowed to do this.
    NotAuthorized(String),
}

pub type Result<T> = std::result::Result<T, Error>;

pub const EXIT_FAILURE: i32 = 1;
pub const EXIT_USAGE: i32 = 2;
pub const EXIT_UNAVAILABLE: i32 = 3;
pub const EXIT_PENDING: i32 = 4;
pub const EXIT_NOT_AUTHORIZED: i32 = 5;

impl Error {
    pub fn exit_code(&self) -> i32 {
        match self {
            Error::Failure(_) => EXIT_FAILURE,
            Error::Usage(_) => EXIT_USAGE,
            Error::Unavailable(_) => EXIT_UNAVAILABLE,
            Error::NotAuthorized(_) => EXIT_NOT_AUTHORIZED,
        }
    }

    /// What `--json` prints as `error`.
    pub fn to_json(&self) -> Value {
        let kind = match self {
            Error::Failure(_) => "failure",
            Error::Usage(_) => "usage",
            Error::Unavailable(_) => "unavailable",
            Error::NotAuthorized(_) => "not_authorized",
        };
        json!({"kind": kind, "message": self.message()})
    }

    pub fn message(&self) -> &str {
        match self {
            Error::Failure(message)
            | Error::Usage(message)
            | Error::Unavailable(message)
            | Error::NotAuthorized(message) => message,
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.message())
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

/// The embedded protocol 3 schema. It is part of the binary, so it always parses.
pub fn schema() -> &'static Value {
    static SCHEMA: OnceLock<Value> = OnceLock::new();
    SCHEMA.get_or_init(|| serde_json::from_str(SCHEMA_TEXT).expect("api/v3.schema.json is valid JSON"))
}

/// Method names in the schema's `methods` map, which the host forwards.
pub fn methods() -> impl Iterator<Item = &'static str> {
    schema()["methods"]
        .as_object()
        .into_iter()
        .flat_map(|methods| methods.keys().map(String::as_str))
}

pub fn is_method(name: &str) -> bool {
    methods().any(|method| method == name)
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
            "Message exceeds the browser message limit",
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
        _ => return Err(FrameError::Invalid("Incomplete browser message header")),
    }
    let length = u32::from_ne_bytes(header) as usize;
    if length == 0 {
        return Err(FrameError::Invalid("Invalid browser message length"));
    }
    if length > MAX_MESSAGE {
        let drained = io::copy(&mut r.take(length as u64), &mut io::sink());
        if drained.ok() != Some(length as u64) {
            return Err(FrameError::Invalid("Incomplete browser message"));
        }
        return Err(FrameError::Oversized(length));
    }
    let mut payload = vec![0; length];
    match read_full(r, &mut payload) {
        Ok(n) if n == length => Ok(payload),
        _ => Err(FrameError::Invalid("Incomplete browser message")),
    }
}

#[derive(Debug)]
pub enum LineError {
    Io(io::Error),
    Closed,
    TooLong,
}

pub const LINE_TOO_LONG: &str = "Expected one JSON line of at most 1 MB.";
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

/// Reads one newline-terminated line of at most 1 MB, newline included.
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

/// Builds a Value like serde_json does, but fails on duplicate object keys.
struct Strict;

impl<'de> DeserializeSeed<'de> for Strict {
    type Value = Value;

    fn deserialize<D: de::Deserializer<'de>>(self, deserializer: D) -> std::result::Result<Value, D::Error> {
        deserializer.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Strict {
    type Value = Value;

    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a JSON value")
    }

    fn visit_bool<E>(self, value: bool) -> std::result::Result<Value, E> {
        Ok(Value::Bool(value))
    }

    fn visit_i64<E>(self, value: i64) -> std::result::Result<Value, E> {
        Ok(Value::Number(value.into()))
    }

    fn visit_u64<E>(self, value: u64) -> std::result::Result<Value, E> {
        Ok(Value::Number(value.into()))
    }

    fn visit_f64<E: de::Error>(self, value: f64) -> std::result::Result<Value, E> {
        Number::from_f64(value)
            .map(Value::Number)
            .ok_or_else(|| E::custom("numbers must be finite"))
    }

    fn visit_str<E>(self, value: &str) -> std::result::Result<Value, E> {
        Ok(Value::String(value.to_owned()))
    }

    fn visit_string<E>(self, value: String) -> std::result::Result<Value, E> {
        Ok(Value::String(value))
    }

    fn visit_unit<E>(self) -> std::result::Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<Value, A::Error> {
        let mut items = Vec::new();
        while let Some(item) = seq.next_element_seed(Strict)? {
            items.push(item);
        }
        Ok(Value::Array(items))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> std::result::Result<Value, A::Error> {
        let mut object = Map::new();
        while let Some(key) = map.next_key::<String>()? {
            if object.contains_key(&key) {
                return Err(de::Error::custom(format!("duplicate key {key:?}")));
            }
            let value = map.next_value_seed(Strict)?;
            object.insert(key, value);
        }
        Ok(Value::Object(object))
    }
}

/// Parses strict JSON: no NaN or Infinity, no duplicate keys, nothing after the value.
pub fn parse_strict(data: &[u8]) -> std::result::Result<Value, String> {
    let mut deserializer = serde_json::Deserializer::from_slice(data);
    let value = Strict
        .deserialize(&mut deserializer)
        .map_err(|error| error.to_string())?;
    deserializer.end().map_err(|error| error.to_string())?;
    Ok(value)
}

pub fn parse_object(data: &[u8]) -> Option<Object> {
    match parse_strict(data) {
        Ok(Value::Object(object)) => Some(object),
        _ => None,
    }
}

pub fn is_hex(value: &str, length: usize) -> bool {
    value.len() == length && value.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn is_token(value: &str) -> bool {
    is_hex(value, 64)
}

pub fn is_action_id(value: &str) -> bool {
    is_hex(value, 32)
}

/// `^[A-Za-z0-9._:-]{1,64}$`, the Request id pattern.
pub fn is_request_id(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
}

pub fn str_field<'a>(object: &'a Object, key: &str) -> Option<&'a str> {
    object.get(key).and_then(Value::as_str)
}

/// An API error object as the schema's `Error` definition describes it.
pub fn error_object(code: &str, message: &str, retryable: bool) -> Value {
    json!({"code": code, "message": message, "retryable": retryable})
}

pub fn error_reply(id: Option<&str>, code: &str, message: &str, retryable: bool) -> Value {
    json!({"id": id, "ok": false, "error": error_object(code, message, retryable)})
}

/// A request envelope the host has checked and may forward.
#[derive(Debug)]
pub struct Envelope {
    pub id: String,
    pub wait_ms: Option<u64>,
}

/// A failure the host answers itself, without asking Firefox.
#[derive(Debug, PartialEq)]
pub struct Rejection {
    pub id: Option<String>,
    pub code: &'static str,
    pub message: String,
}

impl Rejection {
    pub fn reply(&self) -> Value {
        error_reply(self.id.as_deref(), self.code, &self.message, false)
    }
}

const ENVELOPE_FIELDS: [&str; 5] = ["v", "id", "method", "auth", "params"];

/// Checks a request against the schema's `Request` definition. Params pass through unchecked.
pub fn check_envelope(request: &Value) -> std::result::Result<Envelope, Rejection> {
    let reject = |id: Option<&str>, code, message: String| Rejection {
        id: id.map(str::to_owned),
        code,
        message,
    };
    let Value::Object(request) = request else {
        return Err(reject(
            None,
            "invalid_request",
            "The request must be a JSON object.".into(),
        ));
    };
    let id = str_field(request, "id").filter(|id| is_request_id(id));
    let Some(request_id) = id else {
        return Err(reject(
            None,
            "invalid_request",
            "id must be a string of 1 to 64 letters, digits, '.', '_', ':' or '-'.".into(),
        ));
    };
    if let Some(extra) = request.keys().find(|key| !ENVELOPE_FIELDS.contains(&key.as_str())) {
        return Err(reject(
            id,
            "invalid_request",
            format!("Unknown request field {extra:?}."),
        ));
    }
    let version = request.get("v").and_then(Value::as_f64);
    if version != Some(PROTOCOL as f64) {
        return Err(reject(
            id,
            "invalid_request",
            "This host speaks protocol 3: send \"v\": 3.".into(),
        ));
    }
    match request.get("method") {
        Some(Value::String(method)) if is_method(method) => {}
        Some(Value::String(method)) => {
            return Err(reject(id, "unknown_method", format!("Unknown method {method:?}.")));
        }
        _ => return Err(reject(id, "invalid_request", "method must be a string.".into())),
    }
    if let Some(auth) = request.get("auth")
        && !auth.as_str().is_some_and(is_token)
    {
        return Err(reject(
            id,
            "invalid_request",
            "auth must be the client's 64-character lowercase hex token.".into(),
        ));
    }
    let Some(Value::Object(params)) = request.get("params") else {
        return Err(reject(id, "invalid_request", "params must be an object.".into()));
    };
    let wait_ms = params
        .get("waitMs")
        .and_then(Value::as_f64)
        .map(|wait| wait.clamp(0.0, MAX_WAIT_MS as f64) as u64);
    Ok(Envelope {
        id: request_id.to_owned(),
        wait_ms,
    })
}

/// 30 seconds. CONTEXT_TREE_TIMEOUT_MS shortens it for tests of the timeout path.
pub fn base_timeout() -> Duration {
    std::env::var("CONTEXT_TREE_TIMEOUT_MS")
        .ok()
        .and_then(|ms| ms.parse().ok())
        .map_or(TIMEOUT, Duration::from_millis)
}

/// 30 seconds, or `waitMs` + 30 seconds when the request waits.
pub fn request_timeout(wait_ms: Option<u64>) -> Duration {
    base_timeout() + Duration::from_millis(wait_ms.unwrap_or(0))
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

    fn check(text: &str) -> std::result::Result<Envelope, Rejection> {
        check_envelope(&parse_strict(text.as_bytes()).unwrap())
    }

    #[test]
    fn methods_match_the_request_definition() {
        let listed: Vec<&str> = schema()["$defs"]["Request"]["properties"]["method"]["enum"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap())
            .collect();
        assert_eq!(methods().collect::<Vec<_>>(), listed);
        assert!(is_method("action.submit"));
        assert!(!is_method("action.execute"));
    }

    #[test]
    fn envelope_examples_from_the_schema_folder() {
        let examples: Value = serde_json::from_str(include_str!("../../api/examples/v3/Request.json")).unwrap();
        for valid in examples["valid"].as_array().unwrap() {
            assert!(check_envelope(valid).is_ok(), "{valid}");
        }
        for invalid in examples["invalid"].as_array().unwrap() {
            assert!(check_envelope(&invalid["value"]).is_err(), "{invalid}");
        }
    }

    #[test]
    fn envelope_rejections_carry_the_id_and_code() {
        let token = "a".repeat(64);
        let ok = check(&format!(
            r#"{{"v":3,"id":"r1","method":"action.wait","auth":"{token}","params":{{"actionId":"x","waitMs":5000}}}}"#
        ))
        .unwrap();
        assert_eq!((ok.id.as_str(), ok.wait_ms), ("r1", Some(5000)));
        let huge = check(r#"{"v":3,"id":"r1","method":"action.wait","params":{"waitMs":1e9}}"#).unwrap();
        assert_eq!(huge.wait_ms, Some(MAX_WAIT_MS));

        let cases = [
            (r#"[]"#, None, "invalid_request"),
            (r#"{"v":3,"method":"tab.search","params":{}}"#, None, "invalid_request"),
            (
                r#"{"v":3,"id":"a b","method":"tab.search","params":{}}"#,
                None,
                "invalid_request",
            ),
            (
                r#"{"v":2,"id":"r2","method":"tab.search","params":{}}"#,
                Some("r2"),
                "invalid_request",
            ),
            (
                r#"{"v":"3","id":"r2","method":"tab.search","params":{}}"#,
                Some("r2"),
                "invalid_request",
            ),
            (
                r#"{"v":3,"id":"r3","method":"tab.close","params":{}}"#,
                Some("r3"),
                "unknown_method",
            ),
            (
                r#"{"v":3,"id":"r4","method":"tab.search","params":[]}"#,
                Some("r4"),
                "invalid_request",
            ),
            (
                r#"{"v":3,"id":"r5","method":"tab.search","params":{},"auth":"ABC"}"#,
                Some("r5"),
                "invalid_request",
            ),
            (
                r#"{"v":3,"id":"r6","method":"tab.search","params":{},"token":"x"}"#,
                Some("r6"),
                "invalid_request",
            ),
        ];
        for (text, id, code) in cases {
            let rejection = check(text).unwrap_err();
            assert_eq!((rejection.id.as_deref(), rejection.code), (id, code), "{text}");
        }
    }

    #[test]
    fn timeouts_add_the_wait() {
        assert_eq!(request_timeout(None), Duration::from_secs(30));
        assert_eq!(request_timeout(Some(60_000)), Duration::from_secs(90));
    }

    #[test]
    fn strict_json_rejects_duplicates_non_finite_numbers_and_trailing_data() {
        assert!(parse_strict(br#"{"a":1,"b":{"c":[1,2.5,null,true,"x"]}}"#).is_ok());
        for bad in [
            &br#"{"a":1,"a":2}"#[..],
            br#"{"a":{"b":1,"b":1}}"#,
            br#"{"a":NaN}"#,
            br#"{"a":Infinity}"#,
            br#"{"a":1} {"#,
            br#"{"a":1e999}"#,
        ] {
            assert!(parse_strict(bad).is_err(), "{}", String::from_utf8_lossy(bad));
        }
        assert!(parse_object(b"[1]").is_none());
    }

    #[test]
    fn frames_round_trip_and_oversized_frames_keep_the_stream_aligned() {
        let mut stream = Vec::new();
        stream.extend_from_slice(&((MAX_MESSAGE + 1) as u32).to_ne_bytes());
        stream.extend(std::iter::repeat_n(b'x', MAX_MESSAGE + 1));
        write_frame(&mut stream, br#"{"ok":true}"#).unwrap();
        let mut reader = stream.as_slice();
        assert_eq!(read_frame(&mut reader), Err(FrameError::Oversized(MAX_MESSAGE + 1)));
        assert_eq!(read_frame(&mut reader).unwrap(), br#"{"ok":true}"#);
        assert_eq!(read_frame(&mut reader), Err(FrameError::Eof));
        assert!(write_frame(&mut io::sink(), &vec![b'x'; MAX_MESSAGE + 1]).is_err());
    }

    #[test]
    fn truncated_frames_are_invalid() {
        assert_eq!(
            read_frame(&mut &[1u8, 0][..]),
            Err(FrameError::Invalid("Incomplete browser message header"))
        );
        let mut stream = 10u32.to_ne_bytes().to_vec();
        stream.extend_from_slice(b"abc");
        assert_eq!(
            read_frame(&mut stream.as_slice()),
            Err(FrameError::Invalid("Incomplete browser message"))
        );
    }

    #[test]
    fn lines_are_limited_to_one_megabyte() {
        assert_eq!(read_line(&mut &b"{}\n"[..]).unwrap(), b"{}\n");
        assert!(matches!(read_line(&mut &b""[..]), Err(LineError::Closed)));
        assert!(matches!(read_line(&mut &b"{}"[..]), Err(LineError::TooLong)));
        let long = vec![b' '; MAX_MESSAGE + 1];
        assert!(matches!(read_line(&mut long.as_slice()), Err(LineError::TooLong)));
    }
}
