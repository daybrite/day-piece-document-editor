// Copyright © The Daybrite Project
// SPDX-License-Identifier: MPL-2.0

import {Compartment, EditorSelection, EditorState, Text} from '@codemirror/state'
import {Decoration, EditorView, MatchDecorator, ViewPlugin, drawSelection, highlightActiveLine, highlightActiveLineGutter,
  keymap, lineNumbers} from '@codemirror/view'
import {defaultKeymap, historyKeymap, history, undo, redo, undoDepth, redoDepth,
  addCursorBelow, simplifySelection, copyLineDown, toggleLineComment, selectAll} from '@codemirror/commands'
import {indentUnit, HighlightStyle, syntaxHighlighting, bracketMatching, indentOnInput} from '@codemirror/language'
import {tags} from '@lezer/highlight'
import {rust} from '@codemirror/lang-rust'
import {javascript} from '@codemirror/lang-javascript'
import {markdown} from '@codemirror/lang-markdown'
import {python} from '@codemirror/lang-python'
import {html} from '@codemirror/lang-html'
import {css} from '@codemirror/lang-css'
import {yaml} from '@codemirror/lang-yaml'
import {sql} from '@codemirror/lang-sql'
import {xml} from '@codemirror/lang-xml'
import {java} from '@codemirror/lang-java'
import {go} from '@codemirror/lang-go'
import {cpp} from '@codemirror/lang-cpp'
import {search, SearchQuery, setSearchQuery, findNext, findPrevious, replaceNext, replaceAll,
  selectMatches, selectNextOccurrence} from '@codemirror/search'
import {indentMore, indentLess, moveLineUp, moveLineDown} from '@codemirror/commands'
import {json} from '@codemirror/lang-json'

const main = document.querySelector('main')
const menu = document.getElementById('menu')
const help = document.getElementById('help')
const languages = {rust, javascript, json, markdown, html, css, python, xml, sql, yaml, cpp, go, java,
  typescript: () => javascript({typescript:true}), plain: () => []}
const commands = {undo, redo, indentMore, indentLess, moveLineUp, moveLineDown, selectNextOccurrence, addCursor: addCursorBelow, singleCursor: simplifySelection,
  duplicate: copyLineDown, comment: toggleLineComment, selectAll}
const colors = HighlightStyle.define([
  {tag: tags.heading, class: 'day-heading'},
  {tag: tags.strong, fontWeight: 'bold'},
  {tag: tags.emphasis, fontStyle: 'italic'},
  {tag: [tags.link, tags.url], color: 'var(--accent)', textDecoration: 'underline'},
  {tag: [tags.monospace, tags.tagName], color: 'var(--string)'},
  {tag: [tags.processingInstruction, tags.meta], color: 'var(--muted)' },
  {tag: [tags.keyword, tags.modifier, tags.bool], color: 'var(--keyword)'},
  {tag: [tags.string, tags.character], color: 'var(--string)'},
  {tag: [tags.number, tags.integer], color: 'var(--number)'},
  {tag: [tags.typeName, tags.function(tags.variableName), tags.propertyName], color: 'var(--name)'},
  {tag: tags.comment, color: 'var(--muted)', fontStyle: 'italic'}
])
let view, settings, revision = 0, pending = [], actions = [], chunks = [], notified = false

// The native channel only wakes the Rust reader. The same request/reply
// protocol also runs in a same-origin iframe without a message shim.
function notify() {
  if (notified || !window.dayMessage) return
  notified = true
  queueMicrotask(() => {
    Promise.resolve(window.dayMessage('editor', '')).catch(() => { notified = false })
  })
}
function changed(update) {
  if (update.docChanged) {
    const edits = []
    update.changes.iterChanges((from, to, _start, _end, text) =>
      edits.push({from, to, text: text.toString()}))
    pending.push({revision: ++revision, edits})
  }
  if (update.startState.selection.ranges.length !== update.state.selection.ranges.length) {
    const count = update.state.selection.ranges.length
    // Do not dispatch inside an update listener.
    queueMicrotask(() => {
      if (view === update.view) view.dispatch({effects:
        EditorView.announce.of(settings.labels.cursorCount + ' ' + count)})
    })
  }
  if (update.docChanged || update.selectionSet) notify()
}

