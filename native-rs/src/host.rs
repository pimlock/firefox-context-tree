use std::collections::HashMap;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, BufReader, Read, Write};
use std::net::Shutdown;
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::fs::{FileExt, FileTypeExt, OpenOptionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use std::{process, thread};

use serde_json::{Value, json};
use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
use signal_hook::iterator::Signals;

use crate::browser::{Browser, Launch, capitalized};
use crate::paths::{
    check_private_directory, create_private_directory, host_status_path, lock_path, private_directory, socket_dir,
    socket_path, uid, write_private,
};
use crate::peercred::peer_uid;
use crate::program::program_in_settings;
use crate::protocol::{
    FrameError, LINE_TOO_LONG, LineError, MAX_MESSAGE, Object, PROTOCOL, Result, TIMEOUT, check_envelope, error_reply,
    parse_object, parse_strict, random_hex, read_frame, read_line, request_timeout, str_field, write_frame,
};
use crate::render::tool_name;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const LOCK_WAIT: Duration = Duration::from_secs(2);

const TOO_LARGE_FOR_FIREFOX: &str =
    "The request is too large to pass to Firefox, which accepts messages of at most 1 MB. Send less at once.";

/// Stops a connection's disconnect watcher when its relay returns, however it returns.
struct Finished(Arc<AtomicBool>);

impl Drop for Finished {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

/// What a connection waiting on a ticket hears.
enum Event {
    Progress(Value),
    Response(Value),
    Disconnected,
}

/// Relays socket requests to the browser over stdio. Each connection waits on its own ticket, so clients run
/// concurrently.
struct Host {
    browser: &'static str,
    waiting: Mutex<HashMap<String, Sender<Event>>>,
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

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

fn write_status(status: Value) {
    let mut data = status.to_string().into_bytes();
    data.push(b'\n');
    if let Err(error) = write_private(&host_status_path(), &data) {
        eprintln!(
            "context-tree host: could not write {}: {error}",
            host_status_path().display()
        );
    }
}

/// The last host status file, if any: `{"ok": bool, "message"?, "extensionVersion"?, "browser"?, "browserName"?, "at"}`.
/// "browser" is an application or executable; "browserName" is missing when that is not a browser the host knows.
pub fn read_status() -> Option<Object> {
    let data = fs::read(host_status_path()).ok()?;
    parse_object(&data)
}

/// Why the host cannot run. The extension translates the code with its details; an older extension, and any case without
/// a code, shows the sentence.
struct Problem {
    message: String,
    code: Option<&'static str>,
    details: Value,
}

impl Problem {
    fn new(message: String, code: &'static str, details: Value) -> Problem {
        Problem {
            message,
            code: Some(code),
            details,
        }
    }

    /// The system refused to open or create `path`.
    fn file(message: String, path: &Path, error: &io::Error) -> Problem {
        let details = json!({"path": path.to_string_lossy(), "errno": error.raw_os_error()});
        Problem {
            message,
            code: error.raw_os_error().map(|_| "fileError"),
            details,
        }
    }

    fn frame(&self) -> Value {
        let mut frame = json!({"type": "error", "error": self.message});
        if let Some(code) = self.code {
            frame["code"] = code.into();
            frame["details"] = self.details.clone();
        }
        frame
    }
}

/// Stops with a reason the extension, `doctor` and clients can show.
fn give_up(message: String) -> Result<i32> {
    let _ = private_directory(&socket_dir());
    // The file describes the host that runs. The lock is kept while writing, so none can start meanwhile; it is shared,
    // so that a command that only looks for a host does not count as one.
    let lock = open_lock();
    let another_runs = lock
        .as_ref()
        .is_ok_and(|lock| matches!(lock.try_lock_shared(), Err(TryLockError::WouldBlock)));
    if !another_runs {
        write_status(json!({"ok": false, "message": message, "at": now_ms()}));
    }
    Err(message.into())
}

/// Reads Firefox's frames on its own thread, so the handshake can time out.
fn spawn_reader() -> Receiver<std::result::Result<Object, String>> {
    let (sender, receiver) = channel();
    thread::spawn(move || {
        let mut input = io::stdin().lock();
        loop {
            let message = match read_frame(&mut input) {
                Ok(payload) => match parse_object(&payload) {
                    Some(object) => Ok(object),
                    None => {
                        eprintln!("context-tree host: ignored a Firefox message that is not a JSON object");
                        continue;
                    }
                },
                Err(FrameError::Eof) => return,
                Err(FrameError::Oversized(length)) => {
                    eprintln!("context-tree host: discarded a {length}-byte Firefox message larger than 1 MB");
                    continue;
                }
                Err(FrameError::Invalid(message)) => Err(message.to_owned()),
            };
            let stop = message.is_err();
            if sender.send(message).is_err() || stop {
                return;
            }
        }
    });
    receiver
}

fn handshake(
    input: &Receiver<std::result::Result<Object, String>>,
    launch: Launch,
    browser: &str,
) -> std::result::Result<String, String> {
    // The Chrome build has no store to update from.
    let update = if launch == Launch::Chrome {
        "Update the extension"
    } else {
        "Update the extension (about:addons → Check for updates)"
    };
    let too_old = || {
        format!(
            "Context Tree in {browser} is too old for this host: it did not answer the protocol 3 handshake. \
             {update}, then reconnect."
        )
    };
    // An extension from before protocol 3 says nothing, and neither does a browser that hangs.
    let silent = || {
        format!(
            "Context Tree in {browser} did not answer this host. {} If that does not help, it is too old for this \
             host. {update}, then reconnect.",
            reload_advice(browser)
        )
    };
    send(&json!({
        "type": "hello",
        "protocols": [PROTOCOL],
        "hostVersion": crate::VERSION,
        "program": program_in_settings(),
    }))
    .map_err(|error| error.to_string())?;
    let message = match input.recv_timeout(HANDSHAKE_TIMEOUT) {
        Ok(Ok(message)) => message,
        Ok(Err(_)) => return Err(too_old()),
        Err(_) => return Err(silent()),
    };
    match str_field(&message, "type") {
        Some("accept") if message.get("protocol").and_then(Value::as_u64) == Some(PROTOCOL) => {
            Ok(str_field(&message, "extensionVersion").unwrap_or("unknown").to_owned())
        }
        Some("incompatible") => {
            let protocols: Vec<u64> = message
                .get("protocols")
                .and_then(Value::as_array)
                .map(|list| list.iter().filter_map(Value::as_u64).collect())
                .unwrap_or_default();
            let listed = protocols.iter().map(u64::to_string).collect::<Vec<_>>().join(", ");
            Err(if protocols.iter().any(|&protocol| protocol > PROTOCOL) {
                format!(
                    "Context Tree in {browser} speaks protocol {listed}, newer than this host (protocol 3). \
                     Update the host (brew upgrade context-tree, or run install.sh again), then reconnect."
                )
            } else {
                format!(
                    "Context Tree in {browser} speaks protocol {listed}; this host needs protocol 3. \
                     {update}, then reconnect."
                )
            })
        }
        _ => Err(too_old()),
    }
}

fn open_lock() -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(lock_path())
}

/// Waits up to two seconds for the lock, so an extension reload can replace a host that is exiting.
fn take_lock(lock: &File, browser: Option<Browser>) -> std::result::Result<(), Problem> {
    let deadline = Instant::now() + LOCK_WAIT;
    loop {
        match lock.try_lock() {
            Ok(()) => return Ok(()),
            Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(100));
            }
            Err(TryLockError::WouldBlock) => {
                let pid = read_pid(lock);
                let owner = pid.as_ref().map_or_else(String::new, |pid| format!(" (PID {pid})"));
                // All browsers share the lock, which names only a PID.
                let message = format!(
                    "Another Context Tree host is already running{owner}, probably for another browser or profile. \
                     Close that browser or profile, or stop the process, then reconnect."
                );
                // doctor cannot check the registration of a browser it does not know.
                let message = browser.map_or(message.clone(), |browser| {
                    let doctor = format!("{} doctor{}", program_in_settings(), browser.flag());
                    format!("{message} `{doctor}` shows details.")
                });
                let pid = pid.and_then(|pid| pid.parse::<u32>().ok());
                return Err(Problem::new(message, "alreadyRunning", json!({"pid": pid})));
            }
            Err(TryLockError::Error(error)) => {
                let path = lock_path();
                return Err(Problem::file(
                    format!("Cannot lock {}: {error}", path.display()),
                    &path,
                    &error,
                ));
            }
        }
    }
}

