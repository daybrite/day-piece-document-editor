<!-- Copyright © The Daybrite Project
     SPDX-License-Identifier: MPL-2.0 -->

# day-piece-document-editor

An experimental document editor for Day apps. Use it for plain text, Markdown source,
or code. The document model stores text. Each view keeps its editing history.
Rich formatting and page layout for word processing are future work.

[Run the demo](https://github.com/daybrite/day-piece-document-editor/tree/main/demo) to edit a Rust program, add cursors, duplicate lines,
undo and redo, and invoke an application command from the context menu. All editor
resources ship with the piece. Building an app requires no npm step, CDN, local
server or network access to an editor service.

The editor uses CodeMirror 6 inside the platform browser provided by
`day-piece-webview`. On the web it uses a same-origin iframe. Day controls remain
native around the editor.

## Use in a Day app

Add the published crate to the app's dependencies and check the resolved
versions into the app's Cargo.lock.

```toml
[dependencies]
day-piece-document-editor = "0.*"
```

Build with the Day CLI so it selects the target backend and stages the asset
directory. For direct Cargo builds, forward each backend feature the app supports,
for example `appkit = ["day/appkit", "day-piece-document-editor/appkit"]`.
The [demo manifest](https://github.com/daybrite/day-piece-document-editor/blob/main/demo/Cargo.toml)
shows the mappings and how to develop against the local crate.

```rust
use day::prelude::*;
use day_piece_document_editor::{document_editor, Document, EditorOptions};

fn notes_view(text: &str) -> impl Piece {
    let (view, controller) = document_editor(Document::new(text), EditorOptions {
        wrap: true,
        ..EditorOptions::default()
    });
    controller.go_to_line(1);
    view.grow(Dimension::Both)
}
```

Create the editor in the same Day scope as its view. Each view has its own controller,
selection and history. Keep clones of the controller for toolbar and menu actions.
The [demo](https://github.com/daybrite/day-piece-document-editor/blob/main/demo/src/lib.rs) shows how to add an application-defined `MenuAction`,
provide a localized accessible name, and observe the status without reading the
whole document.

- The default is `Language::Plain`. Choose `Language::Markdown` for Markdown source.
  Set `spellcheck: true` to request the system spelling service and keep its native
  context menu. Platform support and available dictionaries vary. Shift+F10 and
  `Command::Menu` still reach application actions.
- The language enum also covers Rust, JavaScript, TypeScript, Python, HTML, CSS,
  JSON, YAML, SQL, XML, Java, Go and C++. `highlights` adds case-sensitive
  identifier matches over the visible text, including inside strings and comments.
  The matcher treats supplied words as data. Enable `wrap` for soft wrapping.
- Use Alt/Option-click or the add-cursor command. The primary caret determines the
  reported one-based line and UTF-16 column. Each multi-cursor change is one undo step.
- Open the menu by right-clicking, pressing Shift+F10, or sending `Command::Menu`.
  Navigate with arrows, Home and End. Escape returns focus to the editor. Touch
  selection and Shift-right-click retain the engine's menu where supported.
  Copy, cut and paste use the browser's editing and clipboard integration.
- Set menu order with `EditorOptions::menu`. Additional localized Rust actions
  appear after the built-ins. Callbacks run on the UI thread and receive the
  controller after the accompanying edits have been applied.

## Document synchronization

CodeMirror owns composing text, multiple selections, editing and undo. `Document`
owns a Ropey mirror in Rust. Opening normalizes CRLF and CR to LF and sends
roughly 128 KiB at a time. Each subsequent edit reports only changed ranges and
inserted text. Offsets are UTF-16 units in the previous revision. Rust validates
the ranges, rejects split surrogate pairs and overlapping edits, and applies each
transaction back to front on a persistent snapshot. An invalid batch never partly
updates the mirror.

Native messages wake a single serial reader. A slow timer also checks for missed
notifications. The iframe backend checks every 120 ms because it lacks the native
message channel. Acknowledgments release pending transactions. Scope cleanup
stops the reader and timer. The bundled page permits script evaluation for the
WebView bridge. Keep it confined to this trusted site. App commands use typed
messages and JSON-encoded data, and document text is never interpreted as HTML.

`status()` tracks load state, revision, primary caret, line count, cursor count and
undo availability. `snapshot()` cheaply shares the latest synchronized rope. A
snapshot taken immediately after a keystroke may lag the browser. This prototype
does not implement a save barrier, persistence, or recovery after a renderer crash.
An unavailable or desynchronized view stops updating the mirror. Preserve edits
from the live editor before closing it.

## Multi-document applications

[Day Editor](https://github.com/daybrite/Day-Editor) uses the lower-level
`editor_site()` builder. It returns a WebView for the bundled offline runtime.
Bind a `JsHandle` and a `WebChannel` from a WebView release supporting channels.
Install only bundled application code after the channel becomes ready and send
file contents as data. The site ignores external and app links.

The page exposes `window.dayEditor.create(parent, onUpdate)`. This creates a
single view with independent, reusable CodeMirror states. Keep the returned object
and call its methods from trusted page code.

| API | Behavior |
|---|---|
| `state(text, options)` | Create a document with separate selection and undo history. |
| `activate(state, options)` | Switch to a retained state. The caller manages scroll positions. |
| `configure(options)` | Apply language, word highlights, tab width, wrapping, gutters, spelling and the localized accessible label without replacing the history. |
| `execute(name)`, `line(n)` | Run editing commands or move to a one-based line. |
| `query(options, action)` | Use CodeMirror search options with next, prev, select, replace or all. The count is capped at 10,000. Invalid queries return −1. |
| `view` | The live CodeMirror EditorView. The caller owns the surrounding UI and can destroy it on teardown. |

The update handler receives the new state and a document-changed flag.
`window.dayEditor.languages` supplies the supported identifiers. The options are
`language`, `wrap`, `spellcheck`, `numbers`, `indent` (2, 4 or 8 spaces), `words`,
`label` and optional CodeMirror `phrases`. Style the host with the variables
in [editor.css](https://github.com/daybrite/day-piece-document-editor/blob/main/resource/assets/day-piece-document-editor/editor.css). When using
this entry point, the page owns text snapshots. The higher-level
`document_editor()` API retains its single-document Rust mirror.

The following example runs inside the trusted site. Supply a localized label
from the host and pass document text as data. Retain the latest state for the
outgoing tab before activating another one.

```js
function openDraft(parent, label, text) {
  const options = {language: 'markdown', label, wrap: true, spellcheck: true}
  let current
  const editor = window.dayEditor.create(parent, state => { current = state })
  current = editor.state(text, options)
  editor.activate(current, options)
  return {editor, read: () => current.doc.toString()}
}
```

The `language` values are the lowercase names of the Rust variants. Use
`window.dayEditor.languages` to enumerate them. The command names are
`undo`, `redo`, `indentMore`, `indentLess`, `moveLineUp`, `moveLineDown`,
`selectNextOccurrence`, `addCursor`, `singleCursor`, `duplicate`, `comment`
and `selectAll`. The return value indicates whether the command ran.

## Validation

```sh
cargo test
cargo clippy --all-targets -- -D warnings
RUSTDOCFLAGS="-D warnings -D missing_docs" cargo doc --no-deps
cd demo
day build -t web-dom
cd ../web
npm ci
npx playwright install chromium webkit
npm test
npm run benchmark
```

The browser test loads the actual Day web build with requests served from its
local dist directory. It checks the named multiline editor, token decorations,
two-cursor emoji insertion, synchronized byte counts, undo/redo, keyboard and
pointer menus, an app callback, plain-text paste and a phone-sized viewport.

The benchmark opens a synthetic 80 MB JavaScript document, jumps to line
1,000,000, checks that only a viewport of lines was rendered, then edits and
undoes an emoji there. Timings include two animation frames after each operation.
They exclude native startup, transfer into the page and full syntax parsing.
The document still has to fit in memory in both the browser and Rust. Giant
single lines and very large pastes are separate performance risks.

For adapter changes, edit `web/editor.js`, then run `npm run build` in `web/`.
Keep the rebuilt bundle and generated third-party notices together. Rebuild the
Day demo before running the browser tests again.

## Accessibility and remaining checks

The editor uses CodeMirror's multiline textbox, localized description, cursor
count announcements and an accessible menu. Tab leaves the editor. Automated
role checks do not establish continuous reading across virtualized regions.
Check the following with VoiceOver, TalkBack, NVDA, Narrator, Orca and the
HarmonyOS screen reader on the target engines.

1. Enter and leave the editor using only the keyboard or touch exploration.
2. Read by character, word and line across multiple screens and jump to file end.
3. Select, copy, paste, add and remove cursors, and listen for selection feedback.
4. Open the menu, run a command and verify that focus returns to the document.
5. Exercise dictation, IME composition, mixed-direction text, zoom, forced colors
   and system light/dark appearance.

## Licensing

Original code is MPL-2.0. The Daybrite Project's original catalogs, demo sample,
artwork and web presentation resources are CC-BY-SA-4.0. CodeMirror, Lezer and
their dependencies retain their [upstream licenses](https://github.com/daybrite/day-piece-document-editor/blob/main/resource/assets/day-piece-document-editor/LICENSES.txt).