function closeMenu(focus = true) {
  menu.hidden = true
  if (focus) view.focus()
}
function openMenu(x, y) {
  const pos = view.coordsAtPos(view.state.selection.main.head)
  menu.hidden = false
  const left = x ?? pos?.left ?? 8, top = y ?? pos?.bottom ?? 8
  menu.style.left = Math.max(8, Math.min(left, innerWidth - menu.offsetWidth - 8)) + 'px'
  menu.style.top = Math.max(8, Math.min(top, innerHeight - menu.offsetHeight - 8)) + 'px'
  menu.firstElementChild.focus()
}
function run(command) {
  if (command === 'menu') { openMenu(); return }
  closeMenu()
  if (typeof command === 'object') {
    const doc = view.state.doc
    const pos = doc.line(Math.max(1, Math.min(doc.lines, command.line))).from
    view.dispatch({selection: EditorSelection.cursor(pos), scrollIntoView: true})
  } else commands[command](view)
}
menu.addEventListener('keydown', event => {
  const items = Array.from(menu.children)
  const at = items.indexOf(document.activeElement)
  const next = {ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1}[event.key]
  if (next !== undefined) items[(next + items.length) % items.length].focus()
  else if (event.key === 'Escape' || event.key === 'Tab') closeMenu()
  else return
  event.preventDefault()
})
document.addEventListener('pointerdown', e => {
  if (!menu.hidden && !menu.contains(e.target)) closeMenu(false)
}, true)
window.addEventListener('blur', () => closeMenu(false))
window.addEventListener('resize', () => closeMenu(false))

// Keep the regular expression fixed. Application vocabulary is always data.
// MatchDecorator rescans edited lines and text newly entering the viewport.
function highlights(words) {
  if (!words?.length) return []
  const wanted = new Set(words)
  const mark = Decoration.mark({class: 'day-highlight'})
  const matcher = new MatchDecorator({
    regexp: /[\p{ID_Start}_][\p{ID_Continue}]*/gu,
    decoration: match => wanted.has(match[0]) ? mark : null
  })
  return ViewPlugin.fromClass(class {
    constructor(editor) { this.marks = matcher.createDeco(editor) }
    update(update) { this.marks = matcher.updateDeco(update, this.marks) }
  }, {decorations: plugin => plugin.marks})
}

function mount() {
  const {labels, language, wrap, menuItems} = settings
  document.title = labels.editor
  help.textContent = labels.help
  menu.setAttribute('aria-label', labels.actions)
  menu.replaceChildren()
  function addItem(label, activate) {
    const item = document.createElement('button')
    item.setAttribute('role', 'menuitem')
    item.tabIndex = -1
    item.textContent = label
    item.onclick = activate
    menu.append(item)
  }
  for (const command of menuItems) addItem(labels[command], () => run(command))
  settings.custom.forEach((label, index) => addItem(label, () => {
    closeMenu()
    actions.push(index)
    notify()
  }))
  const doc = Text.of(chunks.join('').split('\n'))
  chunks = []
  view = new EditorView({
    parent: main, doc,
    extensions: [
      highlights(settings.highlights), languages[language](), syntaxHighlighting(colors), bracketMatching(), indentOnInput(),
      EditorState.allowMultipleSelections.of(true), history(), drawSelection(),
      lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(),
      wrap ? EditorView.lineWrapping : [],
      EditorView.contentAttributes.of({'aria-label': labels.editor, 'aria-describedby': 'help',
        'aria-haspopup': 'menu', spellcheck: String(!!settings.spellcheck), autocorrect: 'off', autocapitalize: 'off'}),
      EditorView.clickAddsSelectionRange.of(event => event.altKey),
      EditorView.updateListener.of(changed),
      EditorView.domEventHandlers({
        contextmenu(event, editor) {
          // Leave touch selection, paste and system assistive gestures available.
          if (settings.spellcheck || event.shiftKey || event.pointerType === 'touch' ||
              (matchMedia('(pointer: coarse)').matches && event.button !== 2)) return false
          event.preventDefault()
          const at = editor.posAtCoords({x: event.clientX, y: event.clientY})
          if (at != null && editor.state.selection.ranges.length === 1 &&
              !editor.state.selection.ranges.some(r => at >= r.from && at <= r.to))
            editor.dispatch({selection: EditorSelection.cursor(at)})
          openMenu(event.clientX, event.clientY)
          return true
        }
      }),
      keymap.of([
        {key: 'Shift-F10', run() { openMenu(); return true }},
        {key: 'ContextMenu', run() { openMenu(); return true }},
        ...historyKeymap, ...defaultKeymap
      ])
    ]
  })
}

