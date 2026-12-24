"""scripts/install.sh: download a release archive, check its SHA-256, install to ~/.local/bin, register it."""

import hashlib
import platform
import re
import subprocess
import sys
import tarfile
from pathlib import Path

from bridge_fixture import BIN, CONNECT_PLACE, CONNECT_SWITCH, REPO, BridgeTestCase, bridge_env

SCRIPT = REPO / "scripts/install.sh"
SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"


class InstallScriptTests(BridgeTestCase):
    def release(self, corrupt: bool = False, binary: Path = BIN) -> str:
        os_name = "darwin" if sys.platform == "darwin" else "linux"
        arch = {"x86_64": "amd64", "amd64": "amd64", "arm64": "arm64", "aarch64": "arm64"}[platform.machine().lower()]
        folder = self.root / "releases/download/v9.9.9"
        folder.mkdir(parents=True)
        archive = folder / f"context-tree_9.9.9_{os_name}_{arch}.tar.gz"
        with tarfile.open(archive, "w:gz") as tar:
            tar.add(binary, arcname="context-tree")
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        if corrupt:
            digest = "0" * 64
        other = f"{'1' * 64}  context-tree_9.9.9_other_arch.tar.gz"
        (folder / "checksums.txt").write_text(f"{other}\n{digest}  {archive.name}\n")
        latest = self.root / "releases/latest"
        latest.mkdir()
        (latest / "download").symlink_to(folder)
        return f"file://{self.root / 'releases'}"

    def install(self, releases: str, *args: str, **extra: str) -> subprocess.CompletedProcess[str]:
        env = bridge_env(self.root, **{"CONTEXT_TREE_RELEASES": releases, "PATH": SYSTEM_PATH, **extra})
        run = ["sh", str(SCRIPT), *(args or ("v9.9.9",))]
        return subprocess.run(run, capture_output=True, text=True, env=env, timeout=60)

    def piped(self, script: bytes, releases: str, *args: str) -> subprocess.CompletedProcess[bytes]:
        """As `curl … | sh -s -- ARGS` runs it."""
        env = bridge_env(self.root, CONTEXT_TREE_RELEASES=releases, PATH=SYSTEM_PATH)
        run = ["sh", "-s", "--", *args] if args else ["sh"]
        return subprocess.run(run, input=script, capture_output=True, env=env, timeout=60)

    def registrations(self) -> list[str]:
        """The browsers with a registration."""
        paths = [str(path) for path in (self.root / "home").rglob("context_tree.json")]
        folders = {"ozilla": "firefox", "hrome/Native": "chrome", "hromium/": "chromium"}
        return sorted(name for path in paths for folder, name in folders.items() if folder in path)

    def test_installs_the_checked_binary_and_registers_it(self):
        result = self.install(self.release())
        self.assertEqual(result.returncode, 0, result.stderr)
        installed = self.root / "home/.local/bin/context-tree"
        self.assertTrue(installed.is_file())
        self.assertIn(f"to {installed}", result.stdout)
        self.assertIn("Registered", result.stdout)
        self.assertIn(f"Firefox will start {installed}", result.stdout)
        self.assertIn(f"Next, turn on {CONNECT_SWITCH} in Firefox, or reload", result.stdout)
        self.assertIn(CONNECT_PLACE, result.stdout)

    def test_the_setup_command_settings_shows_works_without_the_folder_on_path(self):
        self.assertEqual(self.install(self.release()).returncode, 0)
        env = bridge_env(self.root, PATH=SYSTEM_PATH)
        command = "~/.local/bin/context-tree setup --no-pair"
        result = subprocess.run(["sh", "-c", command], capture_output=True, text=True, env=env, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Registered", result.stdout)

    def test_the_printed_setup_command_works_in_the_shell_that_ran_the_script(self):
        releases = self.release()
        for skip in ("", "1"):
            for folder in ("home/.local/bin", "it's my dir"):
                bin_dir = self.root / folder
                for path in (SYSTEM_PATH, f"{bin_dir}:{SYSTEM_PATH}"):
                    with self.subTest(skip_register=skip, folder=folder, on_path=path != SYSTEM_PATH):
                        extra = {"PATH": path, "CONTEXT_TREE_BIN_DIR": str(bin_dir), "CONTEXT_TREE_SKIP_REGISTER": skip}
                        result = self.install(releases, **extra)
                        self.assertEqual(result.returncode, 0, result.stderr)
                        quoted = (
                            f"'{self.root}/it'\\''s my dir/context-tree'"
                            if " " in folder
                            else f"{bin_dir}/context-tree"
                        )
                        command = f"{quoted if path == SYSTEM_PATH else 'context-tree'} setup"
                        self.assertIn(f"un `{command}` to ", result.stdout)
                        shell = ["sh", "-c", f"{command} --no-pair"]
                        env = bridge_env(self.root, PATH=path)
                        then = subprocess.run(shell, capture_output=True, text=True, env=env, timeout=60)
                        self.assertEqual(then.returncode, 0, then.stderr)
                        self.assertIn(f"Firefox will start {bin_dir}/context-tree", then.stdout)

    def test_the_browser_option_registers_only_that_browser_and_names_it(self):
        releases = self.release()
        for args, browser, name in (
            (["--browser", "chrome"], "chrome", "Google Chrome"),
            (["v9.9.9", "--browser=chromium"], "chromium", "Chromium"),
            (["--browser", "firefox", "v9.9.9"], "firefox", "Firefox"),
        ):
            with self.subTest(args):
                skipped = self.install(releases, *args, CONTEXT_TREE_SKIP_REGISTER="1")
                self.assertEqual(self.registrations(), [], skipped.stderr)
                option = "" if browser == "firefox" else f" --browser {browser}"
                self.assertIn(f"context-tree setup{option}` to register it with {name} and pair it.", skipped.stdout)

                result = self.piped(SCRIPT.read_bytes(), releases, *args)
                stdout = result.stdout.decode()
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.registrations(), [browser])
                self.assertIn(f"{name} will start {self.root}/home/.local/bin/context-tree", stdout)
                self.assertIn(f"turn on {CONNECT_SWITCH} in {name}, ", stdout)
                self.assertIn(f"context-tree setup{option}` to pair", stdout)
                if browser != "firefox":
                    self.assertNotIn("Firefox", stdout)
                removed = self.cli("setup", *option.split(), "--remove")
                self.assertEqual(removed.returncode, 0, removed.stderr)

    def test_the_commands_of_the_chrome_build_pass_the_browser_to_the_script(self):
        source = (REPO / "chrome/host-commands.js").read_text()
        [arguments] = re.findall(r"install\.sh \| sh -s -- (.+)`;", source)
        self.assertEqual(arguments, "--browser ${HOST_BROWSER}")

    def test_wrong_options_stop_before_anything_is_downloaded(self):
        for args, said in (
            (["--browser"], "--browser needs a browser: firefox, chrome or chromium."),
            (["--browser", "netscape"], "unknown browser netscape."),
            (["--browser="], "unknown browser"),
            (["--brower", "chrome"], "unknown option --brower."),
        ):
            with self.subTest(args):
                result = self.install("file:///nowhere", *args)
                self.assertEqual(result.returncode, 1)
                self.assertIn(said, result.stderr)
                self.assertNotIn("download", result.stderr)

    def test_a_release_without_the_option_changes_nothing_and_says_which_version_has_it(self):
        old = self.root / "old-context-tree"
        old.write_text("#!/bin/sh\n[ $1 = setup ] && echo 'Usage: context-tree setup [--no-pair]'\n")
        result = self.install(self.release(binary=old), "--browser", "chrome", "v9.9.9")
        self.assertEqual(result.returncode, 1)
        self.assertIn("context-tree v9.9.9 cannot register with Google Chrome", result.stderr)
        self.assertIn("a version newer than 0.27.0", result.stderr)
        self.assertFalse((self.root / "home/.local/bin").exists())

    def test_a_script_cut_off_in_the_pipe_installs_nothing(self):
        releases = self.release()
        script = SCRIPT.read_bytes()
        self.assertTrue(script.endswith(b"\nmain\n"))
        lines = script.splitlines(keepends=True)
        for count in range(0, len(lines), 5):
            self.piped(b"".join(lines[:count]), releases, "--browser", "chrome")
        for end in range(2, 7):
            self.piped(script[:-end], releases, "--browser", "chrome")
        self.assertFalse((self.root / "home/.local/bin").exists())
        self.assertEqual(self.registrations(), [])

    def test_a_checksum_mismatch_installs_nothing(self):
        result = self.install(self.release(corrupt=True))
        self.assertEqual(result.returncode, 1)
        self.assertIn("checksum mismatch", result.stderr)
        self.assertFalse((self.root / "home/.local/bin/context-tree").exists())
