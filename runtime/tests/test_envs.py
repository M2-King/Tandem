"""Environment manager: discovery, creating and selecting environments,
packages, missing imports and approved installs."""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import pytest

from tandem_runtime import envs
from conftest import PORT, TOKEN, env_python, first, output_text, run_script, use_python


def base_of(version: str) -> str | None:
    """The Python installation a test environment was made from."""
    py = env_python(version)
    if not py.exists():
        return None
    cfg = (py.parent.parent / "pyvenv.cfg").read_text()
    for line in cfg.splitlines():
        if line.startswith("executable"):
            return line.split("=", 1)[1].strip()
    home = next(line.split("=", 1)[1].strip() for line in cfg.splitlines() if line.startswith("home"))
    return str(Path(home) / ("python.exe" if sys.platform == "win32" else f"python{version}"))


def run_job(client, message: dict, timeout: float = 300):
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


def log_of(events) -> str:
    return "".join(e["text"] for e in events if e["type"] == "job.output")


@pytest.fixture
def bases():
    found = {v: base_of(v) for v in ("3.11", "3.12")}
    if not all(found.values()):
        pytest.skip("Python 3.11 and 3.12 test environments not built")
    return found


def test_discovers_python_installations(bases):
    found = envs.interpreters(refresh=True)
    assert found, "at least one Python installation"
    versions = {".".join(i["version"].split(".")[:2]) for i in found}
    if sys.platform != "win32":
        assert {"3.11", "3.12"} <= versions


def test_create_select_and_run_in_two_environments(client, project, bases):
    (project / "v.py").write_text("import sys\nprint(sys.version.split()[0], sys.prefix)\n")
    v311, v312 = bases["3.11"], bases["3.12"]

    done = first(run_job(client, {"kind": "create-env", "base": v311, "name": ".venv"}), "job.finished")
    assert done["status"] == "success", done
    assert done["selected"] is True and (project / ".venv" / "pyvenv.cfg").exists()
    events, _ = run_script(client, "v.py")
    assert output_text(events).startswith("3.11.") and ".venv" in output_text(events)

    done = first(run_job(client, {"kind": "create-env", "base": v312, "name": ".venv-3.12"}), "job.finished")
    assert done["status"] == "success", done
    events, _ = run_script(client, "v.py")
    assert output_text(events).startswith("3.12.") and ".venv-3.12" in output_text(events)

    listed = client.get("/api/envs").json()
    assert {e["name"] for e in listed["project"]} == {".venv", ".venv-3.12"}
    assert listed["current"]["version"].startswith("3.12") and listed["current"]["source"] == "project setting"

    # Back to the first one, then to automatic (the project's .venv).
    client.put("/api/envs/select", json={"python": next(e["path"] for e in listed["project"] if e["name"] == ".venv")})
    events, _ = run_script(client, "v.py")
    assert output_text(events).startswith("3.11.")
    auto = client.put("/api/envs/select", json={"python": None}).json()
    assert auto["selected"] is None and "project environment" in auto["current"]["source"]

    # Environments never show up as project files.
    assert not any(".venv" in f["path"] for f in client.get("/api/files").json()["files"])


def test_create_refuses_bad_names_and_existing_folders(client, project, bases):
    rejected = first(run_job(client, {"kind": "create-env", "base": bases["3.12"], "name": "../out"}), "job.rejected")
    assert "folder name" in rejected["message"]
    (project / "taken").mkdir()
    rejected = first(run_job(client, {"kind": "create-env", "base": bases["3.12"], "name": "taken"}), "job.rejected")
    assert "already exists" in rejected["message"]


