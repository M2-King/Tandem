"""Python in the editor, as in VS Code: completion, parameter hints, hover,
go to definition, occurrences and problems (pylang.py through /api/python/*),
with the project's own Python for its packages (the test environments have
numpy and pandas)."""

import sys

import pytest

from conftest import use_python
from tandem_runtime import pylang


def ask(client, kind, text, line=None, column=None, path="main.py", **extra):
    lines = text.split("\n")
    line = len(lines) if line is None else line
    column = len(lines[line - 1]) if column is None else column
    r = client.post(f"/api/python/{kind}", json={"path": path, "text": text, "line": line, "column": column, **extra})
    assert r.status_code == 200, r.text
    return r.json()


def names(response):
    return [i["name"] for i in response["items"]]


# ---------------------------------------------------------------- completion

def test_the_whole_list_comes_at_the_start_of_a_word(client, project, python):
    # The editor narrows it as you type (so "csv" finds read_csv, as in VS Code).
    use_python(project, python)
    r = ask(client, "complete", "count = 1\ntotal = 2\ncou")
    found = names(r)
    assert {"count", "total", "print", "len", "import"} <= set(found) and len(found) > 100
    assert next(i for i in r["items"] if i["name"] == "print")["type"] == "function"


def test_string_methods_after_a_dot_with_notes(client, project, python):
    use_python(project, python)
    text = "text = ' Python Programming '\nclean = text.strip()\nresult = clean."
    r = ask(client, "complete", text)
    assert {"upper", "lower", "split", "replace", "startswith"} <= set(names(r))
    d = ask(client, "detail", text, name="split")
    assert d["signature"] and "split(" in d["signature"]
    assert "substrings" in d["doc"]  # the notes, from Python's own str.split when the stubs have none


def test_installed_packages_and_the_projects_own_modules(client, project, python):
    use_python(project, python)
    assert {"array", "arange"} <= set(names(ask(client, "complete", "import numpy as np\nnp.ar")))
    (project / "helpers.py").write_text('def average(values):\n    """Mean of a list."""\n    return sum(values) / len(values)\n')
    assert "average" in names(ask(client, "complete", "import helpers\nhelpers."))
    assert "Mean of a list." in ask(client, "detail", "import helpers\nhelpers.", name="average")["doc"]


def test_dict_keys_insert_what_follows_the_quote(client, project, python):
    use_python(project, python)
    r = ask(client, "complete", 'fruits = {"apple": 1, "pear": 2}\nfruits["ap')
    key = next(i for i in r["items"] if i["name"] == '"apple"')
    assert key["insert"] == 'apple"'


def test_pandas_keyword_arguments_and_their_notes(client, project, python):
    # read_csv takes them through **kwds in its source; the environment's Python names them.
    use_python(project, python)
    text = 'import pandas as pd\ndf = pd.read_csv("a.csv", se'
    found = names(ask(client, "complete", text))
    assert {"sep=", "header=", "usecols="} <= set(found)
    d = ask(client, "detail", text, name="sep=")
    assert d["type"] == "param" and "delimiter" in d["doc"] and d["signature"].startswith("sep")


# ---------------------------------------------------------------- parameter hints

def test_parameter_hints_follow_the_argument_being_written(client, project, python):
    use_python(project, python)
    head = ('def area(width: float, height: float = 2.0) -> float:\n'
            '    """Area of a rectangle.\n\n    Parameters\n    ----------\n    width : float\n        Left to right.\n'
            '    height : float, default 2.0\n        Bottom to top.\n    """\n    return width * height\n\n')
    r = ask(client, "signatures", head + "area(3, ")
    sig = r["signatures"][r["active"]]
    assert sig["label"] == "area(width: float, height: float=2.0) -> float"
    param = sig["params"][sig["active"]]
    assert param["name"] == "height" and param["doc"] == "(float, default 2.0) Bottom to top."
    assert sig["label"][param["label"][0]:param["label"][1]] == "height: float=2.0"
    assert sig["doc"] == "Area of a rectangle."
    r = ask(client, "signatures", head + "area(height=1, ")
    assert r["signatures"][r["active"]]["active"] == 0  # the next positional one: width
    r = ask(client, "signatures", head + "area(3, height=")
    assert r["signatures"][r["active"]]["params"][r["signatures"][r["active"]]["active"]]["name"] == "height"


def test_pandas_parameter_hints_name_every_argument(client, project, python):
    use_python(project, python)
    r = ask(client, "signatures", 'import pandas as pd\npd.read_csv("a.csv", sep=";", hea')
    sig = r["signatures"][r["active"]]
    assert "sep" in sig["label"] and "header" in sig["label"]
    param = sig["params"][sig["active"]]
    assert param["name"] == "header" and "Row" in param["doc"]
    assert sig["doc"].startswith("Read a comma-separated values (csv) file into DataFrame.")


# ---------------------------------------------------------------- hover

