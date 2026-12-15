use std::collections::HashMap;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, BufReader, Read, Write};
use std::os::unix::fs::{FileExt, FileTypeExt, OpenOptionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::sync::mpsc::{SyncSender, sync_channel};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;
use std::{process, thread};

use serde_json::{Value, json};
use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
use signal_hook::iterator::Signals;

use crate::paths::{lock_path, private_directory, socket_dir, socket_path, uid};
use crate::peercred::peer_uid;
use crate::protocol::{
    FrameError, Object, READ_ONLY_ERROR, REVIEW_PROTOCOL, Result, TIMEOUT, decode_object,
    is_version, random_hex, read_frame, read_line, str_field, validate_request, write_frame,
};

/// Relays socket requests to Firefox over stdio. Each connection waits on its own ticket, so clients run concurrently.
#[derive(Default)]
struct Host {
    waiting: Mutex<HashMap<String, SyncSender<Object>>>,
}

fn send(value: &Value) -> io::Result<()> {
    let payload = serde_json::to_vec(value)?;
    let mut out = io::stdout().lock();
    write_frame(&mut out, &payload)?;
    out.flush()
}

/// Removes the socket when the host returns, however it returns.
struct SocketFile(PathBuf);

impl Drop for SocketFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub fn serve() -> Result<i32> {
    let socket = socket_path();
    private_directory(&socket_dir())?;
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(lock_path())?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => {
            let owner = read_pid(&lock).map_or_else(String::new, |pid| format!(" (PID {pid})"));
            let message = format!(
                "Another Context Tree host is already running{owner}. \
                 Stop it, or run `context-tree doctor` for details, then connect again."
            );
            // Tell the extension why before exiting; otherwise Firefox only reports a disconnect.
            let _ = send(&json!({"type": "error", "error": message}));
            return Err(message.into());
        }
        Err(TryLockError::Error(error)) => return Err(error.into()),
    }
    lock.set_len(0)?;
    lock.write_all_at(format!("{}\n", process::id()).as_bytes(), 0)?;

    send(&json!({"type": "hello", "protocol": REVIEW_PROTOCOL}))?;
    let mut input = io::stdin().lock();
    let ready = read_frame(&mut input)
        .ok()
        .and_then(|payload| decode_object(&payload))
        .is_some_and(|message| is_review_ready(&message));
    if !ready {
        return Err("Update Context Tree in Firefox before connecting the review socket.".into());
    }

    if let Ok(info) = fs::symlink_metadata(&socket) {
        if !info.file_type().is_socket() {
            return Err("Socket path already exists and is not a socket".into());
        }
        let _ = fs::remove_file(&socket);
    }
    // SAFETY: umask has no preconditions; no other thread creates files during bind.
    let previous = unsafe { libc::umask(0o077) };
    let listener = UnixListener::bind(&socket);
    // SAFETY: as above.
    unsafe { libc::umask(previous) };
    let listener = listener?;
    let _socket_file = SocketFile(socket.clone());

    let mut signals = Signals::new([SIGTERM, SIGINT, SIGHUP])?;
    thread::spawn(move || {
        if signals.forever().next().is_some() {
            let _ = fs::remove_file(&socket);
            process::exit(0);
        }
    });

    send(&json!({"type": "ready", "protocol": REVIEW_PROTOCOL}))?;
    let host = Arc::new(Host::default());
    let acceptor = Arc::clone(&host);
    thread::spawn(move || acceptor.accept(listener));
    host.receive(&mut input)?;
    Ok(0)
}

fn is_review_ready(message: &Object) -> bool {
    message.len() == 2
        && str_field(message, "type") == Some("review-ready")
        && is_version(message.get("protocol"))
}