fn prepare_directory(path: &Path) -> std::result::Result<(), Problem> {
    create_private_directory(path)
        .map_err(|error| Problem::file(format!("Cannot create {}: {error}", path.display()), path, &error))?;
    check_private_directory(path).map_err(|error| {
        Problem::new(
            error.to_string(),
            "folderNotPrivate",
            json!({"path": path.to_string_lossy()}),
        )
    })
}

fn listen(socket: &Path) -> std::result::Result<UnixListener, Problem> {
    if let Ok(info) = fs::symlink_metadata(socket) {
        if !info.file_type().is_socket() {
            return Err(Problem::new(
                format!(
                    "{} exists and is not a socket. Remove it, then reconnect.",
                    socket.display()
                ),
                "notASocket",
                json!({"path": socket.to_string_lossy()}),
            ));
        }
        let _ = fs::remove_file(socket);
    }
    // SAFETY: umask has no preconditions; no other thread creates files during bind.
    let previous = unsafe { libc::umask(0o077) };
    let listener = UnixListener::bind(socket);
    // SAFETY: as above.
    unsafe { libc::umask(previous) };
    listener.map_err(|error| {
        Problem::file(
            format!("Cannot listen on {}: {error}", socket.display()),
            socket,
            &error,
        )
    })
}

pub fn serve(launch: Launch) -> Result<i32> {
    let app = browser_app();
    let browser_name = launch.browser_name(app.as_deref());
    let browser = browser_name.unwrap_or("the browser");
    let input = spawn_reader();
    let extension_version = match handshake(&input, launch, browser) {
        Ok(version) => version,
        Err(message) => return give_up(message),
    };
    let fail = |problem: Problem| {
        // Tell the extension why before exiting; otherwise Firefox only reports a disconnect.
        let _ = send(&problem.frame());
        Err(problem.message.into())
    };
    if let Err(problem) = prepare_directory(&socket_dir()) {
        return fail(problem);
    }
    let lock = match open_lock() {
        Ok(lock) => lock,
        Err(error) => {
            let path = lock_path();
            return fail(Problem::file(
                format!("Cannot open {}: {error}", path.display()),
                &path,
                &error,
            ));
        }
    };
    if let Err(problem) = take_lock(&lock, launch.browser(app.as_deref())) {
        return fail(problem);
    }
    lock.set_len(0)?;
    lock.write_all_at(format!("{}\n", process::id()).as_bytes(), 0)?;
    let socket = socket_path();
    let listener = match listen(&socket) {
        Ok(listener) => listener,
        Err(problem) => return fail(problem),
    };
    let _socket_file = SocketFile(socket.clone());

    let mut signals = Signals::new([SIGTERM, SIGINT, SIGHUP])?;
    thread::spawn(move || {
        if signals.forever().next().is_some() {
            let _ = fs::remove_file(&socket);
            process::exit(0);
        }
    });

    write_status(json!({
        "ok": true,
        "pid": process::id(),
        "hostVersion": crate::VERSION,
        "extensionVersion": extension_version,
        "browser": app,
        "browserName": browser_name,
        "at": now_ms(),
    }));
    send(&json!({"type": "ready", "protocol": PROTOCOL}))?;
    let host = Arc::new(Host {
        browser,
        waiting: Mutex::default(),
    });
    let acceptor = Arc::clone(&host);
    thread::spawn(move || acceptor.accept(listener));
    host.receive(&input)?;
    Ok(0)
}

