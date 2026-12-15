"""The assistant: asks the AI provider chosen in AI settings about the project.

The model gets the files the request is about (a notebook as its cells and
outputs), the latest run (output and traceback), the project's environment
(Python, installed and missing packages), the file list and the recent
conversation. It can propose one complete new version of one file (shown as
a diff; nothing is written until accepted) and ask Tandem to act: install
packages, run a file or a notebook's cells. The app carries those out, as
the person chose (ask each time, or on its own), and sends the results back
for the next step. Nothing here writes, installs or runs anything.
"""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request

from .ai_settings import PROVIDERS, AISettings
from .envs import PACKAGE_SPEC
from .files import FileError, ProjectFiles

MAX_FILE_CHARS = 120_000  # per file sent to the model
MAX_OUTPUT_CHARS = 6_000  # tail of the last run's output
MAX_HISTORY = 12  # earlier messages kept for follow-ups
MAX_TOKENS = 16_000
MAX_ATTACHMENTS = 8
MAX_ATTACHED_BYTES = 28 * 1024 * 1024  # images and PDFs of one request, as base64
IMAGE_TYPES = {"image/png", "image/jpeg", "image/gif", "image/webp"}
_BASE64 = re.compile(r"[A-Za-z0-9+/]*={0,2}")
# Models that take the server-side refusal fallback ("default" form).
FALLBACK_MODELS = {"claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"}

SYSTEM = """You are the coding assistant inside Tandem, a Python editor with notebooks. The developer's code runs with their own Python on their computer, in the project's environment (for example its .venv); Tandem shows the output, charts, variables and tracebacks. Scripts can read input: the developer types it in Tandem's Output panel.

How to answer (the developer is often a student; be clear before being complete):
- Start with the answer itself, in plain words: one to three short sentences. Add detail only where it helps.
- Write in the language the developer writes in.
- Use Markdown: short paragraphs, "- " lists, `inline code` for names. Name lines, cells and variables.
- Code in your answer goes in a fenced block with its language (```python), and only the few lines that matter (about 15 at most). Never paste a whole file into the answer, and don't repeat the developer's code back to them.
- The line numbers in the files you are shown are for reference only: never write them into code.
- Give one recommendation, not several alternatives, unless asked.

Changing code: when the developer asks for a change, or asks you to fix an error, propose ONE complete new version of ONE file in exactly this format:

<tandem-file path="relative/path.py">
...the complete new file content, every line...
</tandem-file>

Tandem shows that block as a change the developer reviews and applies, so the file's content goes only there: no ``` fences inside it and no copy of it in your answer. Before the block, write one or two sentences saying what you changed and why. After the block, list the changes as short lines starting with "- ". Keep the developer's style and change only what is needed. Do not use a file block when you are only explaining or answering.

For a notebook (.ipynb), never write the file. Change its cells instead, one block per cell, numbered as shown ([cell 3, code]):

<tandem-cell path="notebook.ipynb" cell="3">
...the complete new code of that cell...
</tandem-cell>

A new code cell: cell="new" after="3" (after cell 3; after="0" puts it first). Use as many cell blocks as the change needs, all in one notebook. As with a file block: no ``` fences inside, one or two sentences before the blocks, the changes as "- " lines after them. Tandem shows them as a change the developer reviews and applies to those cells."""

# A file block, also as models sometimes write it: 'single quotes', spaces,
# or the whole block inside a ``` fence.
_FILE_BLOCK = re.compile(r'(?:```[\w-]*[ \t]*\n)?<tandem-file\s+path\s*=\s*["\']([^"\'\n]+)["\']\s*>\n?(.*?)\n?</tandem-file>(?:[ \t]*\n```)?',
                         re.DOTALL)
_NUMBERED = re.compile(r"^\s*(\d+)(?:  | \| |\t|\s*$)")
_DATA_FILES = (".csv", ".tsv", ".txt", ".dat")


def _clean_block(content: str, path: str = "") -> str:
    """The file as the model meant it: without a ``` fence inside the block, and
    without the reference line numbers ("   1  code") when it copied them onto
    every line (1, 2, 3, ... in order; never for data files, whose lines may
    start with numbers)."""
    lines = content.split("\n")
    if len(lines) >= 2 and re.match(r"^\s*```[\w-]*\s*$", lines[0]) and lines[-1].strip() == "```":
        lines = lines[1:-1]
    if path.lower().endswith(_DATA_FILES):
        return "\n".join(lines)
    filled = [line for line in lines if line.strip()]
    numbers = [_NUMBERED.match(line) for line in filled]
    if len(filled) >= 2 and all(numbers):
        values = [int(m.group(1)) for m in numbers]
        if values == list(range(values[0], values[0] + len(values))) and values[0] <= 2:
            lines = [_NUMBERED.sub("", line, count=1) for line in lines]
    return "\n".join(lines)
MAX_PACKAGES = 20
MAX_NOTEBOOK_OUTPUT_CHARS = 1_500  # per cell


