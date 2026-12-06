"""runtime/remote/lite.py: Tandem on an SSH server without installing anything
(files, the Terminal and Run with the server's own python3, standard library
only). Started as the app starts it, then used through its HTTP API and
WebSocket as the page uses them.

Runs with this Python, and with each in TANDEM_TEST_LITE_PYTHONS (paths,
separated by the OS path separator), e.g. an old python3.8."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="servers are Linux or macOS")

LITE = Path(__file__).resolve().parents[1] / "remote" / "lite.py"
PYTHONS = [sys.executable] + [p for p in os.environ.get("TANDEM_TEST_LITE_PYTHONS", "").split(os.pathsep) if p]


def start(python, lite_py, project, linger="30"):
    """lite.py as bootstrap.sh starts it over SSH (stdin: the SSH connection)."""
    proc = subprocess.Popen([python, str(lite_py), str(project)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True, env={**os.environ, "TANDEM_LITE_LINGER": linger})
    url = proc.stdout.readline().strip()
    token = proc.stdout.readline().strip().split("=", 1)[1]
    return proc, url, token


@pytest.fixture(params=PYTHONS, ids=lambda p: Path(p).name)
def lite(request, tmp_path):
    project = tmp_path / "proj"
    project.mkdir()
    (project / "hello.py").write_text('name = input("name? ")\nprint("hi", name)\n')
    # A copy, as on a server: its sessions/ folder (where it says where it runs) goes next to it.
    lite_py = tmp_path / "remote" / "lite.py"
    lite_py.parent.mkdir()
    shutil.copy(LITE, lite_py)
    proc, url, token = start(request.param, lite_py, project)
    port = int(url.rsplit(":", 1)[1].strip("/"))
    client = httpx.Client(base_url=url, headers={"x-tandem-token": token}, timeout=30)
    yield {"proc": proc, "url": url, "token": token, "port": port, "client": client, "project": project,
           "python": request.param, "lite_py": lite_py}
    if proc.poll() is None:
        try:
            client.post("/api/session/stop")
        except httpx.HTTPError:
            pass
    client.close()
    if proc.poll() is None:
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()


def socket(lite):
    from websockets.sync.client import connect

    return connect(f"ws://127.0.0.1:{lite['port']}/ws?token={lite['token']}", open_timeout=10)


def events(ws, until, timeout=30):
    """Events until one matches until(event)."""
    out = []
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        event = json.loads(ws.recv(timeout=max(0.1, deadline - time.monotonic())))
        out.append(event)
        if until(event):
            return out
    raise AssertionError(f"no matching event in {out}")


def test_only_this_host_with_the_token(lite):
    c = lite["client"]
    assert c.get("/api/status", headers={"host": "evil.example"}).status_code == 403
    assert httpx.get(lite["url"] + "api/status").status_code == 403
    assert c.get("/api/status", headers={"origin": "http://evil.example"}).status_code == 403
    status = c.get("/api/status").json()
    assert status["runtime"]["light"] is True
    assert status["python"]["ok"] is True
    assert status["project"]["name"] == "proj"


def test_says_when_it_closes_the_connection(lite):
    # The iPad's gateway asks for one request per connection and passes the
    # reply on as it is: the browser must be told the connection ends.
    r = lite["client"].get("/api/status", headers={"connection": "close"})
    assert r.status_code == 200 and r.headers.get("connection") == "close"


def test_files(lite):
    c = lite["client"]
    assert [f["path"] for f in c.get("/api/files").json()["files"]] == ["hello.py"]
    made = c.post("/api/file", json={"path": "pkg/new.py", "text": "x = 1\n"}).json()
    assert c.post("/api/file", json={"path": "pkg/new.py", "text": ""}).status_code == 400  # never overwrites
    read = c.get("/api/file", params={"path": "pkg/new.py"}).json()
    assert read["text"] == "x = 1\n" and read["hash"] == made["hash"]
    assert c.put("/api/file", json={"path": "pkg/new.py", "text": "x = 2\n", "base_hash": made["hash"]}).status_code == 200
    stale = c.put("/api/file", json={"path": "pkg/new.py", "text": "x = 3\n", "base_hash": made["hash"]})
    assert stale.status_code == 400 and "changed on disk" in stale.json()["detail"]
    assert c.get("/api/file", params={"path": "../outside.txt"}).status_code == 400
    assert c.get("/api/raw", params={"path": "missing.db"}).status_code == 404
    assert c.put("/api/raw", params={"path": "data.db"}, content=b"\x00\x01").status_code == 200
    assert c.get("/api/raw", params={"path": "data.db"}).content == b"\x00\x01"
    assert c.post("/api/upload", params={"path": "a b%.txt"}, content=b"hey").status_code == 200
    assert (lite["project"] / "a b%.txt").read_bytes() == b"hey"
    assert c.post("/api/python/complete", json={"text": "x", "line": 1, "column": 1}).json() == {"light": True}
    envs = c.get("/api/envs")
    assert envs.status_code == 501 and "full tools" in envs.json()["detail"]


def test_run_with_input_and_errors_and_stop(lite):
    (lite["project"] / "bad.py").write_text("x = 1\nraise ValueError('nope')\n")
    (lite["project"] / "slow.py").write_text("import time\nprint('start', flush=True)\ntime.sleep(60)\n")
    with socket(lite) as ws:
        ws.send(json.dumps({"type": "run.start", "id": "r1", "path": "hello.py", "mode": "run"}))
        got = events(ws, lambda e: e["type"] == "run.output" and "name?" in e.get("text", ""))
        assert [e["type"] for e in got if e["type"] != "hello"][0] == "run.started"
        ws.send(json.dumps({"type": "run.input", "id": "r1", "text": "Ada"}))
        got = events(ws, lambda e: e["type"] == "run.exit")
        assert "hi Ada" in "".join(e.get("text", "") for e in got)
        assert got[-1]["status"] == "success" and got[-1]["exit_code"] == 0

        ws.send(json.dumps({"type": "run.start", "id": "r2", "path": "bad.py", "mode": "run"}))
        end = events(ws, lambda e: e["type"] == "run.exit")[-1]
        assert end["status"] == "error"
        assert end["error"] == {"type": "ValueError", "message": "nope", "path": "bad.py", "line": 2}

        ws.send(json.dumps({"type": "run.start", "id": "r3", "path": "slow.py", "mode": "run"}))
        events(ws, lambda e: e["type"] == "run.output" and "start" in e.get("text", ""))
        ws.send(json.dumps({"type": "run.start", "id": "r4", "path": "hello.py", "mode": "run"}))
        assert "still running" in events(ws, lambda e: e["id"] == "r4")[-1]["message"]
        ws.send(json.dumps({"type": "run.stop", "id": "r3"}))
        assert events(ws, lambda e: e["type"] == "run.exit")[-1]["status"] == "stopped"

        ws.send(json.dumps({"type": "run.start", "id": "r5", "path": "hello.py", "mode": "debug"}))
        assert "full tools" in events(ws, lambda e: e["id"] == "r5")[-1]["message"]
        ws.send(json.dumps({"type": "kernel.start", "id": "k1", "path": "n.ipynb"}))
        rejected = events(ws, lambda e: e["id"] == "k1")[-1]
        assert rejected["type"] == "kernel.rejected" and rejected["code"] == "light"


def test_terminal(lite):
    with socket(lite) as ws:
        ws.send(json.dumps({"type": "term.start", "id": "t1", "cols": 100, "rows": 30}))
        started = events(ws, lambda e: e["type"] == "term.started")[-1]
        assert started["cwd"] == str(lite["project"].resolve())
        ws.send(json.dumps({"type": "term.input", "id": "t1", "data": "echo hi-$((40+2)) && pwd\n"}))
        events(ws, lambda e: e["type"] == "term.output" and "hi-42" in e["data"])
        ws.send(json.dumps({"type": "term.kill", "id": "t1"}))
        events(ws, lambda e: e["type"] == "term.exit")


def test_ping_answers_with_the_time_sent(lite):
    # The page measures the round trip to the server with it.
    with socket(lite) as ws:
        ws.send(json.dumps({"type": "ping", "t": 1234.5}))
        assert events(ws, lambda e: e["type"] == "pong")[-1] == {"type": "pong", "t": 1234.5}


def test_a_window_that_comes_back_gets_its_terminal_back(lite):
    with socket(lite) as ws:
        assert json.loads(ws.recv(timeout=10)) == {"type": "hello", "resume": True, "version": "light-2"}
        ws.send(json.dumps({"type": "term.start", "id": "t1", "cols": 80, "rows": 24}))
        events(ws, lambda e: e["type"] == "term.started")
        ws.send(json.dumps({"type": "term.input", "id": "t1", "data": "echo BEFORE-$((1+1))\n"}))
        seen = events(ws, lambda e: e["type"] == "term.output" and "BEFORE-2" in e["data"])[-1]["end"]
        ws.send(json.dumps({"type": "term.input", "id": "t1", "data": "sleep 1; echo WHILE-$((2+2))\n"}))
    time.sleep(2.5)  # the connection is away; the shell carries on
    with socket(lite) as ws:
        ws.send(json.dumps({"type": "term.attach", "id": "t1", "since": seen, "cols": 100, "rows": 30}))
        back = events(ws, lambda e: e["type"] == "term.attached")[-1]
        assert "WHILE-4" in back["data"] and "BEFORE-2" not in back["data"] and back["reset"] is False
        ws.send(json.dumps({"type": "term.input", "id": "t1", "data": "echo AFTER-$((3+3))\n"}))
        events(ws, lambda e: e["type"] == "term.output" and "AFTER-6" in e["data"])
        ws.send(json.dumps({"type": "term.attach", "id": "nope", "since": 0}))
        assert events(ws, lambda e: e["id"] == "nope")[-1]["type"] == "term.rejected"


def test_a_run_carries_on_while_the_window_is_away(lite):
    (lite["project"] / "count.py").write_text("import time\nfor i in range(8):\n    print('n=%d' % i, flush=True)\n    time.sleep(0.4)\n")
    with socket(lite) as ws:
        ws.send(json.dumps({"type": "run.start", "id": "r1", "path": "count.py", "mode": "run"}))
        got = events(ws, lambda e: e["type"] == "run.output" and "n=1" in e["text"])
        seen = got[-1]["end"]
        before = "".join(e["text"] for e in got if e["type"] == "run.output")
    time.sleep(4)  # it finishes while nobody watches
    with socket(lite) as ws:
        ws.send(json.dumps({"type": "run.attach", "id": "r1", "since": {"out": seen}}))
        got = events(ws, lambda e: e["type"] == "run.exit")
        after = "".join(e["text"] for e in got if e["type"] == "run.output")
        assert (before + after).split() == ["n=%d" % i for i in range(8)]  # nothing lost, nothing twice
        assert got[-1]["status"] == "success"
        ws.send(json.dumps({"type": "run.attach", "id": "nope", "since": {}}))
        assert events(ws, lambda e: e["id"] == "nope")[-1]["type"] == "run.lost"


def test_the_app_finds_the_same_server_again(lite):
    # A second SSH connection (the app reconnecting) is told where the running one is.
    proc, url, token = start(lite["python"], lite["lite_py"], lite["project"])
    assert (url, token) == (lite["url"], lite["token"])
    proc.stdin.close()  # that connection closes: only the one that said where it is stops
    assert proc.wait(timeout=10) == 0
    assert lite["proc"].poll() is None and lite["client"].get("/api/session").status_code == 200


def test_the_app_disconnecting_stops_it(lite):
    state = next((lite["lite_py"].parent / "sessions").glob("*.json"))
    assert lite["client"].post("/api/session/stop").status_code == 200
    assert lite["proc"].wait(timeout=10) == 0
    assert not state.exists()


def test_it_stops_when_nobody_comes_back(tmp_path):
    project = tmp_path / "proj"
    project.mkdir()
    lite_py = tmp_path / "remote" / "lite.py"
    lite_py.parent.mkdir()
    shutil.copy(LITE, lite_py)
    proc, url, token = start(sys.executable, lite_py, project, linger="2")
    port = int(url.rsplit(":", 1)[1].strip("/"))
    from websockets.sync.client import connect

    with connect(f"ws://127.0.0.1:{port}/ws?token={token}", open_timeout=10) as ws:
        ws.send(json.dumps({"type": "term.start", "id": "t1", "cols": 80, "rows": 24}))
        events(ws, lambda e: e["type"] == "term.started")
        proc.stdin.close()  # the SSH connection closes, the window stays
        time.sleep(4)
        assert proc.poll() is None  # a window is still connected
    assert proc.wait(timeout=15) == 0  # nobody came back within the linger time