impl Host {
    fn waiting(&self) -> MutexGuard<'_, HashMap<String, Sender<Event>>> {
        self.waiting.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn receive(&self, input: &Receiver<std::result::Result<Object, String>>) -> Result<()> {
        for message in input {
            let mut message = message?;
            let Some(ticket) = str_field(&message, "ticket").map(str::to_owned) else {
                continue;
            };
            let event = match str_field(&message, "type") {
                Some("progress") => match message.remove("progress") {
                    Some(progress @ Value::Object(_)) => Event::Progress(progress),
                    _ => continue,
                },
                Some("response") => {
                    let response = message.remove("response").unwrap_or(Value::Null);
                    let Some(waiter) = self.waiting().remove(&ticket) else {
                        continue;
                    };
                    let _ = waiter.send(Event::Response(response));
                    continue;
                }
                _ => continue,
            };
            if let Some(waiter) = self.waiting().get(&ticket) {
                let _ = waiter.send(event);
            }
        }
        Ok(())
    }

    fn accept(self: Arc<Self>, listener: UnixListener) {
        for connection in listener.incoming() {
            let Ok(stream) = connection else { continue };
            let host = Arc::clone(&self);
            thread::spawn(move || host.handle(stream));
        }
    }

    fn handle(&self, stream: UnixStream) {
        if peer_uid(&stream) != Some(uid()) {
            return;
        }
        let _ = stream.set_write_timeout(Some(TIMEOUT));
        let mut reader = BufReader::new(Deadline {
            stream: &stream,
            deadline: Instant::now() + TIMEOUT,
        });
        let line = match read_line(&mut reader) {
            Ok(line) => line,
            Err(LineError::TooLong) => {
                write_line(&stream, &error_reply(None, "invalid_request", LINE_TOO_LONG, false));
                return;
            }
            Err(_) => return,
        };
        let request = match parse_strict(&line) {
            Ok(request) => request,
            Err(error) => {
                let message = format!("The request is not strict JSON: {error}.");
                write_line(&stream, &error_reply(None, "invalid_request", &message, false));
                return;
            }
        };
        match check_envelope(&request) {
            Ok(envelope) => self.relay(
                &stream,
                with_tool_name(request),
                &envelope.id,
                request_timeout(envelope.wait_ms),
            ),
            Err(rejection) => {
                write_line(&stream, &rejection.reply());
            }
        }
        let _ = stream.shutdown(Shutdown::Both);
    }