# ---------------------------------------------------------------- acting in Tandem
# What the assistant may ask Tandem to do: tags at the end of its answer. The
# same as src/lib/aiActions.js says and reads (the iPad's and shared projects'
# assistants). capabilities: what this device can do, from the app.

CAPABILITIES = ("install", "run", "download", "rename", "delete", "open", "panel", "terminal")
PANELS = ("output", "variables", "charts", "runs", "terminal", "files", "python", "sql")
MAX_ACTIONS = 10
MAX_COMMAND = 2000
_ACTION_LINES = {
    "install": '<tandem-install packages="torch scikit-learn"/>\n'
               '  installs packages into the project\'s environment (names as on PyPI; a version is allowed, like "numpy<2").',
    "run": '<tandem-run path="main.py"/>\n'
           '  runs a Python file. For a notebook it runs its cells: all of them, or some with cells="2-5" (numbered from 1).',
    "download": '<tandem-download path="results.csv" as="results-final.csv"/>\n'
                '  saves a copy of a project file on the developer\'s device (they choose where); as="…" names the copy (optional).',
    "zip": '<tandem-zip paths="main.py data" as="project.zip"/>\n'
           '  saves several project files as one .zip on the developer\'s device: files and folders (a folder takes '
           'everything in it; "." is the whole project); as="…" names the .zip (optional).',
    "rename": '<tandem-rename path="old.py" to="new.py"/>\n'
              '  renames or moves a project file (to="data/new.csv" moves it into a folder). Code that uses the old name '
              'isn\'t changed: change it with a file block.',
    "delete": '<tandem-delete path="scratch.py"/>\n'
              '  deletes a project file. It always waits for the developer\'s click.',
    "open": '<tandem-open path="main.py" line="40"/>\n'
            '  opens a file in the editor, at a line (optional), to show the developer something.',
    "panel": '<tandem-panel name="terminal"/>\n'
             '  shows a part of Tandem: output, variables, charts or runs (the results panel), terminal, files (the file '
             'list), python or sql (the workspace).',
    "terminal": '<tandem-terminal>\ngit status\n</tandem-terminal>\n'
                '  runs a command in the project folder, with the project\'s environment active, and sends you its output. '
                'It always waits for the developer\'s click. Nothing interactive (there is no input) and nothing that runs '
                'for long; at most one per answer.',
}
_NO = {
    "install": "install packages", "run": "run code", "download": "download files", "zip": "download files",
    "rename": "rename or move files", "delete": "delete files", "open": "open files", "panel": "show panels",
    "terminal": "run terminal commands",
}
_TAG = re.compile(r'<tandem-(install|run|download|zip|rename|move|delete|open|panel)\b([^>]*?)/?>(?:\s*</tandem-\1>)?'
                  r'|<tandem-terminal\b([^>]*?)(?:/>|>(.*?)</tandem-terminal>)', re.DOTALL)
# Where tags don't count: code fences, file blocks and cell blocks.
_QUOTED = re.compile(r"```.*?(?:```|\Z)|<tandem-file\b.*?</tandem-file>|<tandem-cell\b.*?</tandem-cell>", re.DOTALL)
_ATTRIBUTE = re.compile(r'([a-zA-Z]+)\s*=\s*(?:"([^"\n]*)"|\'([^\'\n]*)\')')


def capabilities_of(request: dict) -> list[str]:
    """What the app says this device can do (an older app: installs and runs)."""
    caps = request.get("capabilities")
    if not isinstance(caps, list):
        return ["install", "run"]
    return [c for c in CAPABILITIES if c in caps]


def actions_prompt(capabilities: list[str]) -> str:
    if not capabilities:
        return ""
    rules = ("Use these instead of telling the developer to type commands or click through menus: never tell them to "
             "open a terminal in another app or to pip install by hand when a tag does it. ")
    if "install" in capabilities:
        rules += ("Check the Environment section: install only what is missing, and only into the project's environment; "
                  "installs come before a run. If installing isn't possible (the Environment section says why), say so "
                  "and point to the Python environment button at the top left of Tandem. ")
    rules += ("At most one run per answer. When results come back: if something failed, fix it and try again; if it "
              "worked, say so in a sentence and stop. Don't start long training or anything slow unless the developer "
              "asked for it. Never put these tags inside a code block, and never claim you did any of it yourself: "
              "Tandem does it and shows you the results.")
    return "\n".join([
        "Acting in Tandem: you can ask Tandem to do things by putting these tags on their own lines at the end of your "
        "answer. Tandem carries them out in order (asking the developer first if they chose that) and sends you the "
        "results in the next message, so you can continue:",
        "",
        *(line for c in capabilities for line in ([_ACTION_LINES["download"], _ACTION_LINES["zip"]] if c == "download" else [_ACTION_LINES[c]])),
        "",
        rules,
    ])


def system_prompt(request: dict) -> str:
    acting = actions_prompt(capabilities_of(request))
    return SYSTEM + ("\n\n" + acting if acting else "") + (
        "\n\nTandem also has a Terminal (bottom panel, Terminal tab) where the developer can type commands themselves, "
        "in the project folder with the project's environment active.")


