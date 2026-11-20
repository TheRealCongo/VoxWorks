"""Writes THIRD-PARTY-NOTICES.txt into the built engine folder (dist/voxworks-engine): the licence of Python itself and of
every Python package PyInstaller put inside the engine, plus the native libraries those packages carry.

A package counts when one of its top-level modules is in the engine's _internal folder; its licence comes from the
build environment's own copy of the package (PyInstaller keeps only some of the dist-info folders). build.py runs this
after PyInstaller; it also runs alone:  python engine/notices.py
"""
import importlib.metadata as metadata
import re
import sys
from pathlib import Path

ENGINE = Path(__file__).resolve().parent
DIST = ENGINE / "dist" / "voxworks-engine"
LICENCE_FILE = re.compile(r"^(licen[cs]e|copying|notice)", re.I)


def licence_name(md) -> str:
    expr = md.get("License-Expression")
    if expr:
        return expr
    lic = (md.get("License") or "").strip()
    if lic and "\n" not in lic and len(lic) < 80:
        return lic
    classifiers = [c.split(" :: ")[-1] for c in md.get_all("Classifier") or [] if c.startswith("License ::")]
    return " / ".join(classifiers) or ("see the licence text below" if lic else "not stated")


def licence_texts(dist) -> str:
    texts = []
    for f in sorted(dist.files or [], key=str):
        parts = Path(str(f)).parts
        if not parts or "__pycache__" in parts or Path(str(f)).suffix in (".py", ".pyc"):
            continue
        in_info = parts[0].endswith(".dist-info")
        if (in_info and (LICENCE_FILE.match(parts[-1]) or "licenses" in parts)) or (len(parts) == 2 and LICENCE_FILE.match(parts[-1])):
            p = Path(dist.locate_file(f))
            if p.is_file():
                texts.append(p.read_text(encoding="utf-8", errors="replace").replace("\r\n", "\n").strip())
    if not texts:
        lic = (dist.metadata.get("License") or "").strip()
        if "\n" in lic or len(lic) >= 80:
            texts.append(lic)  # some packages put the whole licence in their metadata
    return "\n\n".join(dict.fromkeys(texts))


def top_levels(dist) -> set:
    names = set()
    tl = dist.read_text("top_level.txt")
    if tl:
        names.update(n.strip() for n in tl.split() if n.strip())
    for f in dist.files or []:
        first = Path(str(f)).parts[0] if Path(str(f)).parts else ""
        if first and not first.endswith((".dist-info", ".data")) and first not in ("..", "bin", "Scripts"):
            names.add(first.split(".")[0])
    return names


def shipped_modules(internal: Path) -> set:
    """Top-level names inside the engine: files and folders in _internal, plus the pure-Python modules PyInstaller packs
    into the exe's archive (listed in its build folder's PYZ-00.toc)."""
    names = {p.name.split(".")[0] for p in internal.iterdir()}
    toc = ENGINE / "build" / "voxworks-engine" / "PYZ-00.toc"
    if toc.is_file():
        names.update(re.findall(r"\(\s*'([A-Za-z0-9_]+)[.']", toc.read_text(encoding="utf-8", errors="replace")))
    return names


