use std::env;
use std::fs::{self, DirBuilder};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};

use crate::protocol::Result;

pub fn home() -> PathBuf {
    env::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

pub fn root_dir() -> PathBuf {
    home().join(".context-tree")
}

pub fn socket_path() -> PathBuf {
    match env::var_os("CONTEXT_TREE_SOCKET") {
        Some(path) if !path.is_empty() => PathBuf::from(path),
        _ => root_dir().join("api.sock"),
    }
}

pub fn socket_dir() -> PathBuf {
    let socket = socket_path();
    socket
        .parent()
        .map_or_else(|| PathBuf::from("."), Path::to_path_buf)
}

pub fn sibling(name: &str) -> PathBuf {
    socket_dir().join(name)
}

pub fn lock_path() -> PathBuf {
    socket_path().with_extension("lock")
}

pub fn review_token_path() -> PathBuf {
    sibling("review.token")
}

pub fn uid() -> u32 {
    // SAFETY: getuid has no preconditions and cannot fail.
    unsafe { libc::getuid() }
}

pub fn private_directory(path: &Path) -> Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(path)?;
    let info = fs::symlink_metadata(path)?;
    if !info.is_dir() || info.uid() != uid() || info.permissions().mode() & 0o077 != 0 {
        return Err(format!(
            "{} must be a private directory owned by this user",
            path.display()
        )
        .into());
    }
    Ok(())
}
