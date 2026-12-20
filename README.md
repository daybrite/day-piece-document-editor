<!-- Copyright © The Daybrite Project
     SPDX-License-Identifier: MPL-2.0 -->

# day-piece-document-editor

An experimental document editor for Day apps. Use it for plain text, Markdown source,
or code. The document model stores text. Each view keeps its editing history.
Rich formatting and page layout for word processing are future work.

[Try the live demo](https://daybrite.github.io/day-piece-document-editor/) or
[run it locally](https://github.com/daybrite/day-piece-document-editor/tree/main/demo).
Edit a Rust program, add cursors, duplicate lines, undo and redo, and invoke an
application command from the context menu. The editor engine ships with the piece.
Each host supplies its choice of languages and themes. Building an app requires no npm step, CDN, local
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

- The default is plain text. For Markdown source, register a pack containing
  the `markdown` language and set `language: Some("markdown".into())`.
  Set `spellcheck: true` to request the system spelling service and keep its native
  context menu. Platform support and available dictionaries vary. Shift+F10 and
  `Command::Menu` still reach application actions.
- `highlights` adds case-sensitive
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

## Languages and themes

This is a breaking change from 0.1. An empty registry has no syntax definitions.
Replace `Language::Rust` with a registered ID. Copy the demo's `extensions.zip`
into the host's `resource/assets/` and use the generated Day accessor.

```rust
use day_piece_document_editor::{Document, EditorOptions, ExtensionRegistry, document_editor};

let bytes = day::resource(res::assets::extensions_zip).expect("extensions");
let mut extensions = ExtensionRegistry::new();
extensions.register(bytes.as_slice());
let (view, controller) = document_editor(Document::new(text), EditorOptions {
    extensions,
    language: Some("rust".into()),
    theme: Some("forest".into()),
    ..Default::default()
});
```

`register` queues a copy. Validation runs in the site during startup. Invalid
pack structure or duplicate IDs fail initialization. After `Status::Ready`,
inspect `controller.languages()` and `controller.themes()`. Call
`set_language("plain")` or `set_theme("system")` to restore defaults. Changing
either preserves text, selections and undo. Unknown language IDs give plain text.
The system choice takes the first matching light or dark palette, falling back
to the host CSS. `Position.syntax` reports coloring independently of editing.

### Accepted extension data

- Supply UTF-8 TextMate JSON with `scopeName` and `patterns`. The ID strips a
  leading `source.` or `text.`. Optional `name` and `fileTypes` provide a label
  and suffixes. XML plist grammars with a literal `scopeName` are also accepted.
  For XML file associations and labels use a manifest.
- Supply a named VS Code color theme in JSON or JSONC. The adapter reads
  `tokenColors`, TextMate selectors, foreground, background and font styles.
  It maps selected workbench colors to the editor and host CSS, including
  `editor.background`, `editor.foreground`, selection, current line and panels.
  Theme files in archives can include other relative JSON files up to eight
  levels deep. Semantic tokens, icon themes and external theme URLs are outside
  this interface.
- A ZIP or VSIX can have `package.json` at its root or one directory down.
  Use VS Code `contributes.languages`, `grammars` and `themes`. Include all
  referenced data within the package. Declare each selectable language with
  an ID and a grammar referencing it. Other scopes can serve as dependencies.
  Declared injections and referenced scopes resolve from enabled packs.
  The runtime never starts extension code or downloads dependencies.
- Language configuration supports line and block comments, common single-character
  bracket pairs, auto-closing and surrounding, indentation hints, region marker
  folding and double-click `wordPattern` selection. Regex hints are computed in
  the highlighted window. Both fold markers must be available. Complex pair
  conditions, full VS Code indentation behavior, snippets and language services
  are outside this subset.
- Use trusted sources. Archives are processed in memory. The registry limits
  each input to 8 MiB, 512 entries and 16 MiB expanded, with 128 packs and
  32 MiB expanded overall. It rejects absolute and parent paths and collisions
  with installed IDs or scopes, including disabled packs. A grammar can pass
  structural checks and still fail during compilation or take excessive time.

### Coloring large documents

A dedicated blob worker uses `vscode-textmate` with WebAssembly and Oniguruma.
The view supplies line batches on request and renders decorations around the
viewport. The worker saves bounded line-start states, invalidates them after
edits and reuses the unchanged suffix when states converge. Superseded replies
are discarded. A jump over 2,048 unscanned lines can show provisional colors
from a neutral state while the worker catches up. An open multiline construct
can therefore change color between `Preview` and `Ready`.

Lines over 20,000 UTF-16 units and lines exceeding the tokenizer's soft time
budget can lose colors and affect later multiline state. A worker response
timeout, unsupported WebAssembly or grammar failure produces `Unavailable`
while the document stays editable. `Ready` means the viewport pass finished.
It does not guarantee that every line matched or that a full document scan ran.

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

The page exposes `window.dayEditor.create(parent, onUpdate, registry)`. This creates a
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
The options are
`language`, `wrap`, `spellcheck`, `numbers`, `indent` (2, 4 or 8 spaces), `words`,
`label` and optional CodeMirror `phrases`. Style the host with the variables
in [editor.css](https://github.com/daybrite/day-piece-document-editor/blob/main/resource/assets/day-piece-document-editor/editor.css). When using
this entry point, the page owns text snapshots. The higher-level
`document_editor()` API retains its single-document Rust mirror.

The following example runs inside the trusted site. Supply a localized label
from the host and pass document text as data. Retain the latest state for the
outgoing tab before activating another one.

```js
function openDraft(parent, label, text, packBytes, dark) {
  const registry = new window.dayEditor.ExtensionRegistry()
  registry.register('app', packBytes) // Uint8Array containing a Markdown pack
  registry.appearance('system', dark)
  const options = {language: 'markdown', label, wrap: true, spellcheck: true}
  let current
  const editor = window.dayEditor.create(parent, state => { current = state }, registry)
  current = editor.state(text, options)
  editor.activate(current, options)
  return {editor, read: () => current.doc.toString()}
}
```

Read the `registry.languages` and `registry.themes` maps or call
`registry.detect(filename)`. Exact names take precedence over the longest
suffix, case-insensitively. Use `registry.enable(key, enabled)` and
`registry.remove(key)` for user packs. After a change, call
`registry.appearance(themeId, dark, overrides)` then `editor.configure(options)`.
The optional overrides are hex colors for `keyword`, `string` and `highlight`.
The page can compare `window.dayEditor.extensionApi` with Rust's
`EXTENSION_API_VERSION`. Watch `.cm-editor[data-syntax]` for `plain`,
`loading`, `preview`, `ready` or `unavailable` and listen for `day-syntax-error`.

The command names are
`undo`, `redo`, `indentMore`, `indentLess`, `moveLineUp`, `moveLineDown`,
`selectNextOccurrence`, `addCursor`, `singleCursor`, `duplicate`, `comment`, `toggleFold`, `unfoldAll`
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

`npm test` also exercises registration, malformed archives, TextMate JSON and
plist, theme includes, comments, folding, incremental multiline edits, large
jumps and worker failure. To exercise every mode and theme in the sample,
run `node extensions.test.mjs ../../Day-Editor/resource/assets/extensions.zip`
from `web/` with the two checkouts side by side.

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

For adapter changes, edit the sources in `web/`, then run `npm run build` in `web/`.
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
artwork and web presentation resources are CC-BY-SA-4.0. CodeMirror, vscode-textmate, Oniguruma and
their dependencies retain their [upstream licenses](https://github.com/daybrite/day-piece-document-editor/blob/main/resource/assets/day-piece-document-editor/LICENSES.txt).