def native_section(internal: Path) -> list:
    out = []
    av_libs = internal / "av.libs"
    if av_libs.is_dir():
        dlls = sorted(re.sub(r"-[0-9a-f]{32}(?=\.dll$)", "", p.name) for p in av_libs.glob("*.dll"))
        out += [
            "Native libraries inside the av (PyAV) package, from its binary wheel:",
            "  " + ", ".join(dlls),
            "  FFmpeg's libraries (avcodec, avformat, avutil and the rest) are from FFmpeg (https://ffmpeg.org); the copy",
            "  here reports its licence as \"LGPL version 3 or later\". The same wheel also carries libx264 and libx265",
            "  (GPL-2.0-or-later, https://www.videolan.org/developers/x264.html and https://x265.org) and the codec",
            "  libraries named above, each under its own project's licence. They come from release 9.0.2-1 of",
            "  https://github.com/PyAV-Org/pyav-ffmpeg, which PyAV 19.0.2's wheel is built with.",
            "  Where the source is: VoxWorks-GPL-sources.zip, attached to every VoxWorks release on GitHub",
            "  (https://github.com/TheRealCongo/VoxWorks/releases), holds the complete corresponding source of these",
            "  libraries at no charge: the exact source archive of each one (checked by SHA-256, or by git commit) and",
            "  pyav-ffmpeg's build scripts and patches; its SOURCES.txt lists every one.",
            "  Written offer: if that file is ever missing, TheRealCongo will provide the same source on request through",
            "  https://github.com/TheRealCongo/VoxWorks/issues, for at least three years after the last release that",
            "  contained these libraries, at no charge beyond the cost of physically performing the transfer.",
            "",
        ]
    ct = internal / "ctranslate2"
    if ct.is_dir():
        dlls = sorted(p.name for p in ct.glob("*.dll"))
        out += [
            "Native libraries inside the ctranslate2 package, from its binary wheel: " + ", ".join(dlls) + ".",
            "  These include NVIDIA cuDNN (cudnn64_*.dll) and the Intel OpenMP runtime (libiomp5md.dll), shipped by",
            "  CTranslate2 (https://github.com/OpenNMT/CTranslate2) under their vendors' redistribution terms.",
            "",
        ]
    return out


def main() -> None:
    internal = DIST / "_internal"
    if not internal.is_dir():
        sys.exit(f"No built engine at {DIST}; run engine/build.py first")
    present = shipped_modules(internal)
    found = {}
    for dist in metadata.distributions():
        name = dist.metadata["Name"]
        if name and name.lower() not in found and top_levels(dist) & present:
            found[name.lower()] = dist
    entries = sorted(found.values(), key=lambda d: d.metadata["Name"].lower())

    python_licence = Path(sys.base_prefix) / "LICENSE.txt"
    lines = [
        "VoxWorks engine (voxworks-engine.exe): third-party notices",
        "",
        "The engine is VoxWorks' Python program, packed with PyInstaller (GPL-2.0-or-later with its bootloader",
        "exception, which allows this use). It includes Python itself and the packages below, each under its own licence.",
        "",
        f"- Python {sys.version.split()[0]} (PSF License; its LICENSE.txt below also covers the libraries Python's Windows build includes)",
        *[f"- {d.metadata['Name']} {d.version} ({licence_name(d.metadata)})" for d in entries],
        "",
        *native_section(internal),
        "=" * 78,
        f"Python {sys.version.split()[0]}",
        "",
        python_licence.read_text(encoding="utf-8", errors="replace").replace("\r\n", "\n").strip() if python_licence.is_file()
        else "Python Software Foundation License: https://docs.python.org/3/license.html",
        "",
    ]
    missing = []
    for d in entries:
        text = licence_texts(d)
        kept = ENGINE / "licenses" / f"{d.metadata['Name'].lower()}.txt"
        if not text and kept.is_file():  # packages that ship no licence file: the project's own, kept in engine/licenses
            text = kept.read_text(encoding="utf-8").replace("\r\n", "\n").strip()
        if not text:
            missing.append(f"{d.metadata['Name']} {d.version}")
        home = d.metadata.get("Home-page") or next((u.split(",", 1)[-1].strip() for u in d.metadata.get_all("Project-URL") or []), "")
        lines += ["=" * 78, f"{d.metadata['Name']} {d.version}", f"Licence: {licence_name(d.metadata)}"]
        if home:
            lines.append(f"Source: {home}")
        lines += ["", text or f"(The package carries no licence file. Its metadata states the licence: {licence_name(d.metadata)}.)", ""]
    out = DIST / "THIRD-PARTY-NOTICES.txt"
    out.write_text("\n".join(lines), encoding="utf-8")
    print(f"engine notices: Python and {len(entries)} packages -> {out}")
    if missing:
        print("  without a licence file (licence named in metadata only): " + ", ".join(missing))


if __name__ == "__main__":
    main()
