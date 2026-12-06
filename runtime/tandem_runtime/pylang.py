"""Python in the editor, as in VS Code: completion (with signatures and
notes), parameter hints, hover, go to definition, the occurrences of a name
(highlight and rename) and problems (squiggles).

From Jedi, which reads the code and the installed packages without running
anything, and pyflakes (vendored) for problems. Shared by the desktop runtime
(completion.py: Jedi asks the project's own Python about its packages) and
the iPad (tandem_complete.py: Jedi inside Pyodide), so both answer the same.

Positions: lines from 1, columns from 0 (as Jedi counts); the editor converts.
Documentation is returned as Markdown (doc_markdown), shown as the editor's
notes, hovers and parameter hints.
"""

from __future__ import annotations

import ast
import builtins
import inspect
import re
import time
from pathlib import Path

try:  # in the runtime package
    from .vendor.pyflakes import checker as _flakes
except ImportError:  # on iPad: written beside this file (tandem_vendor/pyflakes)
    from tandem_vendor.pyflakes import checker as _flakes

MAX_ITEMS = 2000
TYPE_BUDGET = 0.6  # seconds spent finding what each suggestion is (Jedi caches it after)
SIGNATURE_BUDGET = 0.35  # inline signatures, for the suggestions that match what is typed
MAX_SIGNATURES = 8  # overloads shown in parameter hints
MAX_DOC = 12000
MAX_SOURCES = 4 * 1024 * 1024  # source of definitions in other files, for peeking

_WORD = re.compile(r"\w+")

# Set for each request by answer(): the project folder, and how to ask the
# environment's own Python about an installed library (its real signature and
# documentation, when its source doesn't show them: pandas writes read_csv's
# at import). The project's own code is never asked about (it would run).
_ctx: dict = {"root": None, "introspect": None}


def _lines(text: str) -> list[str]:
    return text.split("\n")


def _word_around(text: str, line: int, column: int) -> tuple[int, int] | None:
    lines = _lines(text)
    if not 1 <= line <= len(lines):
        return None
    for m in _WORD.finditer(lines[line - 1]):
        if m.start() <= column <= m.end():
            return m.start(), m.end()
    return None


# ------------------------------------------------------------------ documentation

_SECTIONS = {
    "args", "arguments", "parameters", "params", "other parameters", "keyword args", "keyword arguments",
    "returns", "return", "yields", "yield", "raises", "raise", "warns", "attributes", "methods",
    "examples", "example", "notes", "note", "see also", "warnings", "warning", "references", "todo",
}
_PARAM_SECTIONS = {"args", "arguments", "parameters", "params", "other parameters", "keyword args",
                   "keyword arguments", "attributes"}
_ENTRY_SECTIONS = _PARAM_SECTIONS | {"returns", "return", "yields", "yield", "raises", "raise", "warns", "methods"}
_ROLE = re.compile(r":(?:py:)?(?:func|meth|class|mod|attr|obj|data|exc|const|ref|term|doc)?:`~?([^`<]+?)(?:\s*<[^>]*>)?`")


def _inline(text: str) -> str:
    """One line of reST/plain text as Markdown: ``code``, `name` and
    :role:`x` as code; Markdown's own characters escaped elsewhere."""
    codes: list[str] = []

    def keep(code: str) -> str:
        codes.append(code.strip())
        return f"\x02{len(codes) - 1}\x03"

    links: list[tuple[str, str]] = []

    def link(m) -> str:
        links.append((m.group(1).strip(), m.group(2).strip()))
        return f"\x04{len(links) - 1}\x05"

    text = text.replace("\x02", "").replace("\x03", "").replace("\x04", "").replace("\x05", "")
    text = re.sub(r"`([^`<]+?)\s*<(https?://[^>\s]+)>`__?", link, text)
    text = _ROLE.sub(lambda m: keep(m.group(1).split(".")[-1] if "~" in m.group(0) else m.group(1)), text)
    text = re.sub(r"``(.+?)``", lambda m: keep(m.group(1)), text)
    text = re.sub(r"(?<![\w`])`([^`]+)`(?!\w)", lambda m: keep(m.group(1)), text)
    text = re.sub(r"([\\*_\[\]<>|#`])", r"\\\1", text)
    text = re.sub(r"\x02(\d+)\x03", lambda m: f"`{codes[int(m.group(1))]}`" if "`" not in codes[int(m.group(1))] else f"`` {codes[int(m.group(1))]} ``", text)
    return re.sub(r"\x04(\d+)\x05", lambda m: "[{}]({})".format(re.sub(r"([\\\[\]])", r"\\\1", links[int(m.group(1))][0]), links[int(m.group(1))][1].replace(")", "%29")), text)


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _code(lines: list[str], language: str = "python") -> list[str]:
    while lines and not lines[-1].strip():
        lines.pop()
    while lines and not lines[0].strip():
        lines.pop(0)
    if not lines:
        return []
    pad = min(_indent(l) for l in lines if l.strip())
    return [f"```{language}", *[l[pad:] for l in lines], "```"]


def _section_heading(lines: list[str], i: int) -> str | None:
    """A numpydoc heading ("Parameters" over "----------") or a Google one ("Args:")."""
    stripped = lines[i].strip()
    if not stripped:
        return None
    if i + 1 < len(lines) and re.fullmatch(r"-{3,}|={3,}|~{3,}", lines[i + 1].strip() or "x"):
        return stripped
    if stripped.endswith(":") and stripped[:-1].lower() in _SECTIONS and _indent(lines[i]) == 0:
        return stripped[:-1]
    return None


