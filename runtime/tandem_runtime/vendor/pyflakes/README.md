pyflakes 3.4.0 (MIT, see LICENSE), from https://pypi.org/project/pyflakes/3.4.0/:
`__init__.py`, `checker.py` and `messages.py`, unchanged except one import in
checker.py made relative (`from . import messages`), so it works from here
(desktop runtime, SSH) and from the iPad's Python, without installing it.
Used by `tandem_runtime/pylang.py` for the editor's problems (squiggles).
