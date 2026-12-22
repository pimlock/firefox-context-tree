"""scripts/install.sh: download a release archive, check its SHA-256, install to ~/.local/bin, register it."""

import hashlib
import platform
import subprocess
import sys
import tarfile

from bridge_fixture import BIN, REPO, BridgeTestCase, bridge_env

SCRIPT = REPO / "scripts/install.sh"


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

    def install(self, releases: str) -> subprocess.CompletedProcess[str]:
        env = bridge_env(self.root, CONTEXT_TREE_RELEASES=releases)
        return subprocess.run(["sh", str(SCRIPT), "v9.9.9"], capture_output=True, text=True, env=env, timeout=60)

    def test_installs_the_checked_binary_and_registers_it(self):
        result = self.install(self.release())
        self.assertEqual(result.returncode, 0, result.stderr)
        installed = self.root / "home/.local/bin/context-tree"
        self.assertTrue(installed.is_file())
        self.assertIn(f"to {installed}", result.stdout)
        self.assertIn("Registered", result.stdout)
        self.assertIn(f"Firefox will start {installed}", result.stdout)

    def test_the_setup_command_settings_shows_works_without_the_folder_on_path(self):
        self.assertEqual(self.install(self.release()).returncode, 0)
        env = bridge_env(self.root, PATH="/usr/bin:/bin")
        command = "~/.local/bin/context-tree setup --no-pair"
        result = subprocess.run(["sh", "-c", command], capture_output=True, text=True, env=env, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Registered", result.stdout)

    def test_a_checksum_mismatch_installs_nothing(self):
        result = self.install(self.release(corrupt=True))
        self.assertEqual(result.returncode, 1)
        self.assertIn("checksum mismatch", result.stderr)
        self.assertFalse((self.root / "home/.local/bin/context-tree").exists())
