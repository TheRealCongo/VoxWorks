"""Runs service.py as the app does (a child process, JSON lines on stdin and stdout) for the tests."""
import json
import os
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path

ENGINE = Path(__file__).resolve().parent.parent


class Engine:
    def __init__(self, data_dir: Path, plugins_dir: Path | None = None, env: dict | None = None, autoscript_dir: Path | None = None):
        # SCRIBE_ENGINE_EXE runs the same tests against the PyInstaller build (python engine/build.py).
        exe = os.environ.get("SCRIBE_ENGINE_EXE")
        args = ([exe] if exe else [sys.executable, str(ENGINE / "service.py")]) + ["--data-dir", str(data_dir), "--app-version", "9.9.9"]
        if plugins_dir:
            args += ["--plugins-dir", str(plugins_dir)]
        # Never the real %APPDATA%\AutoScript in tests.
        args += ["--autoscript-dir", str(autoscript_dir or Path(data_dir).parent / "autoscript")]
        full_env = {**os.environ, "SCRIBE_DUMP_STACKS": "45", **(env or {})}
        self.proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=full_env, text=True, encoding="utf-8")
        self.events: list = []
        self.answers: dict = {}
        self.cond = threading.Condition()
        self.next_id = 1
        self.stderr: list = []
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=lambda: self.stderr.extend(self.proc.stderr), daemon=True).start()

    def _read(self):
        for line in self.proc.stdout:
            msg = json.loads(line)
            with self.cond:
                if "id" in msg:
                    self.answers[msg["id"]] = msg
                else:
                    self.events.append(msg)
                self.cond.notify_all()

    def call(self, cmd: str, args: dict | None = None, timeout: float = 60):
        rid = self.next_id
        self.next_id += 1
        self.proc.stdin.write(json.dumps({"id": rid, "cmd": cmd, "args": args or {}}) + "\n")
        self.proc.stdin.flush()
        with self.cond:
            if not self.cond.wait_for(lambda: rid in self.answers, timeout):
                raise TimeoutError(f"no answer to {cmd}; stderr: {''.join(self.stderr)[-8000:]}")
            return self.answers.pop(rid)

    def ok(self, cmd: str, args: dict | None = None, timeout: float = 60):
        r = self.call(cmd, args, timeout)
        assert r["ok"], r
        return r["result"]

    def error(self, cmd: str, args: dict | None = None) -> str:
        r = self.call(cmd, args)
        assert not r["ok"], r
        return r["error"]["code"]

    def wait_event(self, pred, timeout: float = 30):
        with self.cond:
            ok = self.cond.wait_for(lambda: any(pred(e) for e in self.events), timeout)
        if not ok:
            logs = [e.get("text") for e in self.events if e.get("event") in ("log", "error", "line")][-15:]
            raise AssertionError(f"event never came; last events {[e.get('event') for e in self.events][-10:]}; log {logs}; stderr: {''.join(self.stderr)[-8000:]}")
        return [e for e in self.events if pred(e)]

    def close(self, timeout: float = 60) -> int:
        try:
            self.proc.stdin.close()
        except OSError:
            pass
        return self.proc.wait(timeout)