    fn relay(&self, stream: &UnixStream, request: Value, id: &str, timeout: Duration) {
        let ticket = random_hex(16);
        let forward = json!({"type": "request", "ticket": ticket, "request": request});
        if serde_json::to_vec(&forward).map_or(true, |payload| payload.len() > MAX_MESSAGE) {
            write_line(
                stream,
                &error_reply(Some(id), "invalid_request", TOO_LARGE_FOR_FIREFOX, false),
            );
            return;
        }
        let (sender, events) = channel();
        self.waiting().insert(ticket.clone(), sender.clone());
        let done = Arc::new(AtomicBool::new(false));
        let _finished = Finished(Arc::clone(&done));
        watch_disconnect(stream, sender, done);
        let deadline = Instant::now() + timeout;
        let forwarded = send(&forward);
        if let Err(error) = forwarded {
            self.waiting().remove(&ticket);
            let message = format!("Could not pass the request to {}: {error}", self.browser);
            write_line(stream, &error_reply(Some(id), "unavailable", &message, true));
            return;
        }
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            match events.recv_timeout(remaining) {
                Ok(Event::Progress(progress)) => {
                    if !write_line(stream, &json!({"id": id, "progress": progress})) {
                        self.cancel(&ticket);
                        return;
                    }
                }
                Ok(Event::Response(response)) => {
                    let response = if response.is_object() {
                        response
                    } else {
                        error_reply(
                            Some(id),
                            "internal",
                            &format!("{} sent a reply that is not an object.", capitalized(self.browser)),
                            false,
                        )
                    };
                    write_line(stream, &response);
                    return;
                }
                Ok(Event::Disconnected) | Err(RecvTimeoutError::Disconnected) => {
                    self.cancel(&ticket);
                    return;
                }
                Err(RecvTimeoutError::Timeout) => {
                    self.cancel(&ticket);
                    let seconds = timeout.as_secs();
                    let message = format!("{} did not answer within {seconds} seconds.", capitalized(self.browser));
                    write_line(stream, &error_reply(Some(id), "unavailable", &message, true));
                    return;
                }
            }
        }
    }

    /// The client went away or the host gave up before the reply: drop the ticket and tell the extension, so work
    /// still queued there never starts.
    fn cancel(&self, ticket: &str) {
        if self.waiting().remove(ticket).is_some() {
            let _ = send(&json!({"type": "cancel", "ticket": ticket}));
        }
    }
}

/// Reports when the client goes away, so the host can send `cancel` while Firefox is still working.
/// A client that only closes its sending side (`shutdown(SHUT_WR)`) is still there and still gets its reply.
fn watch_disconnect(stream: &UnixStream, sender: Sender<Event>, done: Arc<AtomicBool>) {
    let Ok(mut watched) = stream.try_clone() else {
        return;
    };
    let _ = watched.set_read_timeout(None);
    thread::spawn(move || {
        let fd = watched.as_raw_fd();
        let mut buf = [0u8; 4096];
        let mut sending_side_open = true;
        while !done.load(Ordering::Acquire) {
            if sending_side_open {
                if !wait_readable(fd, WATCH_INTERVAL) {
                    continue;
                }
                match watched.read(&mut buf) {
                    Ok(0) => sending_side_open = false,
                    Ok(_) => {}
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                    Err(_) => break,
                }
            } else if peer_closed(fd) {
                break;
            } else {
                thread::sleep(WATCH_INTERVAL);
            }
        }
        if !done.load(Ordering::Acquire) {
            let _ = sender.send(Event::Disconnected);
        }
    });
}

