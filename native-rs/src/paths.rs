use std::env;
use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use crate::protocol::{Result, random_hex};

pub fn home() -> PathBuf {
    env::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

pub fn root_dir() -> PathBuf {
    home().join(".context-tree")
}

pub fn clients_dir() -> PathBuf {
    root_dir().join("clients")
}

pub fn socket_path() -> PathBuf {
    match env::var_os("CONTEXT_TREE_SOCKET") {
        Some(path) if !path.is_empty() => PathBuf::from(path),
        _ => root_dir().join("api.sock"),
    }
}

pub fn socket_dir() -> PathBuf {
    let socket = socket_path();
    socket.parent().map_or_else(|| PathBuf::from("."), Path::to_path_buf)
}

pub fn lock_path() -> PathBuf {
    socket_path().with_extension("lock")
}

/// What the last host to start found: the extension's version, the browser, or why it stopped.
pub fn host_status_path() -> PathBuf {
    socket_path().with_extension("status")
}

pub fn uid() -> u32 {
    // SAFETY: getuid has no preconditions and cannot fail.
    unsafe { libc::getuid() }
}

pub fn private_directory(path: &Path) -> Result<()> {
    create_private_directory(path)?;
    check_private_directory(path)
}

pub fn create_private_directory(path: &Path) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(path)
}

pub fn check_private_directory(path: &Path) -> Result<()> {
    let info = fs::symlink_metadata(path)?;
    if !info.is_dir() || info.uid() != uid() || info.permissions().mode() & 0o077 != 0 {
        return Err(format!(
            "{} must be a private directory owned by this user (chmod 700 it).",
            path.display()
        )
        .into());
    }
    Ok(())
}

/// Writes an owner-only file through a temporary file and a rename, so readers never see half of it.
pub fn write_private(path: &Path, data: &[u8]) -> io::Result<()> {
    let dir = path.parent().unwrap_or(Path::new("."));
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let temporary = dir.join(format!(".{name}.{}", random_hex(6)));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&temporary)?;
        file.write_all(data)?;
        file.sync_all()?;
        fs::rename(&temporary, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}
