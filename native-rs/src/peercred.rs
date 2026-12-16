use std::mem;
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;

/// The effective uid of the process on the other end of a connected socket.
#[cfg(target_vendor = "apple")]
pub fn peer_uid(stream: &UnixStream) -> Option<u32> {
    // SAFETY: xucred is plain old data, and getsockopt writes at most `len` bytes into it.
    unsafe {
        let mut cred: libc::xucred = mem::zeroed();
        let mut len = mem::size_of::<libc::xucred>() as libc::socklen_t;
        let rc = libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERCRED,
            (&raw mut cred).cast(),
            &mut len,
        );
        (rc == 0 && cred.cr_version == libc::XUCRED_VERSION).then_some(cred.cr_uid)
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
pub fn peer_uid(stream: &UnixStream) -> Option<u32> {
    // SAFETY: ucred is plain old data, and getsockopt writes at most `len` bytes into it.
    unsafe {
        let mut cred: libc::ucred = mem::zeroed();
        let mut len = mem::size_of::<libc::ucred>() as libc::socklen_t;
        let rc = libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&raw mut cred).cast(),
            &mut len,
        );
        (rc == 0).then_some(cred.uid)
    }
}