function request(input) {
  if (input.op === 'begin') {
    view?.destroy()
    view = null
    settings = input
    menu.hidden = true
    document.documentElement.classList.toggle('dark', input.dark)
    revision = input.revision
    chunks = []
    actions = []
    pending = []
    notified = false
    return true
  }
  if (input.op === 'append') {
    chunks.push(input.text)
    return true
  }
  if (input.op === 'mount') mount()
  if (!view) return null
  if (input.dark !== undefined) document.documentElement.classList.toggle('dark', input.dark)
  for (const command of input.commands ?? []) run(command)
  notified = false
  // Keep each transaction until Rust acknowledges it, including edits made
  // during an in-flight evaluation. Positions refer to the pre-edit document.
  pending = pending.filter(tx => tx.revision > input.ack)
  const state = view.state, head = state.selection.main.head, line = state.doc.lineAt(head)
  return {revision, actions: actions.splice(0), transactions: pending.slice(), line: line.number, column: head - line.from + 1,
    cursors: state.selection.ranges.length, lines: state.doc.lines,
    canUndo: undoDepth(state) > 0, canRedo: redoDepth(state) > 0}
}

// A second, independent entry point for applications with multiple documents.
// A tab retains an immutable EditorState (including history), never a hidden DOM.
function create(parent, onUpdate) {
  const preferences = new Compartment()
  function config(options) {
    const {language, wrap, numbers, spellcheck, label, indent, words, phrases} = options
    const parser = Object.prototype.hasOwnProperty.call(languages, language) ? languages[language] : languages.plain
    const size = [2, 4, 8].includes(indent) ? indent : 4
    return [parser(), highlights(words), numbers ? lineNumbers() : [], wrap ? EditorView.lineWrapping : [],
      EditorState.tabSize.of(size), indentUnit.of(' '.repeat(size)),
      EditorView.contentAttributes.of({'aria-label':label, spellcheck:String(!!spellcheck),
        autocapitalize:spellcheck ? 'sentences' : 'off', autocorrect:spellcheck ? 'on' : 'off'}),
      EditorState.phrases.of(phrases || {})]
  }
  function state(text, options) {
    return EditorState.create({doc:text, extensions:[
      preferences.of(config(options)), history(), search(), syntaxHighlighting(colors),
      bracketMatching(), indentOnInput(), drawSelection(), highlightActiveLine(), highlightActiveLineGutter(),
      EditorState.allowMultipleSelections.of(true), EditorView.clickAddsSelectionRange.of(e => e.altKey),
      keymap.of([{key:'Mod-d',run:selectNextOccurrence}, ...historyKeymap, ...defaultKeymap]),
      EditorView.updateListener.of(update => {
        if (update.docChanged || update.selectionSet) onUpdate(update.state, update.docChanged)
      })
    ]})
  }
  const editor = new EditorView({parent})
  return {
    view: editor, state,
    configure(options) {
      editor.dispatch({effects:preferences.reconfigure(config(options))})
    },
    activate(snapshot, options) {
      editor.setState(snapshot)
      this.configure(options)
      editor.requestMeasure()
    },
    execute(name) {
      if (!Object.prototype.hasOwnProperty.call(commands, name)) return false
      editor.focus()
      return commands[name](editor)
    },
    line(n) {
      const doc = editor.state.doc
      const at = doc.line(Math.max(1, Math.min(doc.lines, Math.floor(n) || 1))).from
      editor.dispatch({selection:{anchor:at}, scrollIntoView:true})
      editor.focus()
    },
    query(options, action) {
      const q = new SearchQuery(options)
      if (!q.valid) return -1
      editor.dispatch({effects:setSearchQuery.of(q)})
      const cmd = {next:findNext, prev:findPrevious, replace:replaceNext, all:replaceAll, select:selectMatches}[action]
      if (typeof cmd === 'function') cmd(editor)
      const cursor = q.getCursor(editor.state)
      let count = 0
      while (count <= 9999 && !cursor.next().done) count++
      return count
    }
  }
}
window.dayEditor = {request, create, languages:Object.keys(languages)}
