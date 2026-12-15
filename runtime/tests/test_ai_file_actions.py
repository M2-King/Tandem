"""What the assistant can ask Tandem to do to files and the terminal, through
the API the app uses once the person allowed it: rename or move a file, delete
one (kept in .tandem/trash), and run one command (a job, like an install)."""

from __future__ import annotations

import json
import sys
import time

from conftest import PORT, TOKEN, first, use_python


def run_job(client, message: dict, timeout: float = 60):
    events = []
    with client.websocket_connect(f"ws://127.0.0.1:{PORT}/ws?token={TOKEN}") as ws:
        ws.send_text(json.dumps({"type": "job.start", "id": "j1", **message}))
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            event = json.loads(ws.receive_text())
            events.append(event)
            if event["type"] in ("job.finished", "job.rejected"):
                return events
    raise AssertionError("job did not finish in time")


def test_rename_and_move(client, project):
    (project / "old.py").write_text("print(1)\n")
    (project / "main.py").write_text("print(2)\n")
    r = client.post("/api/file/rename", json={"path": "old.py", "to": "src/helpers.py"})
    assert r.status_code == 200 and r.json() == {"path": "src/helpers.py"}
    assert not (project / "old.py").exists() and (project / "src" / "helpers.py").read_text() == "print(1)\n"
    # Never over another file, never outside the project or into hidden folders.
    for to in ("main.py", "../outside.py", ".hidden/x.py", ".venv/x.py", "/tmp/x.py"):
        r = client.post("/api/file/rename", json={"path": "src/helpers.py", "to": to})
        assert r.status_code == 400, to
    assert (project / "main.py").read_text() == "print(2)\n"
    assert client.post("/api/file/rename", json={"path": "nope.py", "to": "x.py"}).status_code == 400


def test_delete_keeps_the_file_in_the_trash(client, project):
    (project / "data").mkdir()
    (project / "data" / "old.csv").write_text("a\n1\n")
    r = client.delete("/api/file", params={"path": "data/old.csv"})
    assert r.status_code == 200
    kept = r.json()["kept"]
    assert kept.startswith(".tandem/trash/") and kept.endswith("/data/old.csv")
    assert not (project / "data" / "old.csv").exists()
    assert (project / kept).read_text() == "a\n1\n"
    # The trash isn't a project file.
    assert all(not f["path"].startswith(".tandem") for f in client.get("/api/files").json()["files"])
    # Only project files; a second delete of the same name is kept apart.
    assert client.delete("/api/file", params={"path": "../x"}).status_code == 400
    (project / "data" / "old.csv").write_text("b\n")
    again = client.delete("/api/file", params={"path": "data/old.csv"}).json()["kept"]
    assert again != kept and (project / again).read_text() == "b\n"


def test_a_command_runs_in_the_project_with_its_environment(client, project):
    use_python(project, sys.executable)
    (project / "here.txt").write_text("x")
    command = "Get-ChildItem -Name; python --version" if sys.platform == "win32" else "ls; python --version"
    events = run_job(client, {"kind": "shell", "command": command})
    started, finished = first(events, "job.started"), first(events, "job.finished")
    assert started["kind"] == "shell" and started["command"][-1] == command
    log = "".join(e["text"] for e in events if e["type"] == "job.output")
    assert finished["status"] == "success", log
    assert "here.txt" in log and "Python 3" in log
    # A failing command says so.
    finished = first(run_job(client, {"kind": "shell", "command": "exit 3"}), "job.finished")
    assert finished["status"] == "error" and finished["exitCode"] == 3 and "exit code 3" in finished["message"]
    # Nothing to run.
    assert "no command" in first(run_job(client, {"kind": "shell", "command": "  "}), "job.rejected")["message"]