def _entry(line: str, google: bool) -> tuple[str, str, str] | None:
    """A parameter-like entry: (names, type, rest) from "x, y : int" (numpydoc)
    or "x (int): text" / "x: text" (Google)."""
    s = line.strip()
    if google:
        m = re.fullmatch(r"(\*{0,2}[A-Za-z_][\w.]*)\s*(?:\(([^)]*)\))?\s*:\s*(.*)", s)
        return (m.group(1), m.group(2) or "", m.group(3)) if m else None
    m = re.fullmatch(r"(\*{0,2}[A-Za-z_][\w.]*(?:\s*,\s*\*{0,2}[A-Za-z_][\w.]*)*)\s*(?::\s*(.*))?", s)
    if m and (m.group(2) is not None or len(s) <= 40):
        return m.group(1), m.group(2) or "", ""
    return None


_BULLET = re.compile(r"(?:[*+-]|\d{1,2}[.)])\s+(.*)")


def _description(lines: list[str], nest: str = "") -> str:
    """An entry's description lines (with their indentation) as Markdown:
    paragraphs reflowed, a list kept a list ("Valid arguments are: * int …").
    `nest` goes before every line after the first (under a list item)."""
    blocks: list[str] = []
    para: list[str] = []
    items: list[list[str]] = []
    item_indent = -1

    def end_para():
        if para:
            blocks.append(_inline(" ".join(para)))
            para.clear()

    def end_list():
        nonlocal item_indent
        if items:
            blocks.append("\n".join("- " + _inline(" ".join(item)) for item in items))
            items.clear()
        item_indent = -1

    for raw in lines:
        text = raw.strip()
        if not text:
            end_para()
            continue
        bullet = _BULLET.fullmatch(text)
        if bullet:
            end_para()
            items.append([bullet.group(1)])
            item_indent = _indent(raw)
        elif items and not para and _indent(raw) > item_indent:
            items[-1].append(text)
        else:
            end_list()
            para.append(text)
    end_para()
    end_list()
    return ("\n\n" + nest).join(b.replace("\n", "\n" + nest) for b in blocks)


