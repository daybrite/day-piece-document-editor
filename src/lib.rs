// Copyright © The Daybrite Project
// SPDX-License-Identifier: MPL-2.0

//! An offline document editor for Day. Keep one controller per live view.
//! The browser owns selection, composition and history. Rust gets persistent
//! snapshots of completed transactions without copying the file on each edit.
//!
//! # Editing Markdown
//!
//! Build the application with the Day CLI to stage the bundled editor assets.
//! Create the view in the same Day UI scope as the controls that use it.
//!
//! ```no_run
//! use day::prelude::*;
//! use day_piece_document_editor::{document_editor, Document, EditorOptions, ExtensionRegistry};
//!
//! fn draft(text: &str, extensions: ExtensionRegistry) -> impl Piece {
//!     let options = EditorOptions {
//!         extensions,
//!         language: Some("markdown".into()),
//!         wrap: true,
//!         spellcheck: true,
//!         ..EditorOptions::default()
//!     };
//!     let (view, controller) = document_editor(Document::new(text), options);
//!     controller.go_to_line(1);
//!     view.grow(Dimension::Both)
//! }
//! ```
//!
//! Observe [`EditorController::status`] for changes in revision or selection.
//! [`EditorController::snapshot`] can lag the latest keystroke. Applications
//! that need to coordinate saving or retain multiple tab histories can use
//! [`editor_site`] and manage the active document directly in the page.

mod document;
use day_piece_webview::{Frames, JsHandle, LinkPolicy, WebView, web_view_inline};
use day_reactive::{Scope, Signal, watch};
pub use document::Document;
use futures_channel::mpsc::{self, UnboundedSender};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{cell::RefCell, rc::Rc};

mod catalog {
    day_localization_ui::locales!();
}
use catalog::res;
mod bundled {
    day::resources!();
}

/// Protocol version exposed as `window.dayEditor.extensionApi` by the bundled site.
pub const EXTENSION_API_VERSION: u32 = 1;

/// Ordered, data-only extensions for one editor. Empty by default.
///
/// Supply a UTF-8 `TextMate` grammar (JSON or XML plist), a VS Code color
/// theme, or a ZIP/VSIX with declarative contributions. Load bundled
/// resources via the host app's generated asset constants.
/// Each pack is limited to 8 MiB compressed and 16 MiB expanded.
/// An invalid pack or duplicate identifier fails initialization.
#[derive(Clone, Default)]
pub struct ExtensionRegistry {
    packs: Vec<Rc<[u8]>>,
}

impl ExtensionRegistry {
    /// Create an editor catalog with plain text and no language extensions.
    pub fn new() -> Self {
        Self::default()
    }

    /// Queue an immutable copy of the data for validation in the editor runtime.
    pub fn register(&mut self, data: &[u8]) {
        self.packs.push(Rc::from(data));
    }
}

/// Availability of syntax coloring, independent of the ability to edit text.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Highlighting {
    /// Plain text or no matching language in the registry.
    Plain,
    /// The background tokenizer is catching up to the viewport.
    Loading,
    /// A distant viewport has provisional colors while earlier lines are being parsed.
    Preview,
    /// Tokenization completed for the viewport.
    Ready,
    /// The worker, WebAssembly or grammar failed. Text editing remains available.
    Unavailable,
}

/// Built-in operations for [`EditorController::execute`] and [`EditorOptions::menu`].
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Command {
    /// Undo the last edit group.
    Undo,
    /// Reapply the last undone edit group.
    Redo,
    /// Add a selection below each current selection where possible.
    AddCursor,
    /// Keep only the primary selection.
    SingleCursor,
    /// Copy the selected lines below themselves.
    Duplicate,
    /// Toggle comments using the active language configuration.
    Comment,
    /// Select the entire document.
    SelectAll,
    /// Open the editor menu at the primary caret.
    Menu,
}

