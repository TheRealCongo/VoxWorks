"""Collects the exact source code of the GPL/LGPL programs and libraries an app ships (gpl-sources.json beside this
script) into one zip that is attached to each GitHub release, so the source is always available next to the program.

Usage: python gpl_sources.py <out.zip> [--cache DIR]   (run from anywhere; it reads the manifest beside itself)

Each entry in gpl-sources.json is either
  {"name", "version", "licence", "url", "sha256"}       a source archive, checked against its SHA-256, or
  {"name", "version", "licence", "git", "commit"}       a git commit, archived with git archive (needs git).
Optional "file" names the archive inside the zip; optional "paths" (git only) keeps just those folders of the commit,
for a repository the build takes only headers from. A download whose SHA-256 differs stops the run: the zip then
holds exactly what the manifest names, or nothing.
"""
import hashlib, json, subprocess, sys, tarfile, tempfile, zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
UA = {"User-Agent": "gpl-sources/1.0 (release build)"}


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(url, dest):
    # curl (in Windows 10 and later) rather than urllib: Windows' certificate store also accepts servers that leave
    # out an intermediate certificate (ftp.osuosl.org does), and every file is checked against its SHA-256 anyway.
    tmp = dest.with_suffix(dest.suffix + ".part")
    r = subprocess.run(["curl", "-fsSL", "--retry", "3", "--connect-timeout", "30", "-A", UA["User-Agent"], "-o", str(tmp), url],
                       capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(f"download failed: {url}: {r.stderr.strip()}")
    tmp.replace(dest)


def git_archive(repo, commit, prefix, dest, paths=()):
    """The tree of one commit as a .tar.gz, with its git submodules at the commits it pins (builds that check out
    submodules, as obs-deps does, compile them too). With paths, only those folders (no submodules)."""
    with tempfile.TemporaryDirectory() as d:
        git = lambda *a: subprocess.run(["git", "-C", d, "-c", "core.autocrlf=false", *a], check=True, capture_output=True, text=True)
        git("init", "-q")
        git("remote", "add", "origin", repo)
        try:
            git("fetch", "-q", "--depth", "1", "origin", commit)
        except subprocess.CalledProcessError:  # servers that refuse fetching a bare commit: fetch everything
            git("fetch", "-q", "origin", "+refs/heads/*:refs/remotes/origin/*", "+refs/tags/*:refs/tags/*")
        if paths or "160000" not in git("ls-tree", "-r", commit).stdout:  # no submodules: git archive is exact
            git("archive", "--format=tar.gz", f"--prefix={prefix}/", "-o", str(dest), commit, "--", *paths)
            return
        git("checkout", "-q", commit)
        git("submodule", "update", "-q", "--init", "--recursive")
        with tarfile.open(dest, "w:gz") as t:
            for p in sorted(Path(d).rglob("*")):
                rel = p.relative_to(d)
                if ".git" in rel.parts or p.is_dir():
                    continue
                t.add(p, f"{prefix}/{rel.as_posix()}", recursive=False)


def main():
    args = sys.argv[1:]
    if not args:
        raise SystemExit(__doc__)
    out = Path(args[0]).resolve()
    cache = Path(args[args.index("--cache") + 1]).resolve() if "--cache" in args else Path(tempfile.mkdtemp())
    cache.mkdir(parents=True, exist_ok=True)
    m = json.loads((HERE / "gpl-sources.json").read_text(encoding="utf-8"))
    rows = []
    for e in m["sources"]:
        if "url" in e:
            name = e.get("file") or e["url"].rstrip("/").rsplit("/", 1)[-1]
            path = cache / name
            if not path.exists() or sha256(path) != e["sha256"]:
                print(f"fetch {e['name']} {e['version']}: {e['url']}", flush=True)
                download(e["url"], path)
            got = sha256(path)
            if got != e["sha256"]:
                raise SystemExit(f"{e['name']}: SHA-256 {got} is not the expected {e['sha256']} ({e['url']})")
            rows.append((e, name, f"{e['url']}\n    SHA-256 {got}"))
        else:
            name = e.get("file") or f"{e['name']}-{e['commit'][:12]}.tar.gz"
            path = cache / name
            if not path.exists():
                print(f"git {e['name']} {e['version']}: {e['git']} @ {e['commit']}", flush=True)
                git_archive(e["git"], e["commit"], f"{e['name']}-{e['commit'][:12]}", path, e.get("paths", ()))
            part = f"the folders {', '.join(e['paths'])} of that commit" if e.get("paths") else "that commit"
            rows.append((e, name, f"{e['git']} at commit {e['commit']}\n    (git archive of {part}; SHA-256 {sha256(path)})"))
    index = [m["title"], "=" * len(m["title"]), "", m["intro"].strip(), "", "Contents (folder sources/):", ""]
    for e, name, origin in rows:
        index += [f"{e['name']} {e['version']} ({e['licence']})", f"    sources/{name}", f"    from {origin}", ""]
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED, allowZip64=True) as z:  # the archives are compressed already
        z.writestr("SOURCES.txt", "\r\n".join(index) + "\r\n")
        for _, name, _ in rows:
            z.write(cache / name, f"sources/{name}")
    print(f"{len(rows)} sources, {out.stat().st_size / 1048576:.0f} MiB -> {out}")


if __name__ == "__main__":
    main()
