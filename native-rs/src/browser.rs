//! The browsers that can start the host. Firefox is the default; the others are for the experimental Chrome build.

use std::env;
use std::path::{Path, PathBuf};

use clap::ValueEnum;

use crate::paths::home;
use crate::protocol::{CHROME_EXTENSION_ORIGIN, EXTENSION_ID, HOST_NAME, Result};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, ValueEnum)]
pub enum Browser {
    #[default]
    Firefox,
    Chrome,
    Chromium,
}

/// The name of a browser that runs the Chrome build but is neither Google Chrome nor Chromium.
const OTHER_CHROMIUM: &str = "a Chromium-based browser";

/// How the host was started, which its arguments show.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Launch {
    Firefox,
    Chrome,
    /// `context-tree host`, from a wrapper script or a terminal.
    Command,
}

impl Browser {
    pub fn name(self) -> &'static str {
        match self {
            Browser::Firefox => "Firefox",
            Browser::Chrome => "Google Chrome",
            Browser::Chromium => "Chromium",
        }
    }

    /// What `setup` and `doctor` need after them for this browser.
    pub fn flag(self) -> &'static str {
        match self {
            Browser::Firefox => "",
            Browser::Chrome => " --browser chrome",
            Browser::Chromium => " --browser chromium",
        }
    }

    pub fn manifest_path(self) -> Result<PathBuf> {
        let folder = if cfg!(target_os = "macos") {
            home().join("Library/Application Support").join(match self {
                Browser::Firefox => "Mozilla/NativeMessagingHosts",
                Browser::Chrome => "Google/Chrome/NativeMessagingHosts",
                Browser::Chromium => "Chromium/NativeMessagingHosts",
            })
        } else if cfg!(target_os = "linux") {
            match self {
                Browser::Firefox => home().join(".mozilla/native-messaging-hosts"),
                Browser::Chrome => chrome_config_dir().join("google-chrome/NativeMessagingHosts"),
                Browser::Chromium => chrome_config_dir().join("chromium/NativeMessagingHosts"),
            }
        } else {
            return Err(format!("setup does not support {} yet", env::consts::OS).into());
        };
        Ok(folder.join(format!("{HOST_NAME}.json")))
    }

    /// The manifest's list of extensions that may start the host, and this browser's entry in it.
    pub fn allowed(self) -> (&'static str, &'static str) {
        match self {
            Browser::Firefox => ("allowed_extensions", EXTENSION_ID),
            Browser::Chrome | Browser::Chromium => ("allowed_origins", CHROME_EXTENSION_ORIGIN),
        }
    }

    /// Whether the running host, whose browser has this name if it is known, can be this browser's.
    pub fn may_be(self, running: Option<&str>) -> bool {
        running.is_none_or(|name| name == self.name() || (name == OTHER_CHROMIUM && self != Browser::Firefox))
    }

    /// The browser that has this application bundle or executable.
    pub fn from_app(app: &str) -> Option<Browser> {
        let app = app.to_lowercase();
        let has = |names: &[&str]| names.iter().any(|name| app.contains(name));
        if has(&["google chrome", "google/chrome", "google-chrome"]) {
            Some(Browser::Chrome)
        } else if has(&["chromium"]) {
            Some(Browser::Chromium)
        } else if has(&["firefox"]) {
            Some(Browser::Firefox)
        } else {
            None
        }
    }
}

impl Launch {
    /// The browser that started the host. Firefox's arguments also come from browsers built on it, which read the same
    /// manifest.
    pub fn browser(self, app: Option<&str>) -> Option<Browser> {
        let found = app.and_then(Browser::from_app);
        match self {
            Launch::Firefox => Some(Browser::Firefox),
            Launch::Chrome => found.filter(|browser| *browser != Browser::Firefox),
            Launch::Command => found,
        }
    }

    pub fn browser_name(self, app: Option<&str>) -> Option<&'static str> {
        match (self.browser(app), self) {
            (Some(browser), _) => Some(browser.name()),
            (None, Launch::Chrome) => Some(OTHER_CHROMIUM),
            (None, _) => None,
        }
    }
}

/// `name` at the start of a sentence.
pub fn capitalized(name: &str) -> String {
    let mut chars = name.chars();
    chars
        .next()
        .map_or_else(String::new, |first| first.to_uppercase().chain(chars).collect())
}

/// Where Chrome and Chromium keep their data on Linux:
/// https://chromium.googlesource.com/chromium/src/+/main/docs/user_data_dir.md#linux
fn chrome_config_dir() -> PathBuf {
    ["CHROME_CONFIG_HOME", "XDG_CONFIG_HOME"]
        .iter()
        .filter_map(env::var_os)
        .find(|value| Path::new(value).is_absolute())
        .map_or_else(|| home().join(".config"), PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_app_that_started_the_host_names_the_browser() {
        for (app, launch, name) in [
            ("/Applications/Google Chrome.app", Launch::Chrome, Some("Google Chrome")),
            ("/opt/google/chrome/chrome", Launch::Chrome, Some("Google Chrome")),
            ("/Applications/Chromium.app", Launch::Chrome, Some("Chromium")),
            ("/usr/lib/chromium/chromium", Launch::Chrome, Some("Chromium")),
            (
                "/snap/chromium/3000/usr/lib/chromium-browser/chrome",
                Launch::Chrome,
                Some("Chromium"),
            ),
            ("/Applications/Brave Browser.app", Launch::Chrome, Some(OTHER_CHROMIUM)),
            ("/Applications/Zen.app", Launch::Firefox, Some("Firefox")),
            ("/usr/lib/firefox/firefox", Launch::Command, Some("Firefox")),
            ("/usr/bin/bash", Launch::Command, None),
        ] {
            assert_eq!(launch.browser_name(Some(app)), name, "{app}");
        }
        assert_eq!(Launch::Chrome.browser_name(None), Some(OTHER_CHROMIUM));
    }

    #[test]
    fn a_host_belongs_to_another_browser_only_when_its_name_says_so() {
        assert!(Browser::Firefox.may_be(None));
        assert!(Browser::Firefox.may_be(Some("Firefox")));
        assert!(!Browser::Firefox.may_be(Some("Google Chrome")));
        assert!(!Browser::Firefox.may_be(Some(OTHER_CHROMIUM)));
        assert!(
            Browser::Chrome.may_be(Some(OTHER_CHROMIUM)),
            "perhaps Chrome behind a wrapper script"
        );
        assert!(!Browser::Chrome.may_be(Some("Chromium")));
    }
}