/// The last synchronized selection and history state.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    /// Last reported state of the background tokenizer.
    pub syntax: Highlighting,
    /// Document revision, unchanged by selection-only moves.
    pub revision: u64,
    /// One-based line containing the primary caret.
    pub line: usize,
    /// One-based UTF-16 column of the primary caret.
    pub column: usize,
    /// Logical lines, including a final empty line after a trailing newline.
    pub lines: usize,
    /// Number of selection ranges, including empty carets.
    pub cursors: usize,
    /// Whether the history contains an edit to undo.
    pub can_undo: bool,
    /// Whether the history contains an edit to redo.
    pub can_redo: bool,
}

/// Life cycle of one editor view. Recreate the view to retry a terminal error.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    /// Waiting for the bundled page or transferring the initial document.
    Loading,
    /// The Rust mirror has applied all edits up through this position's revision.
    Ready(Position),
    /// Loading or communication with the web view failed.
    Unavailable,
    /// An invalid update stopped synchronization. The last valid snapshot remains available.
    OutOfSync,
}

#[derive(Deserialize)]
struct Update {
    catalog: Option<Catalog>,
    #[serde(flatten)]
    position: Position,
    transactions: Vec<document::Transaction>,
    actions: Vec<usize>,
}

#[derive(Default, Deserialize)]
struct Catalog {
    languages: Vec<String>,
    themes: Vec<String>,
}

enum Event {
    Language(String),
    Palette(String),
    Read,
    Execute(Command),
    GoTo(usize),
    Theme(bool),
}

/// A UI-thread handle to one view. Clones share the snapshot and command queue.
/// Commands stop being processed when the owning Day scope is disposed.
#[derive(Clone)]
pub struct EditorController {
    catalog: Rc<RefCell<Catalog>>,
    document: Rc<RefCell<Document>>,
    status: Signal<Status>,
    events: UnboundedSender<Event>,
}

impl EditorController {
    /// Registered language IDs, excluding plain text. Available after loading.
    pub fn languages(&self) -> Vec<String> {
        self.catalog.borrow().languages.clone()
    }
    /// Registered theme IDs. Available after loading.
    pub fn themes(&self) -> Vec<String> {
        self.catalog.borrow().themes.clone()
    }
    /// Change the grammar without resetting undo history. Use `plain` to disable syntax.
    pub fn set_language(&self, id: impl Into<String>) {
        let _ = self.events.unbounded_send(Event::Language(id.into()));
    }
    /// Select a theme by ID or use `system` to follow the platform.
    pub fn set_theme(&self, id: impl Into<String>) {
        let _ = self.events.unbounded_send(Event::Palette(id.into()));
    }

    /// Reactive status. The revision refers to the last synchronized snapshot.
    pub fn status(&self) -> Status {
        self.status.get()
    }

    /// Scroll to a one-based line and collapse selection at its start.
    /// Lines outside the document are clamped to its bounds.
    pub fn go_to_line(&self, line: usize) {
        let _ = self.events.unbounded_send(Event::GoTo(line));
    }

    /// Last synchronized version. A snapshot is cheap to retain during edits.
    pub fn snapshot(&self) -> Document {
        self.document.borrow().clone()
    }

    /// Queue an editor command. Commands and document changes are processed
    /// serially, including commands issued while the page is loading.
    pub fn execute(&self, command: Command) {
        let _ = self.events.unbounded_send(Event::Execute(command));
    }
}

/// An application command. The callback runs on Day's UI thread after the
/// document and position received alongside the invocation have been applied.
pub struct MenuAction {
    label: String,
    invoke: Box<dyn Fn(&EditorController)>,
}

impl MenuAction {
    /// Create a menu entry with an already localized label and a UI-thread callback.
    pub fn new(label: String, invoke: impl Fn(&EditorController) + 'static) -> Self {
        Self {
            label,
            invoke: Box::new(invoke),
        }
    }
}

