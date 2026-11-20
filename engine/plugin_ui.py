"""Plugin settings windows. AutoScript plugins open their settings as Tk windows on a parent window
(plugin.open_settings(parent)); the engine has no window of its own, so it keeps one hidden Tk root on a thread of its
own and opens settings there. The root is made on first use only.
"""
from __future__ import annotations

import queue
import threading

_jobs: "queue.Queue" = queue.Queue()
_thread: threading.Thread | None = None
_lock = threading.Lock()


def _loop() -> None:
    import tkinter as tk

    root = tk.Tk()
    root.withdraw()
    root.title("VoxWorks")

    def poll() -> None:
        try:
            while True:
                job = _jobs.get_nowait()
                try:
                    job(root)
                except Exception:
                    pass
        except queue.Empty:
            pass
        root.after(100, poll)

    poll()
    root.mainloop()


def _bring_forward(w) -> None:
    try:
        w.deiconify()
        w.lift()
        w.attributes("-topmost", True)
        w.focus_force()
        w.after(600, lambda: w.attributes("-topmost", False))
    except Exception:
        pass


def open_settings(manager, plugin_id: str, log) -> None:
    global _thread
    with _lock:
        if _thread is None or not _thread.is_alive():
            _thread = threading.Thread(target=_loop, daemon=True, name="plugin-ui")
            _thread.start()

    def job(root) -> None:
        before = set(root.winfo_children())
        record = manager.open_settings(plugin_id, root)
        if record.status == "Error":
            log(f"Settings couldn't open: {record.detail}")
        # The engine runs behind the app's window, so a new settings window would open under it. Bring it forward.
        for w in root.winfo_children():
            if w not in before and w.winfo_class() in ("Toplevel", "CTkToplevel"):
                _bring_forward(w)

    _jobs.put(job)
