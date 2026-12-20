// Copyright © The Daybrite Project
// SPDX-License-Identifier: MPL-2.0

use ropey::Rope;
use serde::Deserialize;

#[derive(Deserialize)]
pub(crate) struct Transaction {
    revision: u64,
    edits: Vec<Edit>,
}

#[derive(Deserialize)]
struct Edit {
    from: usize,
    to: usize,
    text: String,
}

/// A cheap persistent snapshot. Offsets from the browser are UTF-16 code
/// units, while the rope uses Unicode scalar indices. Never round a split pair.
#[derive(Clone)]
pub struct Document {
    revision: u64,
    text: Rope,
}

impl Document {
    /// Start at revision zero, normalizing CRLF and lone CR line endings to LF.
    pub fn new(text: &str) -> Self {
        let text = if text.contains('\r') {
            Rope::from_str(&text.replace("\r\n", "\n").replace('\r', "\n"))
        } else {
            Rope::from_str(text)
        };
        Self { revision: 0, text }
    }

    /// The last applied edit revision for this snapshot.
    pub fn revision(&self) -> u64 {
        self.revision
    }
    /// Read the normalized text. Use [`Rope::chunks`] to avoid flattening large documents.
    pub fn text(&self) -> &Rope {
        &self.text
    }

    fn index(&self, utf16: usize) -> Option<usize> {
        let i = self.text.try_utf16_cu_to_char(utf16).ok()?;
        (self.text.char_to_utf16_cu(i) == utf16).then_some(i)
    }

    pub(crate) fn apply(&mut self, revision: u64, transactions: Vec<Transaction>) -> Option<()> {
        // Apply the batch to a shared snapshot, committing only after every
        // edit validates. Changes within one transaction share old positions.
        let mut next = self.clone();
        for tx in transactions {
            if tx.revision != next.revision.checked_add(1)? {
                return None;
            }
            let mut limit = next.text.len_utf16_cu();
            for edit in tx.edits.into_iter().rev() {
                if edit.from > edit.to || edit.to > limit {
                    return None;
                }
                let start = next.index(edit.from)?;
                let end = next.index(edit.to)?;
                next.text.remove(start..end);
                next.text.insert(start, &edit.text);
                limit = edit.from;
            }
            next.revision = tx.revision;
        }
        if next.revision != revision {
            return None;
        }
        *self = next;
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Synthetic fixtures. Positions refer to UTF-16 code units after LF normalization.
    fn tx(revision: u64, edits: &[(usize, usize, &str)]) -> Transaction {
        Transaction {
            revision,
            edits: edits
                .iter()
                .map(|&(from, to, text)| Edit {
                    from,
                    to,
                    text: text.into(),
                })
                .collect(),
        }
    }

    #[test]
    fn unicode_multicursor_and_snapshot() {
        let mut doc = Document::new("a🦀\r\nβb");
        let old = doc.clone();
        doc.apply(
            2,
            vec![tx(1, &[(0, 1, "猫咪"), (4, 5, "c")]), tx(2, &[(2, 4, "!")])],
        )
        .unwrap();
        assert_eq!(doc.text(), "猫咪!\ncb");
        assert_eq!(old.text(), "a🦀\nβb");
        assert_eq!(doc.revision(), 2);
    }

    #[test]
    fn rejects_invalid_batches_atomically() {
        let mut doc = Document::new("a🦀b");
        for batch in [
            vec![tx(1, &[(0, 1, "z")]), tx(2, &[(2, 3, "")])],
            vec![tx(1, &[(0, 3, ""), (1, 4, "")])],
            vec![tx(2, &[(0, 1, "")])],
            vec![tx(1, &[(0, 99, "")])],
        ] {
            assert!(doc.apply(2, batch).is_none());
            assert_eq!(doc.revision(), 0);
            assert_eq!(doc.text(), "a🦀b");
        }
    }
}