/// Initial configuration for [`document_editor`]. Defaults to plain text with
/// line numbers, no wrapping, no spelling request and the standard editor menu.
#[derive(Default)]
pub struct EditorOptions {
    /// Extension data supplied by the host.
    pub extensions: ExtensionRegistry,
    /// Registered language identifier. Missing or unknown IDs use plain text.
    pub language: Option<String>,
    /// Registered color theme identifier. By default follow system appearance.
    pub theme: Option<String>,
    /// Soft-wrap long lines without inserting line breaks.
    pub wrap: bool,
    /// Request the browser's native spelling service. Availability depends on
    /// the engine, system dictionaries, user preferences and input method.
    pub spellcheck: bool,
    /// Highlight these case-sensitive identifier tokens in the visible text,
    /// including occurrences in comments and strings.
    pub highlights: Vec<String>,
    /// Built-in menu order. [`Command::Menu`] is ignored to avoid recursion.
    /// An empty list after filtering restores the standard menu.
    pub menu: Vec<Command>,
    /// Application commands appended to the built-in menu, in supplied order.
    pub actions: Vec<MenuAction>,
    /// Localized accessible name. Defaults to the editor catalog's generic name.
    pub accessibility_label: Option<String>,
}

impl EditorOptions {
    fn settings(&self, revision: u64) -> Value {
        use Command::{AddCursor, Comment, Duplicate, Menu, Redo, SelectAll, SingleCursor, Undo};
        let mut items = self.menu.clone();
        items.retain(|cmd| !matches!(cmd, Menu));
        if items.is_empty() {
            items = vec![
                Undo,
                Redo,
                AddCursor,
                SingleCursor,
                Duplicate,
                Comment,
                SelectAll,
            ];
        }
        json!({
            "op":"begin", "revision":revision, "language":self.language,"theme":self.theme,
            "custom": self.actions.iter().map(|a| &a.label).collect::<Vec<_>>(),
            "wrap":self.wrap, "spellcheck": self.spellcheck, "menuItems":items, "highlights":self.highlights, "dark":day::dark_mode(),
            "labels": {
                "editor":self.accessibility_label.clone().unwrap_or_else(|| res::str::editor_label().format()),
                "help":res::str::editor_help().format(), "actions":res::str::actions().format(),
                "undo":res::str::undo().format(), "redo":res::str::redo().format(),
                "addCursor":res::str::add_cursor().format(), "singleCursor":res::str::single_cursor().format(),
                "duplicate":res::str::duplicate().format(), "comment":res::str::comment().format(),
                "selectAll":res::str::select_all().format(), "cursorCount":res::str::cursor_count().format()
            }
        })
    }
}

/// The trusted, offline editor runtime for applications that provide their own
/// tab and document management. Attach a `WebChannel` and a `JsHandle`, then use
/// `window.dayEditor.create` in this site. Never execute user documents as scripts.
pub fn editor_site() -> WebView {
    web_view_inline(bundled::res::assets::day_piece_document_editor)
        .on_external_link(|_| LinkPolicy::Ignore)
        .on_app_link(|_| LinkPolicy::Ignore)
}