def doc_markdown(doc: str | None) -> str:
    """A docstring as Markdown: numpydoc and Google sections, reST fields,
    doctest examples and literal blocks as code; prose reflowed."""
    if not doc:
        return ""
    lines = inspect.cleandoc(doc[:MAX_DOC]).replace("\t", "    ").split("\n")
    out: list[str] = []
    section = ""
    google = False
    i = 0
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        heading = _section_heading(lines, i)
        if heading:
            google = not (i + 1 < len(lines) and re.fullmatch(r"[-=~]{3,}", lines[i + 1].strip() or "x"))
            section = heading.lower()
            out += ["", f"**{_inline(heading)}**", ""]
            i += 1 if google else 2
            continue
        if not stripped:
            out.append("")
            i += 1
            continue
        # Examples: >>> lines with their output, up to a blank line.
        if stripped.startswith(">>>"):
            block = []
            while i < len(lines) and lines[i].strip():
                l = lines[i]
                block.append(re.sub(r"^(\s*)(>>> ?|\.\.\. ?)", r"\1", l) if re.match(r"\s*(>>>|\.\.\.)( |$)", l) else "# " + l.strip())
                i += 1
            out += _code(block)
            continue
        # reST code blocks: ".. code-block:: python" or a paragraph ending in "::".
        directive = re.fullmatch(r"\.\. (?:code-block|code|sourcecode)::\s*(\w*)", stripped)
        if directive or (stripped.endswith("::") and not stripped.startswith("..")):
            if not directive:
                # "Example::" reads "Example:", "Example ::" reads "Example", "::" alone nothing.
                label = "" if stripped == "::" else stripped[:-3] if stripped.endswith(" ::") else stripped[:-1]
                if label.strip():
                    out.append(_inline(label.strip()))
            base = _indent(line)
            i += 1
            block = []
            while i < len(lines) and (not lines[i].strip() or _indent(lines[i]) > base):
                block.append(lines[i])
                i += 1
            out += _code(block, (directive.group(1) if directive else "") or "python")
            continue
        if stripped.startswith(".. "):  # other directives (versionadded, note…)
            m = re.fullmatch(r"\.\. (\w[\w-]*)::\s*(.*)", stripped)
            if m:
                label = {"versionadded": "Added in version", "versionchanged": "Changed in version",
                         "deprecated": "Deprecated since version", "note": "Note:", "warning": "Warning:",
                         "seealso": "See also:"}.get(m.group(1), m.group(1) + ":")
                out.append(f"*{label}* {_inline(m.group(2))}".rstrip())
            i += 1
            continue
        # reST fields: :param x: text, :returns: text, :raises E: text.
        field = re.match(r":(param|parameter|arg|argument|key|keyword|type|returns?|rtype|raises?|except|exception|yields?|ytype|var|ivar|cvar)\s*([^:]*):\s*(.*)", stripped)
        if field:
            kind, name, text = field.group(1), field.group(2).strip(), field.group(3)
            i += 1
            while i < len(lines) and lines[i].strip() and not lines[i].strip().startswith(":") and _indent(lines[i]) > _indent(line):
                text += " " + lines[i].strip()
                i += 1
            name = name.split()[-1] if name else ""
            if kind in ("type", "ytype"):
                continue  # shown with the parameter (rarely useful alone)
            if kind in ("returns", "return"):
                out.append(f"- **Returns**: {_inline(text)}")
            elif kind == "rtype":
                out.append(f"- **Return type**: `{text}`")
            elif kind.startswith(("raise", "except")):
                out.append(f"- **Raises** `{name}`: {_inline(text)}" if name else f"- **Raises**: {_inline(text)}")
            else:
                out.append(f"- `{name}`: {_inline(text)}")
            continue
        # Entries of a section: "name : type" (numpydoc) or "name (type): text" (Google),
        # with the description indented under them.
        if section == "see also" and not google and _indent(line) == 0:
            # "DataFrame.to_csv : Write DataFrame to a CSV file." or just names.
            ref, _, what = stripped.partition(" : ")
            i += 1
            while i < len(lines) and lines[i].strip() and _indent(lines[i]) > 0:
                what += " " + lines[i].strip()
                i += 1
            names = ", ".join(f"`{n.strip()}`" for n in ref.split(",") if n.strip())
            out.append(f"- {names}: {_inline(what.strip())}" if what.strip() else f"- {names}")
            continue
        if section in _ENTRY_SECTIONS and (google and _indent(line) > 0 or not google and _indent(line) == 0):
            entry = _entry(line, google)
            if entry:
                names, kind, rest = entry
                base = _indent(line)
                desc = [rest] if rest else []
                i += 1
                while i < len(lines) and (not lines[i].strip() or _indent(lines[i]) > base):
                    if not lines[i].strip() and (i + 1 >= len(lines) or _indent(lines[i + 1]) <= base):
                        break
                    desc.append(lines[i])
                    i += 1
                label = ", ".join(f"`{n.strip()}`" for n in names.split(","))
                if section in ("returns", "return", "yields", "yield", "raises", "raise", "warns") and not kind and not google:
                    label = f"`{names.strip()}`"  # a bare type
                head = f"- {label}" + (f" ({_inline(kind)})" if kind else "")
                body = _description(desc, nest="  ")
                out.append(f"{head}: {body}" if body else head)
                continue
        # A short term with its definition indented below (print's "sep", "end"…).
        if (i + 1 < len(lines) and lines[i + 1].strip() and _indent(lines[i + 1]) > _indent(line)
                and len(stripped) <= 30 and len(stripped.split()) <= 3 and not stripped.endswith((".", ",", ":"))):
            base = _indent(line)
            i += 1
            paragraphs, desc = [], []
            while i < len(lines):
                if lines[i].strip() and _indent(lines[i]) > base:
                    desc.append(lines[i].strip())
                elif not lines[i].strip() and i + 1 < len(lines) and lines[i + 1].strip() and _indent(lines[i + 1]) > base:
                    paragraphs.append(desc)
                    desc = []
                else:
                    break
                i += 1
            paragraphs.append(desc)
            body = "\n\n  ".join(_inline(" ".join(p)) for p in paragraphs if p)
            out.append(f"- `{stripped}`: {body}")
            continue
        # Simple reST tables and other aligned blocks: as written.
        if re.fullmatch(r"=+( +=+)+", stripped):
            block = [line]
            i += 1
            borders = 1
            while i < len(lines) and lines[i].strip() and borders < 3:
                block.append(lines[i])
                borders += bool(re.fullmatch(r"=+( +=+)+", lines[i].strip()))
                i += 1
            out += _code(block, "text")
            continue
        # Prose: a paragraph's lines joined; list items kept.
        para = [stripped]
        i += 1
        while i < len(lines) and lines[i].strip() and not _section_heading(lines, i):
            nxt = lines[i].strip()
            if (re.match(r"([-*+]|\d+[.)])\s", nxt) or nxt.startswith((">>>", ":", ".. "))
                    or nxt.endswith("::") or _indent(lines[i]) > _indent(line) + 1 or _indent(lines[i]) < _indent(line)):
                break
            para.append(nxt)
            i += 1
        bullet = re.match(r"([-*+]|\d+[.)])\s+(.*)", para[0])
        if bullet:
            out.append(f"{'-' if not bullet.group(1)[0].isdigit() else bullet.group(1)} {_inline(' '.join([bullet.group(2), *para[1:]]))}")
        else:
            out.append(_inline(" ".join(para)))
            out.append("")
    text = "\n".join(out)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def param_docs(doc: str | None) -> dict[str, str]:
    """Each documented parameter's description (Markdown), by name: numpydoc
    Parameters, Google Args, reST :param:."""
    if not doc:
        return {}
    lines = inspect.cleandoc(doc[:MAX_DOC]).replace("\t", "    ").split("\n")
    found: dict[str, str] = {}
    section = ""
    google = False
    i = 0
    while i < len(lines):
        line = lines[i]
        heading = _section_heading(lines, i)
        if heading:
            google = not (i + 1 < len(lines) and re.fullmatch(r"[-=~]{3,}", lines[i + 1].strip() or "x"))
            section = heading.lower()
            i += 1 if google else 2
            continue
        field = re.match(r"\s*:(?:param|parameter|arg|argument|key|keyword)\s+(?:[^:]*\s)?(\*{0,2}\w+)\s*:\s*(.*)", line)
        if field:
            text = field.group(2)
            i += 1
            while i < len(lines) and lines[i].strip() and not lines[i].strip().startswith(":"):
                text += " " + lines[i].strip()
                i += 1
            found.setdefault(field.group(1).lstrip("*"), _inline(text.strip()))
            continue
        if section in _PARAM_SECTIONS and line.strip() and (google and _indent(line) > 0 or not google and _indent(line) == 0):
            entry = _entry(line, google)
            if entry:
                names, kind, rest = entry
                base = _indent(line)
                desc = [rest] if rest else []
                i += 1
                while i < len(lines) and (not lines[i].strip() or _indent(lines[i]) > base):
                    if not lines[i].strip() and (i + 1 >= len(lines) or _indent(lines[i + 1]) <= base):
                        break
                    desc.append(lines[i])
                    i += 1
                text = _description(desc)
                if kind:
                    text = f"({_inline(kind)}) {text}".strip()
                for name in names.split(","):
                    found.setdefault(name.strip().lstrip("*"), text)
                continue
        i += 1
    return found


def _summary(markdown: str) -> str:
    """The part of a docstring before its first section (for parameter hints)."""
    return re.split(r"\n\*\*[^*\n]+\*\*\n", "\n" + markdown, maxsplit=1)[0].strip()


def _builtin_doc(full_name: str | None) -> str:
    """str.split and friends: Jedi reads them from stubs without notes, so they
    come from this Python's own builtins (nothing is imported)."""
    if not full_name or not full_name.startswith("builtins."):
        return ""
    obj = builtins
    for part in full_name.split(".")[1:]:
        obj = getattr(obj, part, None)
        if obj is None:
            return ""
    return inspect.getdoc(obj) or ""