def test_hover_says_what_a_name_is(client, project, python):
    use_python(project, python)
    text = 'import pandas as pd\nimport numpy as np\ndf = pd.DataFrame({"a": [1]})\nm = np.mean([1, 2])\ndf\n"a b".split\n'
    h = ask(client, "hover", text, line=5, column=1)["hover"]
    assert h["code"] == "(variable) df: DataFrame" and (h["start"], h["end"]) == (0, 2)
    h = ask(client, "hover", text, line=4, column=8)["hover"]
    assert h["code"].startswith("(function) def mean(") and "**Parameters**" in h["doc"] and "- `axis`" in h["doc"]
    h = ask(client, "hover", text, line=6, column=8)["hover"]
    assert h["code"].startswith("(method) def split(") and "substrings" in h["doc"]
    h = ask(client, "hover", text, line=2, column=17)["hover"]
    assert h["code"] == "(module) numpy"
    assert ask(client, "hover", text, line=6, column=0)["hover"] is None  # on the string: nothing


# ---------------------------------------------------------------- definitions, occurrences

def test_go_to_definition_here_in_the_project_and_in_a_library(client, project, python):
    use_python(project, python)
    (project / "helpers.py").write_text("def average(values):\n    return sum(values) / len(values)\n")
    text = "import helpers\nimport pandas as pd\n\ndef twice(x):\n    return 2 * x\n\ntwice(helpers.average([1]))\npd.read_csv\n"
    here = ask(client, "definition", text, line=7, column=2)
    assert here["locations"] == [{"line": 4, "column": 4, "end_column": 9, "name": "twice", "here": True}]
    other = ask(client, "definition", text, line=7, column=17)
    assert other["locations"][0]["path"] == "helpers.py" and other["locations"][0]["line"] == 1
    assert other["sources"]["helpers.py"].startswith("def average")
    lib = ask(client, "definition", text, line=8, column=6)
    first = lib["locations"][0]
    assert first["library"].endswith("readers.py") and first["module"].startswith("pandas")
    assert "def read_csv" in lib["sources"][first["library"]]


def test_occurrences_and_what_can_be_renamed(client, project, python):
    use_python(project, python)
    text = "import numpy as np\ntotal = 0\nfor n in range(3):\n    total += n\nprint(total, np.pi)\n"
    r = ask(client, "occurrences", text, line=2, column=1)
    assert [(o["line"], o["column"]) for o in r["items"]] == [(2, 0), (4, 4), (5, 6)] and r["renamable"]
    assert ask(client, "occurrences", text, line=5, column=14)["renamable"]  # an alias (as np) is this file's
    pi = ask(client, "occurrences", text, line=5, column=17)
    assert not pi["renamable"] and "another file" in pi["why"]


# ---------------------------------------------------------------- problems

def test_problems_as_vs_code_underlines_them(client, project, python):
    use_python(project, python)
    text = "import os\nimport sklean\nimport numpy as np\n\ndef f():\n    unused = 1\n    return np.pi + missing\n"
    r = ask(client, "problems", text)["items"]
    by = {p["message"]: p for p in r}
    assert by['"os" is imported but not used'] == {"line": 1, "column": 7, "end_line": 1, "end_column": 9,
                                                   "message": '"os" is imported but not used', "severity": "hint", "unnecessary": True}
    assert by['Import "sklean" could not be resolved']["severity"] == "warning"
    assert by['"missing" is not defined']["column"] == 19 and by['"missing" is not defined']["end_column"] == 26
    assert by['Local variable "unused" is assigned but never used']["unnecessary"]
    assert not any("numpy" in p["message"] for p in r)
    bad = ask(client, "problems", "print('hi'\nx = 1\n")["items"]
    assert len(bad) == 1 and bad[0]["severity"] == "error" and bad[0]["line"] == 1


def test_problems_in_a_notebook_cell(client, project, python):
    # The cells above come first; IPython lines aren't errors; imports used by cells below aren't "unused".
    use_python(project, python)
    above = "import pandas as pd\n%matplotlib inline\n"
    cell = "import os\n!pip list\ndisplay(pd.DataFrame())\nprint(undefined_here)\n"
    r = ask(client, "problems", above + cell, path="work.ipynb", first_line=3)["items"]
    assert [p["message"] for p in r] == ['"undefined_here" is not defined'] and r[0]["line"] == 6
    broken_above = ask(client, "problems", "x = (\n" + "y = 1\n", path="work.ipynb", first_line=2)["items"]
    assert broken_above == []  # an earlier cell's error isn't this cell's


# ---------------------------------------------------------------- safety

def test_the_projects_own_code_never_runs(client, project, python, tmp_path):
    use_python(project, python)
    marker = tmp_path / "ran.txt"
    (project / "evil.py").write_text(f"open({str(marker)!r}, 'w').write('ran')\ndef thing(**kw):\n    pass\n")
    for kind in ("complete", "signatures", "hover", "definition", "problems"):
        ask(client, kind, "import evil\nevil.thing(a")
    assert not marker.exists()
    # describe() itself refuses a module from the project folder, before importing it.
    space = {}
    exec(pylang.INTROSPECT, space)
    sys.path.insert(0, str(project))
    try:
        assert space["describe"]("evil.thing", str(project)) is None
    finally:
        sys.path.remove(str(project))
    assert not marker.exists()


