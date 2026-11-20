"""Puts the plugins VoxWorks ships into dist/plugins/, for the installer.

VoxWorks ships no plugins (PLUGINS is empty): users add their own in plugins\\ beside the exe. To ship one, add its
entry below, run this before build.py, and add dist/plugins to electron-builder.yml (extraFiles, to: plugins).

Run it with the engine's own Python, the one build.py builds the engine with: each plugin's lib/ holds compiled modules
that load only in the Python version they were installed for.

    engine/.venv/Scripts/python engine/bundle_plugins.py

Each plugin comes from its GitHub repository at a fixed commit; to ship a newer version, change the commit.
build.py then includes in the engine every standard-library module the plugins load.
"""
from __future__ import annotations

import io
import json
import platform
import re
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

ENGINE = Path(__file__).resolve().parent
sys.path.insert(0, str(ENGINE))
from plugin_manager import SHIPPED_MARKER  # noqa: E402

OUT = ENGINE / "dist" / "plugins"
# The standard-library modules the plugins load, for build.py: their lib/ folders hold only outside packages.
STDLIB_LIST = ENGINE / "dist" / "plugin-stdlib.txt"

# Each entry: {"folder": <folder name in plugins\>, "repo": <owner/name on GitHub>, "commit": <full commit id>,
# "check": <Python statement importing what the plugin loads, run once its lib/ is installed>}.
PLUGINS: list[dict] = []
# Files in a plugin's repository that are for developing it, not for running it.
SKIP = {".gitignore", ".gitattributes", "package_release.ps1"}


def download(repo: str, commit: str) -> zipfile.ZipFile:
    url = f"https://codeload.github.com/{repo}/zip/{commit}"
    request = urllib.request.Request(url, headers={"User-Agent": "voxworks-build"})
    with urllib.request.urlopen(request, timeout=120) as response:
        return zipfile.ZipFile(io.BytesIO(response.read()))


def unpack(archive: zipfile.ZipFile, dest: Path) -> None:
    for info in archive.infolist():
        # GitHub's archive has one top folder, <repo>-<commit>/.
        parts = info.filename.split("/", 1)
        if len(parts) < 2 or not parts[1] or info.is_dir() or parts[1].split("/")[0] in SKIP:
            continue
        target = dest / parts[1]
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(archive.read(info))


def check_compiled(lib: Path) -> None:
    """Every compiled module must be for this Python, or the engine can't load it."""
    tag = f"cp{sys.version_info.major}{sys.version_info.minor}"
    wrong = sorted({p.name for p in lib.rglob("*") if (m := re.search(r"\.(cp\d+)-", p.name)) and m.group(1) != tag})
    if wrong:
        raise SystemExit(f"{lib}: compiled for another Python than {tag}: {', '.join(wrong[:5])}")


def bundle(plugin: dict) -> set[str]:
    """Puts one plugin into OUT and answers the standard-library modules it loads."""
    dest = OUT / plugin["folder"]
    unpack(download(plugin["repo"], plugin["commit"]), dest)
    manifest = json.loads((dest / "plugin.json").read_text(encoding="utf-8"))
    subprocess.check_call([sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "--quiet",
                           "--target", str(dest / "lib"), "-r", str(dest / "requirements.txt")])
    check_compiled(dest / "lib")
    paths = [str(dest / "lib"), str(dest), str(ENGINE)]
    # Import what a session needs, then list the standard-library modules loaded from files (built-in ones need nothing).
    code = (f"import sys, json; sys.path[:0] = {paths!r}; {plugin['check']}; "
            "print(json.dumps(sorted(n for n, m in list(sys.modules.items()) "
            "if n.split('.')[0] in sys.stdlib_module_names and getattr(m, '__file__', None))))")
    stdlib = set(json.loads(subprocess.check_output([sys.executable, "-B", "-c", code], text=True).strip().splitlines()[-1]))
    (dest / SHIPPED_MARKER).write_text(json.dumps({
        "source": f"https://github.com/{plugin['repo']}", "commit": plugin["commit"], "python": platform.python_version(),
    }, indent=2) + "\n", encoding="utf-8")
    size = sum(p.stat().st_size for p in dest.rglob("*") if p.is_file()) / 1048576
    print(f"{plugin['folder']}: {manifest['name']} {manifest['version']} from {plugin['repo']}@{plugin['commit'][:7]}, "
          f"lib for Python {platform.python_version()}, {size:.0f} MB, {len(stdlib)} standard-library modules")
    return stdlib


def main() -> None:
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)
    stdlib: set[str] = set()
    for plugin in PLUGINS:
        stdlib |= bundle(plugin)
    STDLIB_LIST.write_text("".join(f"{name}\n" for name in sorted(stdlib)), encoding="utf-8")


if __name__ == "__main__":
    main()