def _introspect(name) -> dict | None:
    """What the environment's Python says about an installed library's name:
    {doc, params: [{name, kind, text}], returns}, or None."""
    ask = _ctx["introspect"]
    if ask is None:
        return None
    try:
        full, place = name.full_name, name.module_path
    except Exception:
        return None
    if not full or "." not in full or full.startswith("builtins."):
        return None
    root = _ctx["root"]
    if place is not None and root and _project_file(Path(place), Path(root)) is not None:
        return None  # the project's own code: never imported
    try:
        return ask(full)
    except Exception:
        return None


def _docstring(name) -> str:
    try:
        doc = name.docstring(raw=True)
    except Exception:
        doc = ""
    if not doc:
        try:
            doc = _builtin_doc(name.full_name)
        except Exception:
            doc = ""
    if not doc:
        doc = (_introspect(name) or {}).get("doc") or ""
    return doc or ""


# ------------------------------------------------------------------ signatures


def _signatures(name) -> list:
    try:
        sigs = name.get_signatures()
    except Exception:
        return []
    seen, out = set(), []
    for s in sigs:
        text = s.to_string()
        if text not in seen:
            seen.add(text)
            out.append(s)
    return out


def _short(text: str, limit: int = 300) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _signature_text(name) -> str | None:
    sigs = _signatures(name)
    return _short(sigs[0].to_string()) if sigs else None


_NAMED = ("POSITIONAL_ONLY", "POSITIONAL_OR_KEYWORD", "KEYWORD_ONLY")


def _runtime_signature(name, title: str) -> dict | None:
    """The signature the environment's Python reports ({label, params}), with
    / and * where they belong; params carry their place in the label."""
    info = _introspect(name)
    params = (info or {}).get("params")
    if params is None:
        return None
    parts: list[str] = []
    kinds = [p["kind"] for p in params]
    for k, p in enumerate(params):
        if p["kind"] == "KEYWORD_ONLY" and "VAR_POSITIONAL" not in kinds and (k == 0 or params[k - 1]["kind"] != "KEYWORD_ONLY"):
            parts.append("*")
        parts.append(p["text"])
        if p["kind"] == "POSITIONAL_ONLY" and (k + 1 == len(params) or params[k + 1]["kind"] != "POSITIONAL_ONLY"):
            parts.append("/")
    label = f"{title}(" + ", ".join(parts) + ")" + (f" -> {info['returns']}" if info.get("returns") else "")
    out, at = [], len(title) + 1
    for p in params:
        pos = label.find(p["text"], at)
        if pos < 0:
            continue
        at = pos + len(p["text"])
        out.append({"label": [pos, at], "name": p["name"], "kind": p["kind"]})
    return {"label": label, "params": out}


def _wider(static_sigs, name, title: str) -> dict | None:
    """The runtime signature, when the static ones hide arguments in **kwargs
    (or there are none) and it names more."""
    if static_sigs and not _takes_kwargs(static_sigs[0]):
        return None
    rt = _runtime_signature(name, title)
    if rt is None:
        return None
    named = sum(p["kind"] in _NAMED for p in rt["params"])
    if static_sigs and named <= max(sum(str(p.kind).rsplit(".", 1)[-1] in _NAMED for p in s.params) for s in static_sigs):
        return None
    return rt


def _call_state(text: str, start: tuple[int, int] | None, line: int, column: int) -> tuple[set[str], str | None, int, str]:
    """In a call from `start` (its opening bracket) to the cursor: the keyword
    arguments already written, the one being written (if any), how many
    positional arguments come before the cursor, and the argument so far."""
    if not start:
        return set(), None, 0, ""
    lines = _lines(text)
    (sl, sc) = start
    if not 1 <= sl <= line <= len(lines):
        return set(), None, 0, ""
    if sl == line:
        inside = lines[sl - 1][sc + 1:column]
    else:
        inside = "\n".join([lines[sl - 1][sc + 1:], *lines[sl:line - 1], lines[line - 1][:column]])
    depth, current, args = 0, "", []
    quote = None
    for ch in inside:
        if quote:
            current += ch
            if ch == quote:
                quote = None
            continue
        if ch in "'\"":
            quote = ch
        elif ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        elif ch == "," and depth == 0:
            args.append(current)
            current = ""
            continue
        current += ch
    keyword = re.compile(r"\s*(\w+)\s*=(?!=)")
    given = {m.group(1) for a in args for m in [keyword.match(a)] if m}
    m = keyword.match(current)
    positional = sum(1 for a in args if not keyword.match(a) and not a.strip().startswith("*"))
    return given, m.group(1) if m else None, positional, current.strip()


def _takes_kwargs(sig) -> bool:
    try:
        return any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.params)
    except Exception:
        return False


def _active(params: list[dict], writing: str | None, positional: int, current: str = "") -> int | None:
    """Which parameter the cursor is on, from the call as written (a keyword
    being typed counts as soon as its start matches one)."""
    if not writing and re.fullmatch(r"[A-Za-z_]\w*", current or ""):
        typed = next((k for k, p in enumerate(params) if p["name"].startswith(current)
                      and p.get("kind") in ("POSITIONAL_OR_KEYWORD", "KEYWORD_ONLY")), None)
        places = [k for k, p in enumerate(params) if p.get("kind") in ("POSITIONAL_ONLY", "POSITIONAL_OR_KEYWORD")]
        if typed is not None and positional >= len(places):
            return typed
    if writing:
        named = next((k for k, p in enumerate(params) if p["name"] == writing and p.get("kind") != "VAR_KEYWORD"), None)
        if named is not None:
            return named
        return next((k for k, p in enumerate(params) if p.get("kind") == "VAR_KEYWORD"), None)
    places = [k for k, p in enumerate(params) if p.get("kind") in ("POSITIONAL_ONLY", "POSITIONAL_OR_KEYWORD")]
    if positional < len(places):
        return places[positional]
    return next((k for k, p in enumerate(params) if p.get("kind") == "VAR_POSITIONAL"), None)