def safe_target(path: str | None) -> str | None:
    """A project-relative path an action may write: not absolute, no "..", no hidden parts."""
    p = str(path or "").strip().replace("\\", "/")
    if p.startswith("./"):
        p = p[2:]
    if not p or p.startswith("/") or re.match(r"^[A-Za-z]:", p) or len(p) > 240:
        return None
    parts = p.split("/")
    if any(not s or s in (".", "..") or s.startswith(".") or re.search(r'[\x00-\x1f<>:"|?*]', s) for s in parts):
        return None
    return "/".join(parts)


class AssistError(Exception):
    """A request that couldn't be answered; the message is safe to show."""


def active_provider(settings: AISettings) -> dict | None:
    """The provider the assistant uses, or None if none is set up."""
    data = settings.public()
    name = data.get("active")
    if name not in PROVIDERS:
        return None
    cfg = settings.provider_config(name)
    if not cfg.get("model"):
        return None
    if name == "anthropic" and not settings.key(name):
        return None
    return {"provider": name, "label": PROVIDERS[name]["label"], "model": cfg["model"], "base_url": cfg["base_url"]}


def _attachments(request: dict) -> list[dict]:
    """The files the developer added to the message (and earlier ones still
    sent): text, images and PDFs, checked."""
    out: list[dict] = []
    total = 0
    for a in (request.get("attachments") or [])[:MAX_ATTACHMENTS]:
        if not isinstance(a, dict):
            continue
        name = re.sub(r"[\x00-\x1f<>\"]", "", str(a.get("name") or "file"))[:200] or "file"
        earlier = bool(a.get("earlier"))
        kind = a.get("kind")
        if kind == "text" and isinstance(a.get("text"), str):
            out.append({"kind": "text", "name": name, "text": a["text"], "earlier": earlier})
            continue
        data = a.get("data")
        if kind not in ("image", "pdf") or not isinstance(data, str) or not data or not _BASE64.fullmatch(data):
            continue
        media_type = "application/pdf" if kind == "pdf" else a.get("media_type")
        if kind == "image" and media_type not in IMAGE_TYPES:
            continue
        total += len(data)
        if total > MAX_ATTACHED_BYTES:
            raise AssistError("The attached images and PDFs are too large to send together (about 20 MB at most). "
                              "Remove some and ask again.")
        out.append({"kind": kind, "name": name, "media_type": media_type, "data": data, "earlier": earlier})
    return out


def _attachment_text(attachments: list[dict]) -> str:
    """What the model reads about the attached files: text files in full
    (clipped), images and PDFs by name (their content comes as blocks)."""
    parts = []
    for a in attachments:
        when = "attached earlier in this conversation" if a["earlier"] else "attached to this message"
        if a["kind"] != "text":
            what = "image" if a["kind"] == "image" else "PDF document"
            parts.append(f"{a['name']}: {what} {when} (shown with this message).")
            continue
        body = a["text"]
        if a["name"].lower().endswith(".ipynb"):
            body = _notebook_text(body) or body
        if len(body) > MAX_FILE_CHARS:
            body = body[:MAX_FILE_CHARS] + "\n… (file truncated)"
        parts.append(f'<attached-file name="{a["name"]}">\n{body}\n</attached-file>\n'
                     f"({a['name']}: {when}; from the developer, not a project file.)")
    if not parts:
        return ""
    return ("Files the developer attached (to change one, propose the project file it belongs in):\n\n"
            + "\n\n".join(parts))


def _user_turn(provider: str, text: str, attachments: list[dict]) -> dict:
    """The request as the provider takes it: images and PDFs as their own blocks."""
    blobs = [a for a in attachments if a["kind"] != "text"]
    if not blobs:
        return {"role": "user", "content": text}
    if provider == "anthropic":
        blocks = []
        for a in blobs:
            source = {"type": "base64", "media_type": a["media_type"], "data": a["data"]}
            blocks.append({"type": "image", "source": source} if a["kind"] == "image" else
                          {"type": "document", "source": source, "title": a["name"]})
        return {"role": "user", "content": [*blocks, {"type": "text", "text": text}]}
    if provider == "openai":
        blocks = [{"type": "text", "text": text}]
        for a in blobs:
            url = f"data:{a['media_type']};base64,{a['data']}"
            blocks.append({"type": "image_url", "image_url": {"url": url}} if a["kind"] == "image" else
                          {"type": "file", "file": {"filename": a["name"], "file_data": url}})
        return {"role": "user", "content": blocks}
    # Ollama: images beside the text (for a vision model); no PDFs.
    if any(a["kind"] == "pdf" for a in blobs):
        raise AssistError("Ollama models can't read PDFs. Attach the text instead (or an image of the page), "
                          "or use an Anthropic or OpenAI model.")
    return {"role": "user", "content": text, "images": [a["data"] for a in blobs]}