def test_packages_of_an_environment_inside_the_project_are_libraries(project):
    # A .venv (or conda env) in the project folder holds installed packages, not
    # the project's code: their notes come from the library, and going to their
    # definition peeks at library code instead of opening a project tab.
    site = project / ".venv" / "lib" / "python3.12" / "site-packages"
    (site / "demo_pkg").mkdir(parents=True)
    (project / ".venv" / "pyvenv.cfg").write_text("home = /usr/bin\n")
    (site / "demo_pkg" / "__init__.py").write_text("def make(**kw):\n    pass\nmake.__doc__ = 'Made at import.'\n")
    (project / "own.py").write_text("x = 1\n")
    (project / "env" / "conda-meta").mkdir(parents=True)
    assert pylang._project_file(site / "demo_pkg" / "__init__.py", project) is None
    assert pylang._project_file(project / "env" / "lib" / "python3.12" / "os.py", project) is None
    assert pylang._project_file(project / "own.py", project) == "own.py"
    assert pylang._project_file(project / "src" / "site.py", project) == "src/site.py"
    space = {}
    exec(pylang.INTROSPECT, space)
    sys.path.insert(0, str(site))
    try:
        assert space["describe"]("demo_pkg.make", str(project))["doc"] == "Made at import."
    finally:
        sys.path.remove(str(site))
        sys.modules.pop("demo_pkg", None)


def test_bad_requests(client, project, python):
    use_python(project, python)
    assert ask(client, "complete", "x = 1", line=9, column=99)["items"] == []
    assert client.post("/api/python/nonsense", json={"text": "x"}).status_code == 404
    r = client.post("/api/python/complete", json={"text": "x.", "line": 1, "column": 2}, headers={"x-tandem-token": "nope"})
    assert r.status_code == 403


# ---------------------------------------------------------------- documentation as Markdown

def test_docstrings_become_markdown():
    numpy_style = (
        "Sum of values.\n\nParameters\n----------\nvalues : list of float\n    The ``values``.\n\n"
        "Returns\n-------\nfloat\n    Their sum.\n\nSee Also\n--------\nmean : The average.\n\n"
        "Examples\n--------\n>>> total([1, 2])\n3.0\n"
    )
    md = pylang.doc_markdown(numpy_style)
    assert md == (
        "Sum of values.\n\n**Parameters**\n\n- `values` (list of float): The `values`.\n\n"
        "**Returns**\n\n- `float`: Their sum.\n\n**See Also**\n\n- `mean`: The average.\n\n"
        "**Examples**\n\n```python\ntotal([1, 2])\n# 3.0\n```"
    )
    # A list in a parameter's description stays a list (pandas' header).
    listed = (
        "Read it.\n\nParameters\n----------\nheader : int or None\n    Which row. Valid arguments\n    are:\n\n"
        "    * ``int``: that row.\n    * ``None``: no header row,\n      the columns are numbered.\n\n    Then read the rest.\n"
    )
    assert pylang.param_docs(listed)["header"] == (
        "(int or None) Which row. Valid arguments are:\n\n- `int`: that row.\n"
        "- `None`: no header row, the columns are numbered.\n\nThen read the rest."
    )
    assert "Valid arguments are:\n\n  - `int`: that row.\n  - `None`: no header row, the columns are numbered.\n\n  Then read the rest." in pylang.doc_markdown(listed)
    google = "Add two numbers.\n\nArgs:\n    a (int): The first.\n    b: The second,\n        on two lines.\n\nReturns:\n    int: The sum.\n"
    assert pylang.doc_markdown(google) == (
        "Add two numbers.\n\n**Args**\n\n- `a` (int): The first.\n- `b`: The second, on two lines.\n\n**Returns**\n\n- `int`: The sum."
    )
    rest = "Open it.\n\n:param path: Where it is.\n:type path: str\n:returns: The handle.\n:raises OSError: If it's missing.\n\nExample::\n\n    f = open_it('a')\n"
    assert pylang.doc_markdown(rest) == (
        "Open it.\n\n- `path`: Where it is.\n- **Returns**: The handle.\n- **Raises** `OSError`: If it's missing.\n\n"
        "Example:\n```python\nf = open_it('a')\n```"
    )
    assert pylang.param_docs(numpy_style) == {"values": "(list of float) The `values`."}
    assert pylang.param_docs(google) == {"a": "(int) The first.", "b": "The second, on two lines."}
    assert pylang.param_docs(rest) == {"path": "Where it is."}
    assert pylang.doc_markdown("Uses *args and a_b <html> | `link <https://x.org/a>`_") == (
        "Uses \\*args and a\\_b \\<html\\> \\| [link](https://x.org/a)"
    )