impl Host {
    fn waiting(&self) -> std::sync::MutexGuard<'_, HashMap<String, SyncSender<Object>>> {
        self.waiting.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn receive(&self, input: &mut impl Read) -> Result<()> {
        loop {
            let payload = match read_frame(input) {
                Ok(payload) => payload,
                Err(FrameError::Eof) => return Ok(()),
                Err(FrameError::Oversized(length)) => {
                    // The frame was drained, so the stream is still aligned; the waiting client times out.
                    eprintln!(
                        "context-tree host: Discarded a {length}-byte Firefox message larger than 1 MB"
                    );
                    continue;
                }
                Err(FrameError::Invalid(message)) => return Err(message.into()),
            };
            let message: Value = serde_json::from_slice(&payload)
                .map_err(|error| format!("invalid Firefox message: {error}"))?;
            let Value::Object(mut message) = message else {
                continue;
            };
            let Some(ticket) = str_field(&message, "id") else {
                continue;
            };
            let waiter = self.waiting().remove(ticket);
            if let Some(waiter) = waiter {
                message.shift_remove("id");
                let _ = waiter.try_send(message);
            }
        }
    }

    fn accept(self: Arc<Self>, listener: UnixListener) {
        for connection in listener.incoming() {
            let Ok(stream) = connection else { return };
            let host = Arc::clone(&self);
            thread::spawn(move || host.handle(stream));
        }
    }

    fn handle(&self, stream: UnixStream) {
        if peer_uid(&stream) != Some(uid()) {
            return;
        }
        let deadline = Instant::now() + TIMEOUT;
        let reply = self.relay(&mut BufReader::new(Deadline {
            stream: &stream,
            deadline,
        }));
        let mut encoded = serde_json::to_vec(&reply).unwrap_or_else(|_| {
            br#"{"ok":false,"error":"Unexpected reply from Firefox."}"#.to_vec()
        });
        encoded.push(b'\n');
        let _ = stream.set_write_timeout(Some(TIMEOUT));
        let _ = (&stream).write_all(&encoded);
    }

    fn relay(&self, reader: &mut impl io::BufRead) -> Value {
        let failure = |message: &str| json!({"ok": false, "error": message});
        let line = match read_line(reader) {
            Ok(line) => line,
            Err(error) => return failure(&error.message()),
        };
        let Some(request) = decode_object(&line) else {
            return failure(READ_ONLY_ERROR);
        };
        if let Err(message) = validate_request(&request) {
            return failure(message);
        }
        let ticket = random_hex(16);
        let (sender, receiver) = sync_channel(1);
        self.waiting().insert(ticket.clone(), sender);
        let reply = match send(&json!({"id": ticket, "request": request})) {
            Err(error) => failure(&error.to_string()),
            Ok(()) => match receiver.recv_timeout(TIMEOUT) {
                Ok(reply) => Value::Object(reply),
                Err(_) => failure("Firefox did not respond within 30 seconds"),
            },
        };
        self.waiting().remove(&ticket);
        reply
    }
}

/// Bounds the whole request read by one deadline, so a client trickling bytes cannot hold a thread forever.
struct Deadline<'a> {
    stream: &'a UnixStream,
    deadline: Instant,
}

impl Read for Deadline<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let remaining = self.deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        self.stream.set_read_timeout(Some(remaining))?;
        (&mut &*self.stream).read(buf)
    }
}

fn read_pid(file: &File) -> Option<String> {
    let mut buf = [0u8; 32];
    let n = file.read_at(&mut buf, 0).ok()?;
    let pid = std::str::from_utf8(&buf[..n]).ok()?.trim();
    pid.parse::<u32>().ok().map(|_| pid.to_owned())
}

/// The PID (or "unknown") of the host holding the socket lock, or None when none is running.
pub fn running_host() -> Option<String> {
    let lock = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(lock_path())
        .ok()?;
    match lock.try_lock_shared() {
        Ok(()) => {
            let _ = lock.unlock();
            None
        }
        Err(_) => Some(read_pid(&lock).unwrap_or_else(|| "unknown".to_owned())),
    }
}