const WATCH_INTERVAL: Duration = Duration::from_millis(200);

fn wait_readable(fd: RawFd, timeout: Duration) -> bool {
    let mut poll = libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: poll reads and writes exactly one pollfd, which lives on this stack frame.
    let ready = unsafe { libc::poll(&mut poll, 1, timeout.as_millis() as libc::c_int) };
    ready > 0
}

/// Whether the client closed its whole socket, not just its sending side.
#[cfg(target_vendor = "apple")]
fn peer_closed(fd: RawFd) -> bool {
    // macOS reports POLLHUP after a half-close too, but a fully closed peer leaves the socket disconnected.
    let mut address: libc::sockaddr_storage = unsafe { std::mem::zeroed() };
    let mut length = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
    // SAFETY: getpeername writes at most `length` bytes into `address`.
    unsafe { libc::getpeername(fd, (&raw mut address).cast(), &mut length) != 0 }
}

/// Whether the client closed its whole socket, not just its sending side.
#[cfg(not(target_vendor = "apple"))]
fn peer_closed(fd: RawFd) -> bool {
    // Linux sets POLLHUP on a Unix socket only once both directions are shut.
    let mut poll = libc::pollfd {
        fd,
        events: 0,
        revents: 0,
    };
    // SAFETY: poll reads and writes exactly one pollfd, which lives on this stack frame.
    let ready = unsafe { libc::poll(&mut poll, 1, 0) };
    ready > 0 && poll.revents & (libc::POLLHUP | libc::POLLERR) != 0
}

fn write_line(mut stream: &UnixStream, value: &Value) -> bool {
    let mut encoded = serde_json::to_vec(value).unwrap_or_default();
    encoded.push(b'\n');
    stream.write_all(&encoded).is_ok()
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

/// The name of the browser whose host is running, if there is one and its browser is known.
pub fn running_browser() -> Option<String> {
    let pid = running_host()?;
    // Another host that failed its handshake may have written the file since.
    let status = read_status().filter(|status| status.get("pid").and_then(Value::as_u64) == pid.parse().ok())?;
    str_field(&status, "browserName").map(str::to_owned).or_else(|| {
        // Hosts up to 0.27 wrote no name.
        let app = str_field(&status, "browser")?;
        Browser::from_app(app).map(|browser| browser.name().to_owned())
    })
}

/// What a message calls the browser the user has to act in: the one that runs the host, or Firefox to start one.
pub fn browser_in_messages() -> String {
    match running_browser() {
        Some(name) => name,
        None if running_host().is_some() => "your browser".into(),
        None => Browser::Firefox.name().into(),
    }
}

/// Extensions up to 0.30.0 show a tool's name as they get it. One with nothing to show becomes empty, which each refuses.
fn with_tool_name(mut request: Value) -> Value {
    if request["method"] == "client.pair"
        && let Some(name) = request["params"]["name"].as_str().map(tool_name)
    {
        request["params"]["name"] = name.into();
    }
    request
}

/// What to do when the extension in `browser` does not answer. An update cannot help with that.
pub fn reload_advice(browser: &str) -> String {
    format!("Reload the extension in {browser}, or restart that browser.")
}

/// The application bundle (macOS) or executable (Linux) of the browser that started this host.
fn browser_app() -> Option<String> {
    // SAFETY: getppid has no preconditions and cannot fail.
    let parent = unsafe { libc::getppid() };
    let path = executable_of(parent)?;
    let text = path.to_string_lossy();
    Some(match text.find(".app/") {
        Some(end) => text[..end + 4].to_owned(),
        None => text.into_owned(),
    })
}

#[cfg(target_vendor = "apple")]
fn executable_of(pid: libc::pid_t) -> Option<PathBuf> {
    let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: proc_pidpath writes at most buf.len() bytes into buf.
    let n = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    (n > 0).then(|| PathBuf::from(String::from_utf8_lossy(&buf[..n as usize]).into_owned()))
}

#[cfg(not(target_vendor = "apple"))]
fn executable_of(pid: libc::pid_t) -> Option<PathBuf> {
    fs::read_link(format!("/proc/{pid}/exe")).ok()
}