def signatures(script, text: str, line: int, column: int) -> dict:
    """Parameter hints: the signatures of the call around the cursor (the
    environment's own first, when the source hides arguments in **kwargs),
    which argument is being written, and the notes for it."""
    try:
        sigs = script.get_signatures(line, column)
    except Exception:
        return {"signatures": []}
    if not sigs:
        return {"signatures": []}
    unique, seen = [], set()
    for s in sigs:
        t = s.to_string()
        if t not in seen:
            seen.add(t)
            unique.append(s)
    unique = unique[:MAX_SIGNATURES]
    _, writing, positional, current = _call_state(text, getattr(sigs[0], "bracket_start", None), line, column)
    raw = _docstring(sigs[0])
    params_doc = param_docs(raw)
    summary = _summary(doc_markdown(raw))

    def with_docs(params):
        return [{**p, "doc": params_doc.get(p["name"].lstrip("*"), "")} for p in params]

    out = []
    wide = _wider(unique, sigs[0], sigs[0].name)
    if wide:
        params = with_docs(wide["params"])
        out.append({"label": wide["label"], "params": params, "active": _active(params, writing, positional, current)})
    for s in unique:
        label = s.to_string()
        params, at = [], label.find("(") + 1
        for p in s.params:
            ptext = p.to_string()
            pos = label.find(ptext, at)
            if pos < 0:
                continue
            at = pos + len(ptext)
            params.append({"label": [pos, at], "name": p.name, "kind": str(p.kind).rsplit(".", 1)[-1]})
        params = with_docs(params)
        index = s.index
        if writing:
            index = _active(params, writing, positional)
        out.append({"label": label, "params": params, "active": index})
    for sig in out:
        sig["doc"] = summary
        names = {p["name"] for p in sig["params"]}
        if writing and writing not in names and writing in params_doc:
            # A keyword the signature only takes through **kwargs: its notes still show.
            sig["doc"] = f"`{writing}`: {params_doc[writing]}" + (f"\n\n---\n\n{summary}" if summary else "")
    if wide:  # the environment's signature names every argument: shown first
        return {"signatures": out, "active": 0}
    # The first signature that has the argument being written.
    active = next((n for n, s in enumerate(out) if s["active"] is not None and s["active"] < len(s["params"])
                   and (not writing or s["params"][s["active"]]["name"] == writing)), None)
    if active is None:
        active = next((n for n, s in enumerate(out) if s["active"] is not None and s["active"] < len(s["params"])), 0)
    return {"signatures": out, "active": active}


# ------------------------------------------------------------------ completion


def _documented_keywords(script, text: str, line: int, column: int, have: set[str]) -> list[dict]:
    """Keyword arguments a function takes through **kwargs (pandas' read_csv:
    sep=, header=…), which Jedi can't list: from the environment's signature
    and from the documentation."""
    try:
        sigs = script.get_signatures(line, column)
    except Exception:
        return []
    if not sigs or not _takes_kwargs(sigs[0]):
        return []
    given = _call_state(text, getattr(sigs[0], "bracket_start", None), line, column)[0]
    named = {p.name for s in sigs for p in s.params}
    names: list[str] = []
    wide = _wider(sigs, sigs[0], sigs[0].name)
    if wide:
        names += [p["name"] for p in wide["params"] if p["kind"] in ("POSITIONAL_OR_KEYWORD", "KEYWORD_ONLY")]
    names += list(param_docs(_docstring(sigs[0])))
    out, done = [], set()
    for name in names:
        if (name.isidentifier() and name not in done and name not in named and name not in given
                and f"{name}=" not in have):
            done.add(name)
            out.append({"name": f"{name}=", "type": "param"})
    return out


def complete(script, text: str, line: int, column: int) -> dict:
    """Everything that can be written at the start of the word being typed
    (the editor narrows it as you type, VS Code style), each with what it is
    and, for the ones matching what is typed, its signature."""
    lines = _lines(text)
    if not 1 <= line <= len(lines):
        return {"items": []}
    before = lines[line - 1][:column]
    word = re.search(r"\w*$", before).group()
    start = column - len(word)
    try:
        found = script.complete(line, start)
    except Exception as exc:  # a position past the end while typing fast
        return {"items": [], "error": str(exc)}
    found = found[:MAX_ITEMS]
    typed = word.lower()
    order = sorted(range(len(found)), key=lambda k: (not found[k].name.lower().startswith(typed), k)) if typed else range(len(found))
    items: list[dict] = [{}] * len(found)
    started = time.monotonic()
    for k in order:
        c = found[k]
        item = {"name": c.name}
        insert = c.complete
        if insert is not None and insert != c.name:
            item["insert"] = insert  # a dict key or path: what follows what is typed
        spent = time.monotonic() - started
        if spent < TYPE_BUDGET:
            try:
                item["type"] = c.type
            except Exception:
                pass
        if (item.get("type") in ("function", "class") and spent < SIGNATURE_BUDGET
                and (not typed or c.name.lower().startswith(typed))):
            sig = _signature_text(c)
            if sig:
                item["signature"] = sig
        items[k] = item
    if re.search(r"[(,]\s*$", before[:start]):  # where an argument starts
        items += _documented_keywords(script, text, line, start, {c.name for c in found})
    return {"items": items}


