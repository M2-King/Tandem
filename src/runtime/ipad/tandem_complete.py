"""Tandem for iPad: Python in the editor (completion, parameter hints, hover,
go to definition, occurrences, problems) with Jedi inside Pyodide.

The work is the desktop runtime's (runtime/tandem_runtime/pylang.py, written
here as tandem_pylang.py, with pyflakes beside it), so both answer the same.
Jedi reads the code and the packages Pyodide has loaded; when a library's
source doesn't show its signature or notes, they come from the library as
loaded in this Python (never a module of the project).
"""

import json

import jedi

import tandem_pylang as pylang

ENV = jedi.InterpreterEnvironment()
PROJECT = jedi.Project("/project", added_sys_path=["/project"])
INTROSPECT = pylang.introspector_here("/project")


def _script(path, text):
    rel = path or "untitled.py"
    if rel.endswith(".ipynb"):
        rel += ".py"
    return jedi.Script(code=text, path="/project/" + rel, environment=ENV, project=PROJECT)


def answer(kind, request_json):
    request = json.loads(request_json)
    try:
        script = _script(request.get("path") or "", request.get("text") or "")
        result = pylang.answer(kind, script, request, root="/project", introspect=INTROSPECT)
    except Exception as exc:  # one odd request shouldn't break the editor
        result = {"error": f"{type(exc).__name__}: {exc}"}
    return json.dumps(result)