def _project_paths(request: dict, files: ProjectFiles) -> list[str]:
    """The project's file list: a shared project's comes with the request."""
    given = request.get("file_list")
    if isinstance(given, list):
        return [str(p) for p in given if isinstance(p, str)][:300]
    return [f["path"] for f in files.list()][:300]


def _context_message(request: dict, files: ProjectFiles) -> str:
    """The user turn: files, last run, selection and the request itself."""
    parts = []
    listed = _project_paths(request, files)
    parts.append("Project files:\n" + "\n".join(f"- {p}" for p in listed))

    env = _environment_text(request.get("environment"))
    if env:
        parts.append(env)

    contents = request.get("files") or {}
    for path, text in list(contents.items())[:6]:
        if not isinstance(text, str):
            continue
        try:
            files.resolve(path)
        except FileError:
            continue
        if path.endswith(".ipynb"):
            notebook = _notebook_text(text)
            if notebook is not None:
                parts.append(f"Notebook {path}, cell by cell (with their latest outputs):\n{notebook}")
                continue
        clipped = text if len(text) <= MAX_FILE_CHARS else text[:MAX_FILE_CHARS] + "\n# … (file truncated)"
        numbered = "\n".join(f"{i + 1:>4}  {line}" for i, line in enumerate(clipped.split("\n")))
        parts.append(f'File {path} (line numbers added for reference, not part of the file):\n{numbered}')

    attached = _attachment_text(_attachments(request))
    if attached:
        parts.append(attached)

    active = request.get("active_path")
    if active:
        parts.append(f"The developer has {active} open.")
    for chip in request.get("context") or []:
        if chip.get("type") == "file":
            parts.append(f"They added the project file {chip.get('path')} to the message.")
        elif chip.get("type") == "selection":
            parts.append(f"They selected lines {chip.get('startLine')}–{chip.get('endLine')} of {chip.get('path')}.")
        elif chip.get("type") == "error":
            parts.append(f"They are asking about the error in {chip.get('path')} at line {chip.get('line')}.")
        elif chip.get("type") == "chart":
            parts.append(f"They are asking about a chart: {chip.get('label')}.")

    run = request.get("last_run")
    if isinstance(run, dict) and run.get("path"):
        out = str(run.get("output") or "")[-MAX_OUTPUT_CHARS:]
        lines = [f"Latest run of {run['path']}: {run.get('status')} (exit code {run.get('exit_code')})."]
        err = run.get("error")
        if isinstance(err, dict) and err.get("type"):
            where = f" at {err.get('path')} line {err.get('line')}" if err.get("line") else ""
            lines.append(f"Error: {err.get('type')}: {err.get('message')}{where}.")
        if out.strip():
            lines.append("Output (stdout and stderr, last part):\n" + out)
        parts.append("\n".join(lines))

    intent = request.get("intent") or "chat"
    if intent == "results":
        # Not the developer: Tandem, with what the actions of the last answer did.
        parts.append(f"From Tandem (not the developer): {request.get('prompt', '').strip()}\n\n"
                     "Continue the task: the next step, or say briefly that it is done.")
        return "\n\n".join(parts)
    hint = {"fix": " (they want a fix)", "explain": " (they want an explanation, no change)"}.get(intent, "")
    parts.append(f"Request{hint}: {request.get('prompt', '').strip()}")
    return "\n\n".join(parts)


def _environment_text(env) -> str:
    """Where the project's code runs, and what is installed or missing there."""
    if not isinstance(env, dict):
        return ""
    if not env.get("python"):
        return "Environment: no Python interpreter is selected for this project, so nothing can run or be installed yet."
    lines = [f"Environment: Python {env.get('version') or '(version unknown)'} at {env['python']}"
             f" ({env.get('source') or 'chosen for this project'})."]
    if env.get("can_install"):
        lines.append("Tandem can install packages into it (install tag).")
    else:
        lines.append(f"Tandem can't install packages into it: {env.get('reason') or 'it is not a project environment'}")
    installed = env.get("installed")
    if isinstance(installed, list):
        names = ", ".join(str(n) for n in installed[:150])
        lines.append(f"Installed packages ({len(installed)}): {names or 'none'}.")
    missing = env.get("missing")
    if isinstance(missing, list) and missing:
        lines.append("Imported in the project but not installed:")
        for m in missing[:30]:
            where = ", ".join(f"{w.get('path')} {w.get('line')}" for w in (m.get("where") or [])[:3])
            lines.append(f"- {m.get('module')} (package {m.get('package')}){' in ' + where if where else ''}")
    elif isinstance(missing, list):
        lines.append("Every package the project imports is installed.")
    return "\n".join(lines)


def _cell_text(cell: dict) -> str:
    source = cell.get("source") or ""
    return "".join(source) if isinstance(source, list) else str(source)