def detail(script, text: str, line: int, column: int, name: str) -> dict:
    """The notes of one suggestion: signature and documentation (Markdown)."""
    lines = _lines(text)
    if not 1 <= line <= len(lines):
        return {"signature": None, "doc": None}
    word = re.search(r"\w*$", lines[line - 1][:column]).group()
    start = column - len(word)
    if name.endswith("="):  # a keyword argument: its notes from the function's documentation
        try:
            sigs = script.get_signatures(line, start)
        except Exception:
            sigs = []
        doc = param_docs(_docstring(sigs[0])).get(name[:-1], "") if sigs else ""
        param = next((p.to_string() for s in sigs for p in s.params if p.name == name[:-1]), None)
        if param is None and sigs:
            wide = _wider(sigs, sigs[0], sigs[0].name)
            label = wide["label"] if wide else ""
            param = next((label[p["label"][0]:p["label"][1]] for p in (wide or {}).get("params", []) if p["name"] == name[:-1]), None)
        return {"signature": param, "doc": doc or None, "type": "param"}
    try:
        match = next((c for c in script.complete(line, start) if c.name == name), None)
    except Exception:
        match = None
    if match is None:
        return {"signature": None, "doc": None}
    try:
        kind = match.type
    except Exception:
        kind = None
    wide = _wider(_signatures(match), match, match.name) if kind in ("function", "class") else None
    signature = _short(wide["label"], 2000) if wide else _signature_text(match)
    return {"signature": signature, "doc": doc_markdown(_docstring(match)) or None, "type": kind,
            "module": getattr(match, "module_name", None)}


# ------------------------------------------------------------------ hover


def _type_names(names) -> str:
    shown = []
    for n in names[:6]:
        try:
            kind = n.type
        except Exception:
            continue
        label = {"class": f"type[{n.name}]", "module": f'Module("{n.name}")', "function": "function"}.get(kind, n.name)
        if label not in shown:
            shown.append(label)
    return " | ".join(shown[:4])


def hover(script, text: str, line: int, column: int) -> dict | None:
    """What the name under the pointer is: its kind and type or signature
    (as code), and its documentation."""
    span = _word_around(text, line, column)
    if span is None:
        return None
    try:
        defs = script.goto(line, column)
        types = script.infer(line, column)
    except Exception:
        return None
    first = defs[0] if defs else (types[0] if types else None)
    if first is None:
        return None
    try:
        kind = first.type
    except Exception:
        return None
    if kind == "keyword":
        return None
    name = first.name
    doc = ""
    if kind in ("statement", "param", "instance") or (kind == "property"):
        label = {"param": "parameter", "property": "property"}.get(kind, "variable")
        if kind == "statement" and types and types[0].type in ("function", "class", "module") and len(types) == 1 and first.name == types[0].name:
            first, kind = types[0], types[0].type  # an import seen through its name
        else:
            shown = _type_names(types)
            header = f"({label}) {name}" + (f": {shown}" if shown else "")
            if kind == "property":
                doc = _docstring(first)
            return {"code": header, "doc": doc_markdown(doc), "start": span[0], "end": span[1]}
    target = types[0] if types and types[0].type == kind else first
    if kind in ("function", "class"):
        sigs = _signatures(target)
        wide = _wider(sigs, target, target.name)
        if wide:
            code = ("class " if kind == "class" else "def ") + wide["label"]
        elif sigs:
            code = ("class " if kind == "class" else "def ") + sigs[0].to_string()
            if len(sigs) > 1:
                code += f"\n# +{len(sigs) - 1} overload{'s' if len(sigs) > 2 else ''}"
        else:
            code = f"{'class' if kind == 'class' else 'def'} {name}"
        label = "class" if kind == "class" else "function"
        if kind == "function":
            try:
                if target.parent().type == "class":
                    label = "method"
            except Exception:
                pass
        header = f"({label}) {code}"
        doc = _docstring(target)
    elif kind == "module":
        header = f"(module) {getattr(target, 'full_name', None) or name}"
        doc = _docstring(target)
    else:
        header = f"({kind}) {name}"
    return {"code": header, "doc": doc_markdown(doc), "start": span[0], "end": span[1]}


# ------------------------------------------------------------------ definitions, occurrences


def _inside(path: Path, root: Path | None) -> str | None:
    if root is None:
        return None
    try:
        return path.resolve().relative_to(root.resolve()).as_posix()
    except (ValueError, OSError):
        return None


_PACKAGE_DIRS = {"site-packages", "dist-packages"}


def _project_file(path: Path, root: Path | None) -> str | None:
    """The path within the project folder when it is the project's own code.
    None outside it, and for installed packages in an environment kept inside
    it (a .venv, a conda env): those are libraries, as anywhere else."""
    rel = _inside(path, root)
    if rel is None:
        return None
    folders = rel.split("/")[:-1]
    if _PACKAGE_DIRS & set(folders):
        return None
    here = Path(root).resolve()
    for folder in folders:
        here = here / folder
        if (here / "pyvenv.cfg").is_file() or (here / "conda-meta").is_dir():
            return None
    return rel


def definition(script, text: str, line: int, column: int, root: str | Path | None = None) -> dict:
    """Where the name under the cursor is defined: in this file, another file
    of the project, or a library (with the source, to peek at it)."""
    root = Path(root) if root else None
    try:
        defs = script.goto(line, column, follow_imports=True, follow_builtin_imports=True)
        if not defs:
            defs = script.infer(line, column)
    except Exception:
        return {"locations": []}
    here = Path(script.path).resolve() if script.path else None
    out, sources, size = [], {}, 0
    for d in defs[:10]:
        if d.line is None or d.module_path is None:
            continue
        place = Path(d.module_path)
        loc = {"line": d.line, "column": d.column, "end_column": d.column + len(d.name), "name": d.name}
        if here is not None and place.resolve() == here:
            loc["here"] = True
        else:
            rel = _project_file(place, root)
            key = rel or str(place)
            loc["path" if rel else "library"] = key
            if not rel:
                loc["module"] = d.module_name
            if key not in sources and place.suffix in (".py", ".pyi") and size < MAX_SOURCES:
                try:
                    source = place.read_text(encoding="utf-8", errors="replace")
                except OSError:
                    source = None
                if source is not None and size + len(source) <= MAX_SOURCES:
                    sources[key] = source
                    size += len(source)
        if loc not in out:
            out.append(loc)
    return {"locations": out, "sources": sources}


