"""Python in the editor on this computer (and over SSH): completion,
parameter hints, hover, go to definition, occurrences and problems
(pylang.py), with Jedi asking the project's own Python about installed
packages, so `numpy.` lists numpy's functions as they are in that
environment. Nothing in the project runs.

When a library's source doesn't show its signature or documentation (pandas
writes read_csv's when it is imported), a small helper process in the
project's Python imports that library and reports them (pylang.INTROSPECT).
It never imports a module from the project folder.
"""

from __future__ import annotations

import atexit
import json
import queue
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from . import pylang

LOCK = threading.Lock()  # Jedi isn't thread-safe
_ENVIRONMENTS: dict[str, object] = {}
KINDS = pylang.KINDS

_HELPER_LOOP = r"""
import json, sys
sys.path[:] = [p for p in sys.path if p not in ("", ".")]  # not the folder it starts in
_out, sys.stdout = sys.stdout, sys.stderr  # what libraries print on import isn't an answer
for _line in sys.stdin:
    try:
        _answer = describe(json.loads(_line), sys.argv[1] if len(sys.argv) > 1 else None)
    except BaseException:
        _answer = None
    _out.write(json.dumps(_answer) + "\n")
    _out.flush()
"""


class _Helper:
    """describe() in the project's Python, one process kept for its answers."""

    TIMEOUT = 12.0  # the first answer imports the library (pandas: a second or two)

    def __init__(self, python: Path, root: Path):
        self.python, self.root = python, root
        self.proc: subprocess.Popen | None = None
        self.lines: queue.Queue | None = None
        self.cache: dict[str, dict | None] = {}
        self.resting_until = 0.0

    def _start(self) -> None:
        flags = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)} if sys.platform == "win32" else {}
        self.proc = subprocess.Popen(
            [str(self.python), "-c", pylang.INTROSPECT + _HELPER_LOOP, str(self.root)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            cwd=tempfile.gettempdir(), text=True, encoding="utf-8", errors="replace", bufsize=1, **flags,
        )
        self.lines = queue.Queue()
        threading.Thread(target=self._read, args=(self.proc, self.lines), daemon=True).start()

    @staticmethod
    def _read(proc: subprocess.Popen, lines: queue.Queue) -> None:
        try:
            for line in proc.stdout:
                lines.put(line)
        finally:
            lines.put(None)

    def __call__(self, full_name: str) -> dict | None:
        if full_name in self.cache:
            return self.cache[full_name]
        if time.monotonic() < self.resting_until:
            return None
        try:
            if self.proc is None or self.proc.poll() is not None:
                self._start()
            self.proc.stdin.write(json.dumps(full_name) + "\n")
            self.proc.stdin.flush()
            line = self.lines.get(timeout=self.TIMEOUT)
            if line is None:
                raise OSError("the helper ended")
            answer = json.loads(line)
        except (OSError, ValueError, queue.Empty):
            self.close()
            self.resting_until = time.monotonic() + 60  # don't keep starting a Python that fails
            return None
        if len(self.cache) > 4000:
            self.cache.clear()
        self.cache[full_name] = answer
        return answer

    def close(self) -> None:
        proc, self.proc = self.proc, None
        if proc is not None and proc.poll() is None:
            try:
                proc.kill()
                proc.wait(timeout=2)
            except Exception:
                pass


_HELPERS: dict[tuple[str, str], _Helper] = {}


def _helper(python: Path, root: Path) -> _Helper:
    key = (str(python), str(root))
    if key not in _HELPERS:
        for old in list(_HELPERS):  # another environment or project now: its helper can go
            _HELPERS.pop(old).close()
        _HELPERS[key] = _Helper(python, root)
    return _HELPERS[key]


@atexit.register
def close_helpers() -> None:
    for helper in list(_HELPERS.values()):
        helper.close()
    _HELPERS.clear()


def _environment(python: Path | None):
    import jedi

    if python is None:
        return None
    key = str(python)
    if key not in _ENVIRONMENTS:
        try:
            _ENVIRONMENTS[key] = jedi.create_environment(key, safe=False)
        except Exception:
            _ENVIRONMENTS[key] = None  # fall back to Jedi's own knowledge (typeshed)
    return _ENVIRONMENTS[key]


def _script(root: Path, python: Path | None, path: str, text: str):
    import jedi

    rel = path or "untitled.py"
    if rel.endswith(".ipynb"):  # a notebook: the cells' code, as one script
        rel += ".py"
    project = jedi.Project(str(root), added_sys_path=[str(root)], smart_sys_path=True)
    return jedi.Script(code=text, path=str(root / rel), environment=_environment(python), project=project)


def answer(kind: str, root: Path, python: Path | None, request: dict) -> dict:
    """One request from the editor (pylang.answer); lines from 1, columns from 0."""
    with LOCK:
        script = _script(root, python, request.get("path") or "", request.get("text") or "")
        own = python is not None and _environment(python) is not None
        try:
            return pylang.answer(kind, script, request, root=root, check_imports=own,
                                 introspect=_helper(python, root) if own else None)
        except Exception as exc:  # one odd request shouldn't break the editor
            return {"error": f"{type(exc).__name__}: {exc}"}