def test_packages_and_missing_imports(client, project, python):
    use_python(project, python)
    (project / "helper.py").write_text("X = 1\n")
    (project / "main.py").write_text(
        "import os, json\nimport numpy as np\nimport helper\nfrom sklearn.linear_model import LinearRegression\n"
        "import definitely_not_installed_pkg\nfrom . import nothing\n")
    data = client.get("/api/packages").json()
    names = {p["name"].lower() for p in data["packages"]}
    assert {"numpy", "pip"} <= names
    assert data["can_install"] is True
    missing = {m["module"]: m for m in data["missing"]}
    # os/json (standard library), helper (the project's own) and numpy are there;
    # scikit-learn may or may not be installed in the test environment.
    expected = {"definitely_not_installed_pkg"} | ({"sklearn"} if "scikit-learn" not in names else set())
    assert set(missing) == expected
    if "sklearn" in missing:
        assert missing["sklearn"]["package"] == "scikit-learn"
    assert missing["definitely_not_installed_pkg"]["where"] == [{"path": "main.py", "line": 5}]


def test_missing_imports_name_the_package_to_install(client, project, bases):
    py = Path(bases["3.12"])
    use_python(project, py)  # a system Python without scikit-learn or yaml (here: nothing installed)
    (project / "a.py").write_text("import sklearn\nimport yaml\nimport PIL.Image\n")
    missing = {m["module"]: m["package"] for m in envs.missing_imports(project, py)}
    for module, package in (("sklearn", "scikit-learn"), ("yaml", "pyyaml"), ("PIL", "pillow")):
        if module in missing:
            assert missing[module] == package


def test_never_installs_into_a_system_python(client, project, bases):
    use_python(project, Path(bases["3.12"]))
    data = client.get("/api/packages").json()
    assert data["can_install"] is False and "system Python" in data["reason"]
    rejected = first(run_job(client, {"kind": "install", "packages": ["six"]}), "job.rejected")
    assert "system Python" in rejected["message"]


@pytest.mark.parametrize("spec", ["--index-url=http://evil", "-r requirements.txt", "../x", "six; rm -rf /", "a b"])
def test_install_refuses_anything_but_package_names(client, project, python, spec):
    use_python(project, python)
    rejected = first(run_job(client, {"kind": "install", "packages": [spec]}), "job.rejected")
    assert "isn't a package name" in rejected["message"]


def test_package_spec_accepts_names_extras_and_versions():
    for ok in ("numpy", "pandas>=2", "scikit-learn==1.5.2", "requests[socks]", "Django>=4.2,<5", "zope.interface"):
        assert envs.PACKAGE_SPEC.match(ok), ok


def test_approved_install_into_a_project_environment(client, project, bases):
    done = first(run_job(client, {"kind": "create-env", "base": bases["3.12"], "name": ".venv"}), "job.finished")
    assert done["status"] == "success", done
    (project / "uses.py").write_text("import six\nprint('six', six.__version__)\n")
    assert [m["package"] for m in client.get("/api/packages").json()["missing"]] == ["six"]
    events = run_job(client, {"kind": "install", "packages": ["six"]})
    started, finished = first(events, "job.started"), first(events, "job.finished")
    assert started["command"][1:5] == ["-m", "pip", "install", "--disable-pip-version-check"]
    assert started["command"][-1] == "six"
    if finished["status"] != "success" and ("connection" in log_of(events).lower() or "resolve" in log_of(events).lower()):
        pytest.skip("PyPI isn't reachable from this machine")
    assert finished["status"] == "success", log_of(events)[-2000:]
    assert client.get("/api/packages").json()["missing"] == []
    events, _ = run_script(client, "uses.py")
    assert output_text(events).startswith("six ")


def test_failed_install_is_explained(client, project, bases):
    first(run_job(client, {"kind": "create-env", "base": bases["3.12"], "name": ".venv"}), "job.finished")
    events = run_job(client, {"kind": "install", "packages": ["tandem-no-such-package-0xdeadbeef"]})
    finished = first(events, "job.finished")
    assert finished["status"] == "error"
    assert finished["message"].startswith(("pip couldn't find", "pip couldn't reach"))


