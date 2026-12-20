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
//! use day_piece_document_editor::{document_editor, Document, EditorOptions, Language};
//!
//! fn draft(text: &str) -> impl Piece {
//!     let options = EditorOptions {
//!         language: Language::Markdown,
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

/// Syntax parser for a single document. Choose explicitly when opening a file.
#[derive(Clone, Copy, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Language {
    /// Plain text without a syntax parser.
    #[default]
    Plain,
    /// Rust source.
    Rust,
    /// JavaScript source.
    Javascript,
    /// JSON data.
    Json,
    /// Markdown source with styled headings, emphasis and links.
    Markdown,
    /// HTML markup.
    Html,
    /// CSS stylesheets.
    Css,
    /// Python source.
    Python,
    /// YAML data.
    Yaml,
    /// SQL statements using the default `CodeMirror` dialect.
    Sql,
    /// XML markup.
    Xml,
    /// Java source.
    Java,
    /// Go source.
    Go,
    /// C and C++ source using the C++ grammar.
    Cpp,
    /// TypeScript source.
    Typescript,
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
    /// Toggle a line comment if the active parser defines one.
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
    #[serde(flatten)]
    position: Position,
    transactions: Vec<document::Transaction>,
    actions: Vec<usize>,
}

enum Event {
    Read,
    Execute(Command),
    GoTo(usize),
    Theme(bool),
}

/// A UI-thread handle to one view. Clones share the snapshot and command queue.
/// Commands stop being processed when the owning Day scope is disposed.
#[derive(Clone)]
pub struct EditorController {
    document: Rc<RefCell<Document>>,
    status: Signal<Status>,
    events: UnboundedSender<Event>,
}

impl EditorController {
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
    /// Grammar used for highlighting, indentation and comments.
    pub language: Language,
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
            "op":"begin", "revision":revision, "language":self.language,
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
        if !initialize(js, settings, &initial).await {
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

async fn initialize(js: JsHandle, settings: Value, document: &Document) -> bool {
    for _ in 0..300 {
        if js.eval("Boolean(window.dayEditor)").await.as_deref() == Ok("true") {
            if request(js, &settings).await.is_err() {
                return false;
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
