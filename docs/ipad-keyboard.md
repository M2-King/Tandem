# iPad with a hardware keyboard (Magic Keyboard)

The iPad app's menus and keyboard shortcuts are the app's own (`TandemCommands` in [ipad/App/Sources/TandemApp.swift](../ipad/App/Sources/TandemApp.swift)), so iPadOS lists them while **⌘** is held, and shows them in its menu bar. Each one is the page's own action: the app sends it as a `tandem:command` event ([src/App.jsx](../src/App.jsx)).

| Shortcut | Does |
| --- | --- |
| ⌘N | New file |
| ⌘W | Close the tab |
| ⇧⌘] / ⇧⌘[ | Next / previous tab |
| ⌘R | Run (a notebook: all its cells) |
| ⇧⌘R | Step through |
| ⌘. | Stop while something runs; otherwise Escape (closes menus, dialogs, the editor's find and suggestions; in the Terminal, Escape for the shell) |
| ⌘B | Show or hide the files |
| ⌘J | Show or hide the output panel |
| ⌃\` | The Terminal |
| ⇧⌘A | Show or hide the assistant |
| ⇧⌘K | Connect to an SSH server |

The page's own keys are unchanged: ⌘↩ runs the file or a notebook cell, ⌘C, ⌘V, ⌘Z, ⌘F and the editor's keys work as on a Mac (the web view reports a Mac, so the editor uses ⌘).

**Escape.** Most Magic Keyboards have no Esc key: ⌘. is Escape in Tandem. For one everywhere, iPadOS can turn Caps Lock into Escape: Settings › General › Keyboard › Hardware Keyboard › Modifier Keys.

**No Shortcuts bar.** With a hardware keyboard, iPadOS shows its Shortcuts bar as a floating keyboard button by the text cursor and an input-mode pill in the corner, over the code. Tandem's text fields have no Shortcuts bar buttons (`hideShortcutsBar()` in [ipad/App/Sources/WebView.swift](../ipad/App/Sources/WebView.swift)), so iPadOS doesn't show it (the system-wide switch for every app is Settings › General › Keyboard › Shortcuts).

**Trackpad.** The pointer, scrolling and right-click (two-finger click) work as in Safari.

Checked: the page's commands, in the desktop app's page (the same page): next and previous tab, files panel, new file and Escape closing its dialog, Run, Escape in the Terminal (`cat -v` shows `^[`), close tab. The native menus and the Shortcuts bar need an iPad with a keyboard: the simulator only builds them.