def test_preview_shows_the_exact_command_before_anything_runs(client, project, bases):
    preview = client.post("/api/jobs/preview", json={"kind": "create-env", "base": bases["3.12"], "name": ".venv"}).json()
    assert preview["command"] == [bases["3.12"], "-m", "venv", str(project.resolve() / ".venv")]
    assert not (project / ".venv").exists()
    use_python(project, env_python("3.12"))
    bad = client.post("/api/jobs/preview", json={"kind": "install", "packages": ["--pre"]})
    assert bad.status_code == 400 and "isn't a package name" in bad.json()["detail"]


def test_a_name_as_code_imports_it_installs_its_package(client, project, bases):
    # "sklearn" on PyPI is a placeholder that only fails: the package is scikit-learn.
    use_python(project, env_python("3.12"))
    preview = client.post("/api/jobs/preview", json={"kind": "install", "packages": ["sklearn", "cv2>=4", "numpy"]}).json()
    assert preview["command"][-3:] == ["scikit-learn", "opencv-python>=4", "numpy"]
    assert "sklearn is the name you import; the package is scikit-learn." in preview["note"]
    plain = client.post("/api/jobs/preview", json={"kind": "install", "packages": ["numpy"]}).json()
    assert "note" not in plain


def test_the_ipad_knows_the_same_package_names():
    # src/runtime/ipad/packages.js has its own copy of the table: the same one.
    import re

    js = (Path(__file__).resolve().parents[2] / "src" / "runtime" / "ipad" / "packages.js").read_text(encoding="utf-8")
    block = js[js.index("export const IMPORT_TO_PACKAGE = {"):]
    block = block[:block.index("};")]
    pairs = dict(re.findall(r"^\s*'?([\w.]+)'?: '([^']+)',$", block, re.M))
    assert pairs == envs.IMPORT_TO_PACKAGE


def test_the_ipad_knows_the_same_common_packages():
    import re

    js = (Path(__file__).resolve().parents[2] / "src" / "runtime" / "ipad" / "packages.js").read_text(encoding="utf-8")
    block = js[js.index("export const COMMON_PACKAGES = ["):]
    block = block[:block.index("];")]
    assert tuple(re.findall(r"'([^']+)'", block)) == envs.COMMON_PACKAGES


def test_a_misspelt_package_gets_a_suggestion():
    log = ("ERROR: Could not find a version that satisfies the requirement sklean (from versions: none)\n"
           "ERROR: No matching distribution found for sklean")
    assert envs.explain_install_failure(log) == (
        "pip couldn't find a package called sklean. Did you mean scikit-learn (imported as sklearn)?")
    assert envs.did_you_mean("pnadas") == "Did you mean pandas?"
    assert envs.did_you_mean("matplotlip==3.8") == "Did you mean matplotlib?"
    assert envs.did_you_mean("seaborne") == "Did you mean seaborn?"
    assert envs.did_you_mean("beautifulsoup") == "Did you mean beautifulsoup4?"
    # A real name, or nothing close: no guess, the usual explanation.
    assert envs.did_you_mean("numpy") == ""
    assert envs.did_you_mean("sklearn") == ""
    assert envs.did_you_mean("zzqx") == ""
    assert envs.did_you_mean("re") == ""
    not_found = "ERROR: No matching distribution found for tensorflow"
    assert envs.explain_install_failure(not_found).startswith("pip couldn't find that package (or a version for this Python)")


def test_namespace_imports_are_known_by_two_parts():
    assert envs.import_key("google.protobuf.message") == "google.protobuf"
    assert envs.import_key("google.genai") == "google.genai"
    assert envs.import_key("numpy.linalg") == "numpy"


def test_a_placeholder_package_is_explained():
    log = ("The 'sklearn' PyPI package is deprecated, use 'scikit-learn'\n"
           "rather than 'sklearn' for pip commands.")
    assert "the package is scikit-learn" in envs.explain_install_failure(log.replace("\n", " "))