def occurrences(script, text: str, line: int, column: int) -> dict:
    """Where the name under the cursor is used in this file (highlighted), and
    whether it can be renamed here (defined in this file, not an import)."""
    try:
        refs = script.get_references(line, column, scope="file", include_builtins=False)
        defs = script.goto(line, column)
    except Exception:
        return {"items": [], "renamable": False}
    here = str(Path(script.path).resolve()) if script.path else None
    items = []
    for r in refs:
        if r.line is None or (r.module_path is not None and here and str(Path(r.module_path).resolve()) != here):
            continue
        items.append({"line": r.line, "column": r.column, "length": len(r.name), "definition": r.is_definition()})
    renamable, why = bool(items) and bool(defs), ""
    for d in defs:
        if d.module_path is None or (here and str(Path(d.module_path).resolve()) != here):
            renamable, why = False, f"{d.name} is defined in another file, so it can only be renamed there."
            break
        code = (d.get_line_code() or "").strip()
        alias = re.search(rf"\bas\s+{re.escape(d.name)}\b", code)  # import numpy as np: np is this file's
        if not alias and (d.type == "module" or re.match(r"(from|import)\s", code)):
            renamable, why = False, f"{d.name} is imported: rename it where it is defined."
            break
    if not defs:
        why = "This isn't a name that can be renamed."
    return {"items": items, "renamable": renamable, "why": why}


# ------------------------------------------------------------------ problems

NOTEBOOK_NAMES = {"display", "get_ipython", "In", "Out", "exit", "quit"}
_HINTS = {"UnusedImport", "UnusedVariable", "UnusedAnnotation", "UnusedIndirectAssignment"}
_ERRORS = {"UndefinedLocal", "DuplicateArgument", "ReturnOutsideFunction", "YieldOutsideFunction",
           "ContinueOutsideLoop", "BreakOutsideLoop", "DefaultExceptNotLast", "TwoStarredExpressions",
           "TooManyExpressionsInStarredAssignment", "LateFutureImport", "FutureFeatureNotDefined",
           "InvalidPrintSyntax", "ImportStarNotPermitted"}
_NOT_IN_NOTEBOOKS = _HINTS | {"RedefinedWhileUnused", "ImportShadowedByLoopVar"}


def _without_magics(text: str) -> str:
    """A notebook's IPython lines (%magic, !shell, ?help) as `pass`, so the
    rest is checked as Python and the line numbers stay."""
    out = []
    for line in _lines(text):
        s = line.lstrip()
        if s.startswith(("%", "!")) or (s.endswith("?") and re.fullmatch(r"[\w.]+\?\??", s)):
            line = line[: len(line) - len(s)] + "pass"
        out.append(line)
    return "\n".join(out)


def _span(lines: list[str], line: int, column: int, name: str | None) -> tuple[int, int, int]:
    """Where to underline: the name from the message near (line, column), or the word there."""
    if name:
        for n in range(line, min(line + 20, len(lines)) + 1):
            m = re.compile(rf"(?<![\w.]){re.escape(name)}(?!\w)").search(lines[n - 1], column if n == line else 0)
            if m:
                return n, m.start(), m.end()
    text = lines[line - 1] if 1 <= line <= len(lines) else ""
    m = re.compile(r"\w+|\S").search(text, column)
    return line, column, (m.end() if m else column + 1)


def _message(m) -> tuple[str, str | None]:
    kind = type(m).__name__
    args = m.message_args
    if kind == "UndefinedName":
        return f'"{args[0]}" is not defined', args[0]
    if kind == "UnusedImport":
        shown = str(args[0])
        alias = shown.split(" as ")[-1].split(".")[-1] if " as " in shown else shown.split(".")[0]
        return f'"{shown}" is imported but not used', alias
    if kind == "UnusedVariable":
        return f'Local variable "{args[0]}" is assigned but never used', args[0]
    if kind == "RedefinedWhileUnused":
        return f'"{args[0]}" is defined again before line {args[1]}\'s one is used', args[0]
    text = m.message % args
    return text[:1].upper() + text[1:], (args[0] if args and isinstance(args[0], str) and args[0].isidentifier() else None)


def _imports(tree) -> list[tuple[int, int, str]]:
    found = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found += [(node.lineno, node.col_offset, a.name) for a in node.names]
        elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
            found.append((node.lineno, node.col_offset, node.module))
    return found


def problems(text: str, path: str = "", notebook: bool = False, script=None, first_line: int = 1) -> dict:
    """Problems as VS Code underlines them: syntax errors, names that aren't
    defined, imports that can't be found (with a script to look them up),
    unused imports and variables (faded), and pyflakes' other checks."""
    source = _without_magics(text) if notebook else text
    lines = _lines(source)
    found = []

    def add(line, column, end_line, end_column, message, severity, unnecessary=False):
        if line >= first_line:
            found.append({"line": line, "column": max(column, 0), "end_line": end_line, "end_column": max(end_column, column + 1),
                          "message": message, "severity": severity, **({"unnecessary": True} if unnecessary else {})})

    try:
        tree = ast.parse(source, filename=path or "<editor>")
    except SyntaxError as e:
        line = e.lineno or 1
        if line < first_line:  # an earlier notebook cell: check this one alone
            try:
                ast.parse("\n" * (first_line - 1) + "\n".join(lines[first_line - 1:]))
                return {"items": []}
            except SyntaxError as inner:
                e, line = inner, inner.lineno or first_line
        column = (e.offset or 1) - 1
        end_line = getattr(e, "end_lineno", None) or line
        end_column = (getattr(e, "end_offset", None) or 0) - 1
        if end_line == line and end_column <= column:
            end_column = column + 1
        message = e.msg[:1].upper() + e.msg[1:] if e.msg else "Invalid syntax"
        add(line, column, end_line, end_column, message, "error")
        return {"items": found}
    except (ValueError, RecursionError, MemoryError):
        return {"items": []}

    try:
        flakes = _flakes.Checker(tree, filename=path or "<editor>", builtins=NOTEBOOK_NAMES if notebook else None)
        messages = sorted(flakes.messages, key=lambda m: (m.lineno, m.col))
    except Exception:
        messages = []
    for m in messages:
        kind = type(m).__name__
        if notebook and kind in _NOT_IN_NOTEBOOKS:
            continue
        message, name = _message(m)
        line, start, end = _span(lines, m.lineno, m.col, name)
        severity = "hint" if kind in _HINTS else "error" if kind in _ERRORS else "warning"
        add(line, start, line, end, message, severity, unnecessary=kind in _HINTS)

    if script is not None:
        for line, column, module in _imports(tree):
            if line < first_line:
                continue
            at = _span(lines, line, column, module.split(".")[0])
            try:
                resolved = script.goto(at[0], at[1], follow_imports=True)
            except Exception:
                continue
            if not resolved:
                head = module.split(".")[0]
                add(at[0], at[1], at[0], at[1] + len(module) if lines[at[0] - 1][at[1]:].startswith(module) else at[2],
                    f'Import "{module}" could not be resolved' + ("" if head == module else f' ("{head}" isn\'t installed)'), "warning")
    found.sort(key=lambda p: (p["line"], p["column"]))
    return {"items": found[:500]}


