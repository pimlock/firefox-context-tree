//! How messages name this program in the commands they suggest.

use std::env;
use std::ffi::OsStr;
use std::fs;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use crate::paths::home;
use crate::setup::current_executable;

const NAME: &str = "context-tree";

/// For a message in the terminal that ran this process: `context-tree` if that starts this binary there, else its
/// full path.
pub fn program() -> String {
    executable().map_or_else(
        |_| NAME.into(),
        |path| on_path_or_full(&path, env::var_os("PATH").as_deref()),
    )
}

/// For a message in Settings. Firefox starts the host without the shell's PATH, so on Linux this is always the path,
/// written from ~ like the other commands there. On macOS those use the name, as Homebrew's folder is on PATH.
pub fn program_in_settings() -> String {
    match executable() {
        Ok(path) if cfg!(target_os = "linux") => from_home(&path, &home()),
        _ => NAME.into(),
    }
}

fn executable() -> io::Result<PathBuf> {
    current_executable().map(without_deleted_mark)
}

/// Linux adds " (deleted)" to the path of a binary that was replaced while it runs, as install.sh does. The path
/// without it starts the new binary.
fn without_deleted_mark(path: PathBuf) -> PathBuf {
    if !path.exists()
        && let Some(replaced) = path
            .to_str()
            .and_then(|text| text.strip_suffix(" (deleted)"))
            .map(PathBuf::from)
        && replaced.exists()
    {
        return replaced;
    }
    path
}

fn on_path_or_full(executable: &Path, path: Option<&OsStr>) -> String {
    // The binary was removed, so no path starts it.
    let Ok(this) = fs::canonicalize(executable) else {
        return NAME.into();
    };
    let first = path
        .into_iter()
        .flat_map(env::split_paths)
        .map(|folder| folder.join(NAME))
        .find(|file| fs::metadata(file).is_ok_and(|info| info.is_file() && info.permissions().mode() & 0o111 != 0));
    if first.is_some_and(|file| fs::canonicalize(file).is_ok_and(|file| file == this)) {
        NAME.into()
    } else {
        quoted(&executable.to_string_lossy())
    }
}

fn from_home(executable: &Path, home: &Path) -> String {
    match executable.strip_prefix(home) {
        // The shell expands ~ only outside quotes.
        Ok(rest) => format!("~/{}", quoted(&rest.to_string_lossy())),
        Err(_) => quoted(&executable.to_string_lossy()),
    }
}

/// `text` as one word for a shell.
fn quoted(text: &str) -> String {
    if text.chars().all(|c| c.is_alphanumeric() || "/._-+@%:,".contains(c)) {
        text.into()
    } else {
        format!("'{}'", text.replace('\'', r"'\''"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_is_one_word_for_the_shell() {
        assert_eq!(
            quoted("/home/józef/.local/bin/context-tree"),
            "/home/józef/.local/bin/context-tree"
        );
        assert_eq!(quoted("/my dir/context-tree"), "'/my dir/context-tree'");
        assert_eq!(quoted("/it's/$HOME"), r"'/it'\''s/$HOME'");
    }

    #[test]
    fn settings_shows_a_path_in_the_home_folder_from_its_tilde() {
        let home = Path::new("/home/me");
        let shown = |path| from_home(Path::new(path), home);
        assert_eq!(shown("/home/me/.local/bin/context-tree"), "~/.local/bin/context-tree");
        assert_eq!(shown("/home/me/my dir/context-tree"), "~/'my dir/context-tree'");
        assert_eq!(shown("/home/meg/bin/context-tree"), "/home/meg/bin/context-tree");
    }

    #[test]
    fn a_binary_replaced_while_it_runs_is_named_by_its_path() {
        let dir = env::temp_dir().join(format!("ct-replaced-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let binary = dir.join(NAME);
        let marked = dir.join("context-tree (deleted)");
        let twice = dir.join("context-tree (deleted) (deleted)");
        assert_eq!(without_deleted_mark(marked.clone()), marked, "removed, not replaced");
        assert_eq!(on_path_or_full(&marked, None), NAME);

        fs::write(&binary, "").unwrap();
        assert_eq!(without_deleted_mark(binary.clone()), binary);
        assert_eq!(without_deleted_mark(marked.clone()), binary);

        fs::write(&marked, "").unwrap();
        assert_eq!(without_deleted_mark(marked.clone()), marked, "its real name");
        assert_eq!(without_deleted_mark(twice), marked);
        fs::remove_dir_all(dir).unwrap();
    }
}
