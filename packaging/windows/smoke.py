"""End-to-end check of a built Tandem.exe (or any `tandem` command).

    python smoke.py <path to Tandem.exe> <python for project code>

Starts the app in serve mode on a temporary project, then over the real HTTP
API and WebSocket: reads the status, runs the acceptance script (DataFrame
output and a matplotlib figure), checks a real traceback, and stops an endless
loop. Exits non-zero on any failure.
"""

import json
import os
import re
import subprocess
import sys
import tempfile
import textwrap
import time
import urllib.request
from pathlib import Path

from websockets.sync.client import connect

ACCEPTANCE = textwrap.dedent('''\
    import numpy as np
    import pandas as pd
    import matplotlib.pyplot as plt
    data = pd.DataFrame({
        "x": np.arange(1, 6),
        "y": [2, 4, 6, 8, 10]
    })
    print(data)
    plt.plot(data["x"], data["y"])
    plt.title("Runtime Test")
    plt.show()
''')


def check(condition, message):
    if not condition:
        raise SystemExit(f"FAILED: {message}")
    print(f"ok   {message}", flush=True)


def get(url, token=None, method="GET", body=None):
    headers = {"x-tandem-token": token} if token else {}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, headers=headers, method=method, data=data)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8")


def run(ws, run_id, path, stop_on_output=False, timeout=120):
    ws.send(json.dumps({"type": "run.start", "id": run_id, "path": path}))
    events, stopped_at = [], None
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        event = json.loads(ws.recv(timeout=timeout))
        events.append(event)
        if event["type"] in ("run.exit", "run.rejected"):
            return events, stopped_at
        if stop_on_output and stopped_at is None and event["type"] == "run.output":
            ws.send(json.dumps({"type": "run.stop", "id": run_id}))
            stopped_at = time.monotonic()
    raise SystemExit(f"FAILED: {path} did not finish")


