# iPad with a hardware keyboard (Magic Keyboard)

The iPad app's menus and keyboard shortcuts are the app's own (`TandemCommands` in [ipad/App/Sources/TandemApp.swift](../ipad/App/Sources/TandemApp.swift)), so iPadOS lists them while **⌘** is held, and shows them in its menu bar. Each one is the page's own action: the app sends it as a `tandem:command` event ([src/App.jsx](../src/App.jsx)).

| Shortcut | Does |
| --- | --- |
| ⌘N | New file |
| ⌘P | Open a file by typing part of its name (the letters can be spread out: `dfcl` finds `data/frame_clean.py`) |
| ⌘W | Close the tab |
| ⇧⌘] / ⇧⌘[ (also ⌃Tab / ⌃⇧Tab) | Next / previous tab |
| ⌘1 … ⌘8, ⌘9 | The tab at that place; ⌘9 the last one |
| ⌘R | Run (a notebook: all its cells) |
| ⇧⌘R | Step through |
| ⌘. | Stop while something runs; otherwise Escape (closes menus, dialogs, the editor's find and suggestions; in the Terminal, Escape for the shell) |
| ⌘B | Show or hide the files |
| ⌘J | Show or hide the output panel |
| ⌃\` | The Terminal |
| ⇧⌘A | Show or hide the assistant (opening it puts the cursor in its question box) |
| ⌘= / ⌘- / ⌘0 | Bigger / smaller / usual text (code, cells and output) |
| ⇧⌘K | Connect to an SSH server |

The page's own keys are unchanged: ⌘↩ runs the file or a notebook cell, ⌘C, ⌘V, ⌘Z, ⌘F and the editor's keys work as on a Mac (the web view reports a Mac, so the editor uses ⌘). ⌘P and ⌃Tab also work in the desktop app (Ctrl+P there; in the Terminal Ctrl+P stays the shell's).

## Notebooks, as in Jupyter and Colab

While typing in a cell:

| Key | Does |
| --- | --- |
| ↑ on the cell's first line, ↓ on its last | Into the cell above / below (a wrapped long line goes row by row first) |
| ⇧↩ | Run the cell and select the next (on the last cell: add one and type in it) |
| ⌘↩ | Run the cell |
| ⌥↩ | Run the cell and add one below |
| Escape (⌘.) | Leave the cell: command mode, the cell outlined |

In command mode (no cursor in a cell):

| Key | Does |
| --- | --- |
| ↩ | Edit the cell |
| ↑ / ↓ or K / J | Select the cell above / below |
| A / B | Add a cell above / below |
| D D | Delete the cell |
| M / Y | Make it Markdown / code |
| ⇧↩, ⌘↩ | Run, as above |

**Escape.** Most Magic Keyboards have no Esc key: ⌘. is Escape in Tandem. For one everywhere, iPadOS can turn Caps Lock into Escape: Settings › General › Keyboard › Hardware Keyboard › Modifier Keys.

**No Shortcuts bar.** With a hardware keyboard, iPadOS shows its Shortcuts bar as a floating keyboard button by the text cursor and an input-mode pill in the corner, over the code. Tandem's text fields have no Shortcuts bar buttons (`hideShortcutsBar()` in [ipad/App/Sources/WebView.swift](../ipad/App/Sources/WebView.swift)), so iPadOS doesn't show it. iPadOS reads the buttons when a field gets focus, so each time one does (the page tells the app), the buttons are emptied again and the field is told to read them again (`reloadInputViews`). If the button still shows, the system-wide switch for every app is Settings › General › Keyboard › Shortcuts.

**Trackpad.** The pointer, scrolling and right-click (two-finger click) work as in Safari.

Checked: the page's commands, in the desktop app's page (the same page): next and previous tab, files panel, new file and Escape closing its dialog, Run, Escape in the Terminal (`cat -v` shows `^[`), close tab. The notebook keys, ⌘P, ⌃Tab, ⌘1 and the text size are checked on every build by [ipad/tests/web.cjs](../ipad/tests/web.cjs) (Chromium and WebKit). The native menus and the Shortcuts bar need an iPad with a keyboard: the simulator only builds them.
