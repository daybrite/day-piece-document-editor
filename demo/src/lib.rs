// Copyright © The Daybrite Project
// SPDX-License-Identifier: MPL-2.0

//! Native controls around an offline document editor.
use day::prelude::*;
use day_piece_document_editor::{
    Command, Document, EditorOptions, ExtensionRegistry, MenuAction, Status, document_editor,
};

day::resources!();
day::day_start!(options: res::window_options(), root);

pub fn root() -> impl Piece {
    let pack = day::resource(res::assets::extensions_zip).expect("bundled extensions");
    let mut extensions = ExtensionRegistry::new();
    extensions.register(pack.as_slice());
    let sample = day::resource(res::assets::sequence_rs).expect("bundled sample");
    let document = Document::new(std::str::from_utf8(sample.as_slice()).expect("UTF-8 sample"));
    let (view, editor) = document_editor(
        document,
        EditorOptions {
            extensions,
            language: Some("rust".into()),
            highlights: vec!["fibonacci".into()],
            accessibility_label: Some(res::str::editor_label().format()),
            actions: vec![MenuAction::new(res::str::go_to_main().format(), |editor| {
                if let Some(index) = editor
                    .snapshot()
                    .text()
                    .lines()
                    .position(|line| line.chars().take(7).eq("fn main".chars()))
                {
                    editor.go_to_line(index + 1);
                }
            })],
            menu: vec![
                Command::AddCursor,
                Command::SingleCursor,
                Command::Duplicate,
                Command::Comment,
                Command::SelectAll,
                Command::Undo,
                Command::Redo,
            ],
            ..EditorOptions::default()
        },
    );
    let undo = editor.clone();
    let redo = editor.clone();
    let can_undo = editor.clone();
    let can_redo = editor.clone();
    let cursor = editor.clone();
    let actions = editor.clone();
    column((
        row((
            button(res::str::undo())
                .id(id!(undo))
                .enabled(move || matches!(can_undo.status(), Status::Ready(p) if p.can_undo))
                .action(move || undo.execute(Command::Undo)),
            button(res::str::redo())
                .id(id!(redo))
                .enabled(move || matches!(can_redo.status(), Status::Ready(p) if p.can_redo))
                .action(move || redo.execute(Command::Redo)),
            button(res::str::cursor())
                .id(id!(cursor))
                .action(move || cursor.execute(Command::AddCursor)),
            button(res::str::actions())
                .id(id!(actions))
                .action(move || actions.execute(Command::Menu)),
        ))
        .spacing(Space::XS),
        view.id(id!(source)).grow(Dimension::Both),
        label(move || match editor.status() {
            Status::Loading => res::str::loading().format(),
            Status::Unavailable => res::str::unavailable().format(),
            Status::OutOfSync => res::str::out_of_sync().format(),
            Status::Ready(p) => res::str::position(res::str::Position {
                line: p.line as i64,
                column: p.column as i64,
                cursors: p.cursors as i64,
                bytes: editor.snapshot().text().len_bytes() as i64,
            })
            .format(),
        })
        .font(Font::Footnote)
        .id(id!(position)),
    ))
    .spacing(Space::S)
    .padding(Space::S)
    .grow(Dimension::Both)
}