def main():
    app, python = sys.argv[1], sys.argv[2]
    project = Path(tempfile.mkdtemp(prefix="tandem-smoke-"))
    (project / "check.py").write_text(ACCEPTANCE, encoding="utf-8")
    (project / "boom.py").write_text("values = {'a': 1}\nprint('about to fail')\nprint(values['missing'])\n", encoding="utf-8")
    (project / "loop.py").write_text("import time\nprint('tick', flush=True)\nwhile True:\n    time.sleep(0.05)\n", encoding="utf-8")

    config = Path(tempfile.mkdtemp(prefix="tandem-smoke-config-"))
    proc = subprocess.Popen([app, "serve", str(project), "--port", "0", "--print-url", "--python", python],
                            stdout=subprocess.PIPE, text=True, env={**os.environ, "TANDEM_CONFIG_DIR": str(config)})
    try:
        url = proc.stdout.readline().strip()
        check(url.startswith("http://127.0.0.1:"), f"runtime started at {url}")
        page = get(url)
        token = json.loads(re.search(r'<script id="tandem-runtime" type="application/json">(.*?)</script>', page).group(1))["token"]
        check('<div id="root">' in page, "bundled UI is served")

        try:
            get(url + "api/status")
            check(False, "API refuses requests without the session key")
        except urllib.error.HTTPError as exc:
            check(exc.code == 403, "API refuses requests without the session key")

        status = json.loads(get(url + "api/status", token))
        check(status["python"]["ok"], f"project Python found: {status['python'].get('version')} ({status['python']['source']})")

        ws_url = url.replace("http://", "ws://") + f"ws?token={token}"
        with connect(ws_url, open_timeout=30) as ws:
            events, _ = run(ws, "a", "check.py")
            out = "".join(e["text"] for e in events if e["type"] == "run.output" and e["stream"] == "out")
            expected = subprocess.run([python, "-c", "import numpy as np, pandas as pd; print(pd.DataFrame({'x': np.arange(1, 6), 'y': [2, 4, 6, 8, 10]}))"],
                                      capture_output=True, text=True, check=True).stdout
            exit_ = events[-1]
            if exit_.get("status") != "success":
                print(json.dumps(events)[:3000])  # show what happened before failing
            check(exit_.get("status") == "success" and exit_.get("exit_code") == 0, "acceptance script succeeded")
            check(out == expected, "DataFrame printed exactly as plain Python prints it")
            figure = next((e for e in events if e["type"] == "run.figure"), None)
            check(figure is not None and figure["title"] == "Runtime Test" and "<svg" in figure["data"], "real matplotlib figure received")

            events, _ = run(ws, "b", "boom.py")
            error = events[-1].get("error") or {}
            check(events[-1]["status"] == "error" and error.get("type") == "KeyError" and error.get("line") == 3,
                  "exception reported with its type and line")

            events, stopped_at = run(ws, "c", "loop.py", stop_on_output=True)
            check(events[-1]["status"] == "stopped" and time.monotonic() - stopped_at < 8, "Stop ended an endless loop")

            # Notebooks: a real Jupyter kernel started by the bundled runtime.
            def until(predicate, timeout=120):
                seen = []
                deadline = time.monotonic() + timeout
                while time.monotonic() < deadline:
                    event = json.loads(ws.recv(timeout=timeout))
                    seen.append(event)
                    if predicate(event):
                        return event, seen
                raise AssertionError(f"timed out: {seen[-5:]}")

            ws.send(json.dumps({"type": "kernel.start", "id": "k", "path": "nb.ipynb"}))
            started, seen = until(lambda e: e["type"] == "kernel.rejected" or (e["type"] == "kernel.status" and e["state"] == "idle"))
            if started["type"] != "kernel.status":
                print(json.dumps(seen)[:3000])
            check(started["type"] == "kernel.status", "notebook kernel started (ipykernel in the project's Python)")
            ws.send(json.dumps({"type": "kernel.execute", "id": "k", "cell": "c1", "code": "x = 6 * 7"}))
            until(lambda e: e["type"] == "kernel.done" and e["cell"] == "c1")
            ws.send(json.dumps({"type": "kernel.execute", "id": "k", "cell": "c2", "code": "print(x)"}))
            _, seen = until(lambda e: e["type"] == "kernel.done" and e["cell"] == "c2")
            text = "".join(e["output"].get("text", "") for e in seen if e["type"] == "kernel.output")
            check(text == "42\n", f"cells share state in the kernel ({text!r})")
            ws.send(json.dumps({"type": "kernel.restart", "id": "k"}))
            until(lambda e: e["type"] == "kernel.status" and e.get("restarted"))
            ws.send(json.dumps({"type": "kernel.execute", "id": "k", "cell": "c2", "code": "print(x)"}))
            done, seen = until(lambda e: e["type"] == "kernel.done" and e["cell"] == "c2")
            errors = [e["output"]["ename"] for e in seen if e["type"] == "kernel.output" and e["output"]["output_type"] == "error"]
            check(done["status"] == "error" and errors == ["NameError"], "Restart clears the kernel's state")
            ws.send(json.dumps({"type": "kernel.shutdown", "id": "k"}))
            until(lambda e: e["type"] == "kernel.status" and e["state"] == "shutdown")

            # The Terminal panel: a real shell (ConPTY through pywinpty, bundled), the project's Python first.
            ws.send(json.dumps({"type": "term.start", "id": "t", "cols": 120, "rows": 30}))
            started, _ = until(lambda e: e["type"] in ("term.started", "term.rejected", "term.exit") and e.get("id") == "t", 60)
            check(started["type"] == "term.started", f"a terminal starts ({started})")
            ws.send(json.dumps({"type": "term.input", "id": "t", "data": "python -c \"print('TERM' + '-OK', 6 * 7)\"\r"}))
            shown = ""
            deadline = time.monotonic() + 60
            while "TERM-OK 42" not in re.sub(r"\x1b\[[0-9;?]*[ -/]*[@-~]", "", shown) and time.monotonic() < deadline:
                event = json.loads(ws.recv(timeout=60))
                if event.get("id") != "t":
                    continue
                if event["type"] == "term.output":
                    shown += event["data"]
                elif event["type"] == "term.exit":
                    break
            check("TERM-OK 42" in re.sub(r"\x1b\[[0-9;?]*[ -/]*[@-~]", "", shown),
                  f"the terminal runs the project's Python (output: {shown[-600:]!r})")
            ws.send(json.dumps({"type": "term.kill", "id": "t"}))
        # Code completion (Jedi in the bundled runtime, asking the project's Python).
        text = "text = ' Python '\nclean = text.strip()\nclean."
        done = json.loads(get(url + "api/python/complete", token, "POST", {"path": "c.py", "text": text, "line": 3, "column": 6}))
        names = {i["name"] for i in done["items"]}
        check({"upper", "split", "strip"} <= names, f"completion after a dot ({len(names)} suggestions)")
        notes = json.loads(get(url + "api/python/detail", token, "POST",
                               {"path": "c.py", "text": text, "line": 3, "column": 6, "name": "split"}))
        check(bool(notes.get("doc")) and "split(" in (notes.get("signature") or ""), "completion notes (signature and documentation)")
        np_done = json.loads(get(url + "api/python/complete", token, "POST",
                                 {"path": "c.py", "text": "import numpy as np\nnp.ar", "line": 2, "column": 5}))
        check("arange" in {i["name"] for i in np_done["items"]}, "completion knows the project's installed packages (numpy)")
        hints = json.loads(get(url + "api/python/signatures", token, "POST",
                               {"path": "c.py", "text": 'import pandas as pd\npd.read_csv("a.csv", sep=";", hea', "line": 2, "column": 33}))
        sig = (hints.get("signatures") or [{}])[hints.get("active") or 0]
        check("sep" in sig.get("label", "") and "header" in sig.get("label", ""),
              f"parameter hints name pandas' arguments ({sig.get('label', '')[:60]}...)")
        problems = json.loads(get(url + "api/python/problems", token, "POST",
                                  {"path": "c.py", "text": "import os\nprint(nowhere)\n", "line": 1, "column": 0}))
        found = {p["message"] for p in problems.get("items", [])}
        check({'"os" is imported but not used', '"nowhere" is not defined'} <= found,
              f"problems found in the code ({sorted(found)})")

        key = "sk-smoke-0123456789abcdef"
        saved = get(url + "api/ai/settings", token, "PUT",
                    {"provider": "anthropic", "api_key": key, "base_url": "http://127.0.0.1:9"})
        check(key not in saved and json.loads(saved)["providers"]["anthropic"]["has_key"], "AI key saved and never returned")
        result = json.loads(get(url + "api/ai/test", token, "POST", {"provider": "anthropic"}))
        check(result["ok"] is False and "Couldn't reach" in result["message"],
              f"AI connection test runs in the app ({result['message']})")
        print("\nAll smoke checks passed.")
    finally:
        if sys.platform == "win32":
            # A one-file exe is two processes (launcher + app): end the whole tree.
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True)
        proc.kill()
        proc.wait()


if __name__ == "__main__":
    main()