# ------------------------------------------------------------------ one entry point


def answer(kind: str, script, request: dict, root=None, check_imports: bool = True, introspect=None) -> dict:
    """One request from the editor. `introspect(full_name)`: what the
    environment's Python says about an installed library's name (describe(),
    run there), or None."""
    _ctx.update(root=str(root) if root else None, introspect=introspect)
    try:
        return _answer(kind, script, request, root, check_imports)
    finally:
        _ctx.update(root=None, introspect=None)


def _answer(kind: str, script, request: dict, root, check_imports: bool) -> dict:
    text = request.get("text") or ""
    line = int(request.get("line") or 1)
    column = int(request.get("column") or 0)
    if kind == "complete":
        return complete(script, text, line, column)
    if kind == "detail":
        return detail(script, text, line, column, str(request.get("name") or ""))
    if kind == "signatures":
        return signatures(script, text, line, column)
    if kind == "hover":
        return {"hover": hover(script, text, line, column)}
    if kind == "definition":
        return definition(script, text, line, column, root)
    if kind == "occurrences":
        return occurrences(script, text, line, column)
    if kind == "problems":
        path = str(request.get("path") or "")
        return problems(text, path, path.endswith(".ipynb"), script if check_imports else None,
                        int(request.get("first_line") or 1))
    raise ValueError(f"unknown request: {kind}")


KINDS = ("complete", "detail", "signatures", "hover", "definition", "occurrences", "problems")


# ------------------------------------------------------------------ asking the environment's Python

# Run inside the environment's Python (a helper process on the desktop, the
# same Python on iPad): describe(full_name, root) imports the installed
# library the name belongs to and reports its documentation and signature.
# A module inside the project folder is never imported (its code would run).
INTROSPECT = r'''
import importlib, importlib.util, inspect, os


def _own(real, root):
    # In the project folder, and not an installed package of an environment
    # kept there (.venv, a conda env): the project's own code.
    if not root or not (real == root or real.startswith(root + os.sep)):
        return False
    folders = os.path.relpath(real, root).split(os.sep)[:-1]
    if {"site-packages", "dist-packages"} & set(folders):
        return False
    here = root
    for folder in folders:
        here = os.path.join(here, folder)
        if os.path.isfile(os.path.join(here, "pyvenv.cfg")) or os.path.isdir(os.path.join(here, "conda-meta")):
            return False
    return True


def _outside(spec, root):
    places = ([spec.origin] if spec.origin else []) + list(spec.submodule_search_locations or [])
    return not any(_own(os.path.realpath(place), root) for place in places)


def _param_text(p):
    ann = p.annotation
    ann = "" if ann is p.empty else (ann if isinstance(ann, str) else inspect.formatannotation(ann))
    text = ("*" if p.kind == p.VAR_POSITIONAL else "**" if p.kind == p.VAR_KEYWORD else "") + p.name
    if ann:
        text += ": " + ann
    if p.default is not p.empty:
        shown = repr(p.default)
        text += (" = " if ann else "=") + (shown if len(shown) <= 60 else shown[:57] + "...")
    return text


def describe(full_name, root=None):
    root = os.path.realpath(root) if root else None
    parts = full_name.split(".")
    try:
        top = importlib.util.find_spec(parts[0])
    except (ImportError, ValueError):
        return None
    if top is None or not _outside(top, root):
        return None
    for n in range(len(parts), 0, -1):
        try:
            obj = importlib.import_module(".".join(parts[:n]))
        except Exception:
            continue
        parent = None
        try:
            for part in parts[n:]:
                parent, obj = obj, getattr(obj, part)
        except Exception:
            return None
        break
    else:
        return None
    out = {"doc": inspect.getdoc(obj) or ""}
    try:
        sig = inspect.signature(obj)
    except (TypeError, ValueError):
        return out
    params = list(sig.parameters.values())
    if (params and inspect.isclass(parent) and inspect.isfunction(obj)
            and not isinstance(inspect.getattr_static(parent, parts[-1], None), (staticmethod, classmethod))):
        params = params[1:]  # self
    out["params"] = [{"name": p.name, "kind": p.kind.name, "text": _param_text(p)} for p in params]
    ret = sig.return_annotation
    if ret is not sig.empty:
        out["returns"] = ret if isinstance(ret, str) else inspect.formatannotation(ret)
    return out
'''


def introspector_here(root=None):
    """describe() in this Python (iPad: the packages are loaded here)."""
    space: dict = {}
    exec(INTROSPECT, space)
    describe = space["describe"]
    cache: dict = {}

    def ask(full_name: str):
        if full_name not in cache:
            try:
                cache[full_name] = describe(full_name, root)
            except BaseException:
                cache[full_name] = None
        return cache[full_name]

    return ask