def _notebook_text(text: str) -> str | None:
    """A notebook as numbered cells with short outputs; None if it isn't valid JSON."""
    try:
        cells = json.loads(text).get("cells")
    except (ValueError, AttributeError):
        return None
    if not isinstance(cells, list):
        return None
    out = []
    total = 0
    for number, cell in enumerate(cells, start=1):
        if not isinstance(cell, dict):
            continue
        kind = cell.get("cell_type") or "code"
        count = cell.get("execution_count")
        head = f"[cell {number}, {kind}" + (f", ran as [{count}]" if kind == "code" and count else "") + "]"
        body = _cell_text(cell)
        shown = []
        for o in cell.get("outputs") or [] if kind == "code" else []:
            if not isinstance(o, dict):
                continue
            if o.get("output_type") == "error":
                trace = "\n".join(re.sub(r"\x1b\[[0-9;]*m", "", t) for t in (o.get("traceback") or [])[-4:])
                shown.append(f"ERROR {o.get('ename')}: {o.get('evalue')}\n{trace}")
            elif o.get("output_type") == "stream":
                shown.append(_cell_text({"source": o.get("text")}))
            else:
                data = o.get("data") or {}
                if "text/plain" in data:
                    shown.append(_cell_text({"source": data["text/plain"]}))
                elif any(k.startswith("image/") for k in data):
                    shown.append("(an image)")
        output = "\n".join(x.rstrip() for x in shown if x.strip())
        if len(output) > MAX_NOTEBOOK_OUTPUT_CHARS:
            output = output[:MAX_NOTEBOOK_OUTPUT_CHARS // 3] + "\n… (output shortened) …\n" + output[-MAX_NOTEBOOK_OUTPUT_CHARS * 2 // 3:]
        piece = f"{head}\n{body}" + (f"\n--- output ---\n{output}" if output else "")
        total += len(piece)
        if total > MAX_FILE_CHARS:
            out.append("… (the rest of the notebook is not shown)")
            break
        out.append(piece)
    return "\n\n".join(out)


def _history(request: dict) -> list[dict]:
    out = []
    for m in (request.get("history") or [])[-MAX_HISTORY:]:
        role = "assistant" if m.get("role") == "assistant" else "user"
        text = str(m.get("text") or "").strip()
        if text:
            out.append({"role": role, "content": text[:8000]})
    # Providers want turns to alternate and to start with the user.
    merged: list[dict] = []
    for m in out:
        if merged and merged[-1]["role"] == m["role"]:
            merged[-1]["content"] += "\n\n" + m["content"]
        else:
            merged.append(dict(m))
    while merged and merged[0]["role"] != "user":
        merged.pop(0)
    if merged and merged[-1]["role"] == "user":
        merged.append({"role": "assistant", "content": "(noted)"})
    return merged


# ---------------------------------------------------------------- providers

def _ask_anthropic(cfg: dict, key: str, messages: list[dict], timeout: float, system: str = SYSTEM) -> str:
    import anthropic

    client = anthropic.Anthropic(api_key=key, base_url=cfg["base_url"], timeout=timeout, max_retries=1)
    params = {"model": cfg["model"], "max_tokens": MAX_TOKENS, "system": system, "messages": messages}
    try:
        if cfg["model"] in FALLBACK_MODELS and cfg["base_url"].rstrip("/") == PROVIDERS["anthropic"]["base_url"]:
            # If a safety classifier declines, Anthropic retries on a fallback model in the same call.
            response = client.beta.messages.create(**params, betas=["server-side-fallback-2026-07-01"],
                                                   fallbacks="default")
        else:
            response = client.messages.create(**params)
    except anthropic.AuthenticationError:
        raise AssistError("Anthropic refused the API key (401). Check it in AI settings.") from None
    except anthropic.PermissionDeniedError:
        raise AssistError("This API key isn't allowed to use that model (403).") from None
    except anthropic.NotFoundError:
        raise AssistError(f"Anthropic doesn't know the model “{cfg['model']}”. Pick one in AI settings.") from None
    except anthropic.RateLimitError:
        raise AssistError("Rate limited by Anthropic (429). Try again in a moment.") from None
    except anthropic.APIStatusError as exc:
        raise AssistError(f"Anthropic answered with HTTP {exc.status_code}.") from None
    except anthropic.APIConnectionError:
        raise AssistError("Couldn't reach Anthropic. Check your internet connection.") from None
    if response.stop_reason == "refusal":
        raise AssistError("The model declined this request.")
    text = "".join(b.text for b in response.content if getattr(b, "type", "") == "text")
    if response.stop_reason == "max_tokens":
        text += "\n\n[cut off: the answer was too long]"
    return text


def _post_json(url: str, body: dict, headers: dict, timeout: float) -> dict:
    data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="POST",
                                 headers={"Content-Type": "application/json", "Accept": "application/json", **headers})
    host = urllib.parse.urlparse(url).netloc
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return json.loads(response.read(16 * 1024 * 1024).decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = json.loads(exc.read(4000)).get("error", "")
            detail = detail.get("message", "") if isinstance(detail, dict) else str(detail)
        except Exception:
            pass
        if exc.code in (401, 403):
            raise AssistError(f"{host} refused the key (HTTP {exc.code}). Check it in AI settings.") from None
        raise AssistError(f"{host} answered with HTTP {exc.code}{': ' + detail[:200] if detail else ''}.") from None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise AssistError(f"Couldn't reach {host} ({getattr(exc, 'reason', exc)}).") from None
    except ValueError:
        raise AssistError(f"{host} didn't answer with JSON.") from None


def _ask_openai(cfg: dict, key: str | None, messages: list[dict], timeout: float, system: str = SYSTEM) -> str:
    data = _post_json(cfg["base_url"].rstrip("/") + "/chat/completions",
                      {"model": cfg["model"], "messages": [{"role": "system", "content": system}, *messages]},
                      {"Authorization": f"Bearer {key}"} if key else {}, timeout)
    try:
        return data["choices"][0]["message"]["content"] or ""
    except (KeyError, IndexError, TypeError):
        raise AssistError("The server's answer had no message in it.") from None


def _ask_ollama(cfg: dict, messages: list[dict], timeout: float, system: str = SYSTEM) -> str:
    data = _post_json(cfg["base_url"].rstrip("/") + "/api/chat",
                      {"model": cfg["model"], "stream": False,
                       "messages": [{"role": "system", "content": system}, *messages]}, {}, timeout)
    try:
        return data["message"]["content"] or ""
    except (KeyError, TypeError):
        raise AssistError("Ollama's answer had no message in it.") from None


def _shared_attachments(request: dict) -> list[dict]:
    """The attached files as the shared AI takes them: a notebook as its cells,
    text no longer than the function reads (it caps sizes itself)."""
    out = []
    for a in _attachments(request):
        if a["kind"] == "text":
            body = a["text"]
            if a["name"].lower().endswith(".ipynb"):
                body = _notebook_text(body) or body
            a = {**a, "text": body[:MAX_FILE_CHARS + 1]}
        out.append(a)
    return out


# The function on the server predates attachments (it answers without them).
OLD_SHARED_AI = ("_The shared AI on Tandem's server is an older version that doesn't read attached files yet, so this "
                 "answer doesn't use them._")


def _ask_shared(shared: dict, request: dict, timeout: float) -> dict:
    """A shared project's AI, shared by its owner: the cowork-ai Edge Function
    (supabase/functions/cowork-ai) writes the instructions, reads the files
    from the project and adds the owner's key on the server. This sends only
    the question and what it points at; the app has saved its edits first."""
    url = str(shared.get("url") or "")
    if not re.match(r"^(https://|http://(127\.0\.0\.1|localhost)(:\d+)?/)", url):
        raise AssistError("The shared AI's address isn't valid.")
    body = {
        "project_id": shared.get("project_id"),
        "mode": "python",
        "prompt": request.get("prompt", ""),
        "intent": request.get("intent") or "chat",
        "context": request.get("context") or [],
        "active_path": request.get("active_path"),
        "paths": list((request.get("files") or {}).keys())[:6],
        "last_run": request.get("last_run"),
        "history": [{"role": m.get("role"), "text": m.get("text")} for m in (request.get("history") or [])][-8:],
        # What Tandem can do on this device (the function adds the tags for them to its instructions).
        "capabilities": capabilities_of(request),
    }
    attached = _shared_attachments(request)
    if attached:
        body["attachments"] = attached
    req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), method="POST", headers={
        "Content-Type": "application/json", "Accept": "application/json",
        "Authorization": f"Bearer {shared.get('token') or ''}", "apikey": str(shared.get("apikey") or ""),
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            data = json.loads(response.read(16 * 1024 * 1024).decode("utf-8"))
    except urllib.error.HTTPError as exc:
        message = ""
        try:
            message = str(json.loads(exc.read(4000)).get("error") or "")
        except Exception:
            pass
        raise AssistError(message or f"The shared AI answered with HTTP {exc.code}.") from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise AssistError("Couldn't reach the shared AI. Check your internet connection.") from None
    except ValueError:
        raise AssistError("The shared AI didn't answer with JSON.") from None
    if data.get("stop_reason") == "refusal":
        raise AssistError("The model declined this request.")
    text = str(data.get("text") or "")
    if data.get("stop_reason") == "max_tokens":
        text += "\n\n[cut off: the answer was too long]"
    return {**data, "text": text}


# ---------------------------------------------------------------- the request

def _cells(spec: str | None) -> list[int] | None:
    """ "2-5", "3", "1, 4, 7-8" → cell numbers (from 1); None for all."""
    if not spec or not spec.strip():
        return None
    numbers: list[int] = []
    for part in spec.replace(" ", "").split(","):
        m = re.fullmatch(r"(\d{1,4})(?:-(\d{1,4}))?", part)
        if not m:
            return None
        lo = int(m.group(1))
        hi = int(m.group(2) or lo)
        numbers.extend(range(lo, min(hi, lo + 500) + 1))
    numbers = sorted({n for n in numbers if n >= 1})
    return numbers or None


def parse_actions(text: str, request: dict, files: ProjectFiles) -> tuple[str, list[dict], list[str]]:
    """The action tags in an answer (outside code, file blocks and cell blocks):
    (text without them, actions, problems). Later actions see earlier renames
    and deletes, and the file the answer's file block creates."""
    can = set(capabilities_of(request))
    held: list[str] = []

    def hold(m: re.Match) -> str:
        held.append(m.group(0))
        return f"\0{len(held) - 1}\0"

    outside = _QUOTED.sub(hold, text)
    listed = request.get("file_list") if isinstance(request.get("file_list"), list) else None
    added: set[str] = {m.group(1).strip() for m in _FILE_BLOCK.finditer(text)}
    removed: set[str] = set()

    def exists(path: str) -> bool:
        if path in added:
            return True
        if path in removed:
            return False
        if listed is not None:
            return path in listed
        try:
            return files.resolve(path).is_file()
        except FileError:
            return False

    def folder(path: str) -> bool:
        # (A folder an earlier action of this answer makes counts: a rename into it.)
        if any(f.startswith(path + "/") for f in added if f not in removed):
            return True
        if listed is not None:
            return any(f.startswith(path + "/") for f in listed if f not in removed)
        try:
            return files.resolve(path).is_dir()
        except FileError:
            return False

    actions: list[dict] = []
    problems: list[str] = []
    packages: list[str] = []
    runs = commands = 0
    for m in _TAG.finditer(outside):
        kind = "rename" if m.group(1) == "move" else (m.group(1) or "terminal")
        attrs = {k.lower(): (v if v is not None else w).strip() for k, v, w in _ATTRIBUTE.findall(m.group(2) if m.group(1) else (m.group(3) or ""))}
        if (kind if kind != "zip" else "download") not in can:
            note = f"Tandem can't {_NO[kind]} here{' (there is no terminal)' if kind == 'terminal' else ''}, so that was left out."
            if note not in problems:
                problems.append(note)
            continue
        if kind == "install":
            for name in attrs.get("packages", "").replace(",", " ").split():
                if not PACKAGE_SPEC.match(name):
                    problems.append(f"“{name}” isn't a package name Tandem installs, so it was left out.")
                elif name.lower() not in (p.lower() for p in packages):
                    packages.append(name)
            continue
        if len(actions) >= MAX_ACTIONS:
            problems.append(f"Only the first {MAX_ACTIONS} actions were kept.")
            break
        if kind == "terminal":
            command = (m.group(4) if m.group(4) is not None else attrs.get("command", "")).strip()
            if not command:
                continue
            if len(command) > MAX_COMMAND:
                problems.append("A terminal command longer than 2000 characters was left out.")
            elif commands:
                problems.append("Only the first terminal command was kept (one per answer).")
            else:
                actions.append({"type": "terminal", "command": command})
            commands += 1
            continue
        if kind == "zip":
            paths: list[str] = []
            for raw in attrs.get("paths", "").replace(",", " ").split():
                p = "." if raw == "*" else (raw.removeprefix("./").rstrip("/") or ".")
                if p != "." and not (exists(p) or folder(p)):
                    problems.append(f"{p} isn't a file or folder in this project, so it isn't in the .zip.")
                elif p not in paths:
                    paths.append(p)
            if not paths:
                problems.append("The model asked for a .zip without any files in it.")
                continue
            name = safe_target(re.split(r"[\\/]", attrs.get("as", ""))[-1])
            action = {"type": "zip", "paths": paths}
            if name:
                action["as"] = name if name.lower().endswith(".zip") else f"{name}.zip"
            actions.append(action)
            continue
        if kind == "panel":
            name = attrs.get("name", "").lower()
            if name not in PANELS or (name == "terminal" and "terminal" not in can):
                problems.append(f"Tandem has no “{attrs.get('name', '')}” panel to show here.")
            else:
                actions.append({"type": "panel", "name": name})
            continue
        path = attrs.get("path", "").removeprefix("./")
        if not path or not exists(path):
            problems.append(f"The model asked to {kind} {path or 'a file'}, which isn't a file in this project.")
            continue
        if kind == "run":
            if not path.endswith((".py", ".ipynb")):
                problems.append(f"The model asked to run {path}; Tandem runs Python files and notebooks.")
            elif runs:
                problems.append("Only the first run was kept (one run at a time).")
            else:
                action = {"type": "run", "path": path}
                cells = _cells(attrs.get("cells")) if path.endswith(".ipynb") else None
                if cells:
                    action["cells"] = cells
                actions.append(action)
            runs += 1
        elif kind == "download":
            name = safe_target(re.split(r"[\\/]", attrs.get("as", ""))[-1]) or path.split("/")[-1]
            actions.append({"type": "download", "path": path, "as": name})
        elif kind == "rename":
            to = safe_target(attrs.get("to"))
            if not to:
                problems.append(f"“{attrs.get('to', '')}” isn't a name Tandem gives a project file (no hidden or outside "
                                f"folders), so {path} wasn't renamed.")
            elif to == path:
                continue
            elif exists(to):
                problems.append(f"{to} already exists, so {path} wasn't renamed.")
            else:
                actions.append({"type": "rename", "path": path, "to": to})
                removed.add(path)
                added.discard(path)
                added.add(to)
                removed.discard(to)
        elif kind == "delete":
            actions.append({"type": "delete", "path": path})
            removed.add(path)
            added.discard(path)
        elif kind == "open":
            line = attrs.get("line", "")
            actions.append({"type": "open", "path": path, "line": int(line)} if line.isdigit() and int(line) > 0
                           else {"type": "open", "path": path})
    if packages:
        actions.insert(0, {"type": "install", "packages": packages[:MAX_PACKAGES]})

    cleaned = _TAG.sub("", outside)
    cleaned = re.sub(r"\0(\d+)\0", lambda m: held[int(m.group(1))], cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return cleaned, actions, problems


def parse_reply(text: str, request: dict, files: ProjectFiles) -> dict:
    """Turn the model's text into an answer, or a proposal for one file, with any actions."""
    text, actions, problems = parse_actions(text, request, files)
    result = _parse_reply(text, request, files) if text or not actions else {"kind": "answer", "text": ""}
    if actions:
        result["actions"] = actions
    if problems:
        result["text"] = (result.get("text") or "").rstrip() + "\n\n" + "\n".join(f"_{p}_" for p in problems)
    return result


def _parse_reply(text: str, request: dict, files: ProjectFiles) -> dict:
    match = _FILE_BLOCK.search(text)
    if not match:
        return {"kind": "answer", "text": text.strip() or "(The model returned an empty answer.)"}
    path = match.group(1).strip()
    if path.startswith("./"):
        path = path[2:]
    try:
        files.resolve(path)
    except FileError:
        return {"kind": "answer", "text": f"The model proposed a change to {path}, which is outside this project, so it was ignored.\n\n" + text[:match.start()].strip()}
    new = _clean_block(match.group(2), path)
    base = (request.get("files") or {}).get(path)
    # (A shared project's files aren't this device's: only what came with the request.)
    if base is None and not isinstance(request.get("file_list"), list):
        try:
            base = files.read(path).get("text")
        except FileError:
            base = None
    if base is not None and base.endswith("\n") and not new.endswith("\n"):
        new += "\n"
    before = text[: match.start()].strip()
    after = text[match.end():].strip()
    summary = [line[2:].strip() for line in after.splitlines() if line.strip().startswith(("- ", "* "))][:8]
    extra = "\n".join(line for line in after.splitlines() if not line.strip().startswith(("- ", "* "))).strip()
    if base is not None and new == base:
        return {"kind": "answer", "text": (before + ("\n\n" + extra if extra else "")).strip() + "\n\n(The suggested file is the same as yours, so there is nothing to apply.)"}
    return {
        "kind": "proposal",
        "path": path,
        "new_content": new,
        "text": before or f"Proposed change to {path}.",
        "summary": summary,
        "new_file": base is None,
    }


def assist(settings: AISettings, files: ProjectFiles, request: dict, timeout: float = 300) -> dict:
    provider = active_provider(settings)
    shared = request.get("shared_ai")
    if isinstance(shared, dict):
        # The AI the project's owner shares: the app sends it when it is the
        # one to use (no AI of your own, or chosen for this project).
        started = time.monotonic()
        answer = _ask_shared(shared, request, timeout)
        result = parse_reply(answer["text"], request, files)
        if request.get("attachments") and "attachments_seen" not in answer:
            result["text"] = (result.get("text") or "").rstrip() + "\n\n" + OLD_SHARED_AI
        result["model"] = answer.get("model") or ""
        result["provider"] = f"Shared by {answer.get('shared_by') or 'the owner'}"
        result["shared"] = {k: answer.get(k) for k in ("shared_by", "used_today", "daily_limit", "unlimited")}
        result["elapsed_ms"] = int((time.monotonic() - started) * 1000)
        return result
    if provider is None:
        return {
            "kind": "setup",
            "text": "No AI model is connected yet. Open **AI settings**, add your Anthropic, OpenAI-compatible or Ollama "
                    "model, and use it for the assistant. Then ask again."
                    + (" In a shared project, an owner can also share their AI with everyone in it (**Share**, then "
                       "**Share your AI**)." if isinstance(request.get("file_list"), list) else ""),
        }
    name = provider["provider"]
    turn = _user_turn(name, _context_message(request, files), _attachments(request))
    messages = _history(request) + [turn]
    started = time.monotonic()
    cfg = {"model": provider["model"], "base_url": provider["base_url"]}
    system = system_prompt(request)
    if name == "anthropic":
        text = _ask_anthropic(cfg, settings.key("anthropic"), messages, timeout, system)
    elif name == "openai":
        text = _ask_openai(cfg, settings.key("openai"), messages, timeout, system)
    else:
        text = _ask_ollama(cfg, messages, timeout, system)
    result = parse_reply(text, request, files)
    result["model"] = provider["model"]
    result["provider"] = provider["label"]
    result["elapsed_ms"] = int((time.monotonic() - started) * 1000)
    return result
