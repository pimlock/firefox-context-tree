import tempfile
import unittest
import zipfile
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import ModuleType


def load_check() -> ModuleType:
    spec = spec_from_file_location("check_build", Path(__file__).parent / "desktop/image/check_build.py")
    assert spec is not None and spec.loader is not None
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


check_build = load_check()

CHECKOUT = {"manifest.json": '{"version": "0.0.0"}', "_locales/en/messages.json": "{}", "sidebar.js": "new code"}


class DesktopBuildTest(unittest.TestCase):
    def problem(self, installed_files: dict[str, str]) -> str | None:
        with tempfile.TemporaryDirectory() as root:
            source = Path(root, "extension")
            for name, text in CHECKOUT.items():
                path = source / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text)
            installed = Path(root, "installed.xpi")
            with zipfile.ZipFile(installed, "w") as xpi:
                xpi.writestr("_locales/", "")
                for name, text in installed_files.items():
                    xpi.writestr(name, text)
            result: str | None = check_build.problem(source, installed)
            return result

    def test_the_checkout_build_is_accepted(self) -> None:
        self.assertIsNone(self.problem(CHECKOUT))

    def test_a_published_release_is_reported_with_its_version(self) -> None:
        release = {**CHECKOUT, "manifest.json": '{"version": "1.2.3"}', "META-INF/mozilla.rsa": "signature"}
        self.assertRegex(self.problem(release) or "", r"WRONG BUILD: Firefox has version 1\.2\.3 .*2 differ")

    def test_other_code_with_the_same_version_is_reported(self) -> None:
        self.assertIn("sidebar.js", self.problem({**CHECKOUT, "sidebar.js": "old code"}) or "")

    def test_a_missing_file_is_reported(self) -> None:
        without_sidebar = {name: text for name, text in CHECKOUT.items() if name != "sidebar.js"}
        self.assertIn("sidebar.js", self.problem(without_sidebar) or "")

    def test_a_removed_extension_is_reported_with_what_to_do(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            result = check_build.problem(Path(root), Path(root, "removed.xpi"))
        self.assertRegex(result, r"NO EXTENSION: .*start a new one")


if __name__ == "__main__":
    unittest.main()
