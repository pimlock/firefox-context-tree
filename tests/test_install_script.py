"""scripts/install.sh: download a release archive, check its SHA-256, install to ~/.local/bin, register it."""

import hashlib
import platform
import subprocess
import sys
import tarfile

from bridge_fixture import BIN, CONNECT_PLACE, CONNECT_SWITCH, REPO, BridgeTestCase, bridge_env

SCRIPT = REPO / "scripts/install.sh"
SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"


class InstallScriptTests(BridgeTestCase):
    def release(self, corrupt: bool = False) -> str:
        os_name = "darwin" if sys.platform == "darwin" else "linux"
        arch = {"x86_64": "amd64", "amd64": "amd64", "arm64": "arm64", "aarch64": "arm64"}[platform.machine().lower()]
        folder = self.root / "releases/download/v9.9.9"
        folder.mkdir(parents=True)
        archive = folder / f"context-tree_9.9.9_{os_name}_{arch}.tar.gz"
        with tarfile.open(archive, "w:gz") as tar:
            tar.add(BIN, arcname="context-tree")
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        if corrupt:
            digest = "0" * 64
        other = f"{'1' * 64}  context-tree_9.9.9_other_arch.tar.gz"
        (folder / "checksums.txt").write_text(f"{other}\n{digest}  {archive.name}\n")
        return f"file://{self.root / 'releases'}"

    def install(self, releases: str, **extra: str) -> subprocess.CompletedProcess[str]:
        env = bridge_env(self.root, **{"CONTEXT_TREE_RELEASES": releases, "PATH": SYSTEM_PATH, **extra})
        return subprocess.run(["sh", str(SCRIPT), "v9.9.9"], capture_output=True, text=True, env=env, timeout=60)

    def test_installs_the_checked_binary_and_registers_it(self):
        result = self.install(self.release())
        self.assertEqual(result.returncode, 0, result.stderr)
        installed = self.root / "home/.local/bin/context-tree"
        self.assertTrue(installed.is_file())
        self.assertIn(f"to {installed}", result.stdout)
        self.assertIn("Registered", result.stdout)
        self.assertIn(f"Firefox will start {installed}", result.stdout)
        self.assertIn(f"or turn on {CONNECT_SWITCH}.", result.stdout)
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

    def test_a_checksum_mismatch_installs_nothing(self):
        result = self.install(self.release(corrupt=True))
        self.assertEqual(result.returncode, 1)
        self.assertIn("checksum mismatch", result.stderr)
        self.assertFalse((self.root / "home/.local/bin/context-tree").exists())
