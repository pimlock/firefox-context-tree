"""Fails unless the add-on in Firefox's profile has exactly the files that were copied from the checkout."""

import json
import sys
import zipfile
from pathlib import Path

SOURCE = Path("/extension")
INSTALLED = Path("/home/agent/profile/extensions/context-tree@pimlock.github.io.xpi")


def problem(source: Path, installed: Path) -> str | None:
    if not installed.exists():
        return "NO EXTENSION: the extension is not installed in this session's Firefox. Stop it and start a new one."
    expected = {path.relative_to(source).as_posix(): path.read_bytes() for path in source.rglob("*") if path.is_file()}
    with zipfile.ZipFile(installed) as xpi:
        actual = {item.filename: xpi.read(item) for item in xpi.infolist() if not item.is_dir()}
    different = sorted(name for name in expected.keys() | actual.keys() if expected.get(name) != actual.get(name))
    if not different:
        return None
    version = json.loads(actual["manifest.json"])["version"]
    return (
        f"WRONG BUILD: Firefox has version {version} of the extension, not the files this session started with "
        f"({len(different)} differ, such as {', '.join(different[:3])}). "
        "Discard what this session showed, stop it, and start a new one."
    )


if __name__ == "__main__":
    sys.exit(problem(SOURCE, INSTALLED))