/// Create a view and its controller in the current Day UI scope.
///
/// The returned view owns its script bridge. Keep the controller to queue
/// commands, observe [`Status`] and read snapshots. Installing another script
/// bridge on the same view can disrupt synchronization.
pub fn document_editor(document: Document, options: EditorOptions) -> (WebView, EditorController) {
    let js = JsHandle::new();
    let (events, mut inbox) = mpsc::unbounded();
    let status = Signal::new(Status::Loading);
    let settings = options.settings(document.revision());
    let controller = EditorController {
        catalog: Rc::default(),
        document: Rc::new(RefCell::new(document)),
        status,
        events: events.clone(),
    };
    let theme = events.clone();
    watch(day::dark_mode, move |dark, _| {
        let _ = theme.unbounded_send(Event::Theme(*dark));
    });
    let wake = events.clone();
    let view = editor_site()
        .js(js)
        .script_message_frames(Frames::Main)
        .on_script_message("editor", move |_| {
            let _ = wake.unbounded_send(Event::Read);
            None
        });
    let handle = controller.clone();
    let worker = day::task(async move {
        // The DOM iframe has no native load event. Probe the bundled script
        // instead of depending on the ordering of navigation callbacks.
        day::sleep(1).await;
        let initial = handle.snapshot();
        if !initialize(js, settings, &initial, &options.extensions).await {
            status.set(Status::Unavailable);
            return;
        }
        drop(initial);
        let mut input = json!({"op":"mount"});
        loop {
            let ack = handle.document.borrow().revision();
            input["ack"] = json!(ack);
            let Ok(raw) = request(js, &input).await else {
                status.set(Status::Unavailable);
                break;
            };
            let Ok(update) = serde_json::from_str::<Update>(&raw) else {
                status.set(Status::OutOfSync);
                break;
            };
            if handle
                .document
                .borrow_mut()
                .apply(update.position.revision, update.transactions)
                .is_none()
            {
                status.set(Status::OutOfSync);
                break;
            }
            if let Some(catalog) = update.catalog {
                handle.catalog.replace(catalog);
            }
            if status.get_untracked() != Status::Ready(update.position) {
                status.set(Status::Ready(update.position));
            }
            for index in update.actions {
                if let Some(action) = options.actions.get(index) {
                    (action.invoke)(&handle);
                }
            }
            let Some(first) = inbox.next().await else {
                break;
            };
            input = json!({"op":"read"});
            let mut commands = Vec::new();
            let mut event = Some(first);
            while let Some(next) = event {
                match next {
                    Event::Read => (),
                    Event::Palette(key) => input["theme"] = json!(key),
                    Event::Language(key) => input["language"] = json!(key),
                    Event::Theme(dark) => input["dark"] = json!(dark),
                    Event::Execute(command) => commands.push(json!(command)),
                    Event::GoTo(line) => commands.push(json!({"line":line})),
                }
                event = inbox.try_recv().ok();
            }
            input["commands"] = json!(commands);
        }
    });
    // Same-origin web frames lack dayMessage. On native engines this is
    // just a low-frequency backstop for missing or delayed notifications.
    let ticker = day::task(async move {
        loop {
            day::sleep(if cfg!(feature = "dom") { 120 } else { 2000 }).await;
            if events.unbounded_send(Event::Read).is_err() {
                break;
            }
        }
    });
    Scope::current().on_cleanup(move || {
        worker.abort();
        ticker.abort();
    });
    (view, controller)
}

async fn request(js: JsHandle, input: &Value) -> Result<String, day_piece_webview::EvalError> {
    js.eval(format!("window.dayEditor.request({input})")).await
}

async fn initialize(
    js: JsHandle,
    settings: Value,
    document: &Document,
    extensions: &ExtensionRegistry,
) -> bool {
    use base64::{Engine, engine::general_purpose::STANDARD};
    for _ in 0..300 {
        if js.eval("Boolean(window.dayEditor)").await.as_deref() == Ok("true") {
            if request(js, &settings).await.is_err() {
                return false;
            }
            for pack in &extensions.packs {
                if pack.is_empty() || pack.len() > 8 * 1024 * 1024 {
                    return false;
                }
                let mut chunks = pack.chunks(96 * 1024).peekable();
                while let Some(bytes) = chunks.next() {
                    let part = json!({"op":"extension","chunk":STANDARD.encode(bytes),"end":chunks.peek().is_none()});
                    if request(js, &part).await.as_deref() != Ok("true") {
                        return false;
                    }
                }
            }
            // Every rope chunk ends at a scalar boundary. Keep the startup
            // bridge payload bounded even when the document is very large.
            let mut buffer = String::new();
            for part in document.text().chunks() {
                buffer.push_str(part);
                if buffer.len() >= 128 * 1024 {
                    if request(js, &json!({"op":"append","text":buffer}))
                        .await
                        .is_err()
                    {
                        return false;
                    }
                    buffer.clear();
                }
            }
            return buffer.is_empty()
                || request(js, &json!({"op":"append","text":buffer}))
                    .await
                    .is_ok();
        }
        day::sleep(100).await;
    }
    false
}
