"""Builds the engine into one folder with PyInstaller: dist/voxworks-engine/voxworks-engine(.exe).

The app's installer ships that folder as resources/engine. Usage (from the project root, with the engine's
requirements and PyInstaller installed): python engine/build.py
"""
import json
import re
import sys
from pathlib import Path

import PyInstaller.__main__

ENGINE = Path(__file__).resolve().parent
ROOT = ENGINE.parent


def version_file() -> Path:
    """The exe's details that Explorer and Task Manager show: VoxWorks' name, version and copyright, from the same
    package.json and electron-builder.yml as VoxWorks.exe's. Without them the engine showed no description."""
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    version = package["version"]
    numbers = tuple(int(n) for n in re.findall(r"\d+", version)[:3]) + (0,)
    builder = (ROOT / "electron-builder.yml").read_text(encoding="utf-8")
    strings = {
        "CompanyName": package["author"],
        "FileDescription": f"{package['productName']} engine",
        "FileVersion": version,
        "InternalName": "voxworks-engine",
        "LegalCopyright": re.search(r"^copyright:\s*(.+)$", builder, re.M).group(1).strip(),
        "OriginalFilename": "voxworks-engine.exe",
        "ProductName": package["productName"],
        "ProductVersion": version,
    }
    table = ", ".join(f"StringStruct({k!r}, {v!r})" for k, v in strings.items())
    path = ENGINE / "build" / "voxworks-engine-version.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        f"VSVersionInfo(ffi=FixedFileInfo(filevers={numbers}, prodvers={numbers}, mask=0x3f, flags=0x0, OS=0x40004, "
        f"fileType=0x1, subtype=0x0, date=(0, 0)), kids=[StringFileInfo([StringTable('040904B0', [{table}])]), "
        f"VarFileInfo([VarStruct('Translation', [1033, 1200])])])\n",
        encoding="utf-8",
    )
    return path


args = [
    str(ENGINE / "service.py"),
    "--name", "voxworks-engine",
    "--noconfirm", "--clean", "--onedir", "--console",
    "--distpath", str(ENGINE / "dist"),
    "--workpath", str(ENGINE / "build"),
    "--specpath", str(ENGINE / "build"),
    "--paths", str(ENGINE),
    # The speech model's native libraries and data, as AutoScript's build collects them.
    "--collect-all", "ctranslate2",
    "--collect-all", "av",
    "--collect-all", "onnxruntime",
    "--collect-data", "faster_whisper",
    "--collect-data", "tokenizers",
    # Modules plugins import from the app (AutoScript plugins expect these by name).
    "--hidden-import", "plugin_api",
    "--hidden-import", "transcript_security",
    "--hidden-import", "transcriber",
    "--hidden-import", "tkinter.messagebox",
    # Standard library pieces AutoScript's build includes for plugins (AutoScript's Discord plugin needs them).
    "--hidden-import", "http.cookies",
    "--hidden-import", "audioop",
    "--collect-submodules", "asyncio",
    "--hidden-import", "ssl",
    "--hidden-import", "urllib.request",
]
# Every standard-library module the plugins VoxWorks ships load, as engine/bundle_plugins.py (run it first) lists them:
# their lib/ folders bring only outside packages, so the engine has to include these.
PLUGIN_STDLIB = ENGINE / "dist" / "plugin-stdlib.txt"
if PLUGIN_STDLIB.is_file():
    for module in PLUGIN_STDLIB.read_text(encoding="utf-8").split():
        args += ["--hidden-import", module]
if sys.platform == "win32":
    args += [
        "--collect-all", "pyaudiowpatch",
        "--collect-all", "proctap",
        "--collect-all", "customtkinter",
        "--icon", str(ROOT / "build" / "icon.ico"),
        "--version-file", str(version_file()),
    ]

PyInstaller.__main__.run(args)
print(f"Built {ENGINE / 'dist' / 'voxworks-engine'}")

# The licences of Python and of every package inside the engine (engine/notices.py).
sys.path.insert(0, str(ENGINE))
import notices  # noqa: E402

notices.main()
