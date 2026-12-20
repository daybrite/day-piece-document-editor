// Copyright © The Daybrite Project, SPDX-License-Identifier: MPL-2.0
import { EditorState, Facet, StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, keymap } from '@codemirror/view'
import {
  bracketMatching,
  foldService,
  foldKeymap,
  codeFolding,
  indentService,
  getIndentUnit,
} from '@codemirror/language'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'

const updateTokens = StateEffect.define()
const hints = StateField.define({
  create: () => new Map(),
  update(value, tr) {
    return (
      tr.effects.find((e) => e.is(updateTokens))?.value.hints ||
      (tr.docChanged || tr.startState.facet(settings)?.key !== tr.state.facet(settings)?.key
        ? new Map()
        : value)
    )
  },
})
const settings = Facet.define({ combine: (values) => values[0] })
let workerURL
function makeWorker() {
  workerURL ||= URL.createObjectURL(new Blob([DAY_WORKER], { type: 'text/javascript' }))
  return new Worker(workerURL)
}
function style(meta, colors) {
  const fg = (meta >>> 15) & 511,
    bg = meta >>> 24,
    flags = (meta >>> 11) & 15
  const css = []
  const valid = (c) => /^#[\da-f]{6}([\da-f]{2})?$/i.test(c)
  if (fg !== 1 && valid(colors[fg])) css.push('color:' + colors[fg])
  if (bg !== 2 && valid(colors[bg])) css.push('background-color:' + colors[bg])
  if (flags & 1) css.push('font-style:italic')
  if (flags & 2) css.push('font-weight:bold')
  if (flags & 12)
    css.push('text-decoration:' + (flags & 4 ? 'underline ' : '') + (flags & 8 ? 'line-through' : ''))
  return css.join(';')
}
const renderer = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view
      this.job = 0
      this.marks = Decoration.none
      this.start()
    }
    update(u) {
      const incoming = u.transactions.flatMap((t) => t.effects).find((e) => e.is(updateTokens))
      if (incoming) this.marks = incoming.value.marks
      if (u.docChanged) this.marks = this.marks.map(u.changes)
      if (u.docChanged || u.viewportChanged || u.state.facet(settings) !== u.startState.facet(settings))
        this.start(u)
    }
    start(u) {
      const view = this.view,
        { doc } = view.state
      const { registry, key, language } = view.state.facet(settings)
      const config = registry.languages.get(language)
      const reset = this.key !== key || this.registry !== registry
      if (!reset && !u?.docChanged && !u?.viewportChanged) return
      if (!config || !config.scope) {
        this.destroy()
        this.key = key
        this.marks = Decoration.none
        view.dom.dataset.syntax = 'plain'
        return
      }
      if (!reset && !this.worker) return
      const from = Math.max(1, doc.lineAt(view.viewport.from).number - 24)
      const to = Math.min(doc.lines, doc.lineAt(view.viewport.to).number + 80, from + 2000)
      if (!reset && !u?.docChanged && this.from === from && this.to === to) return
      const message = { id: ++this.job, from, to }
      if (reset) {
        this.destroy()
        this.key = key
        this.registry = registry
        this.marks = Decoration.none
        Object.assign(message, {
          sources: registry.grammars,
          theme: registry.theme,
          scope: config.scope,
          config: config.config,
        })
        try {
          const worker = (this.worker = makeWorker())
          worker.onmessage = (e) => {
            if (this.worker === worker) this.receive(e.data)
          }
          worker.onerror = () => {
            if (this.worker === worker) this.fail()
          }
        } catch {
          this.fail()
          return
        }
      } else if (u?.docChanged) {
        let first = Infinity,
          oldEnd,
          newEnd
        u.changes.iterChangedRanges((a, b, c, d) => {
          first = Math.min(first, u.startState.doc.lineAt(a).number)
          oldEnd = u.startState.doc.lineAt(b).number
          newEnd = doc.lineAt(d).number
        })
        message.edit = { first, oldEnd, newEnd }
      }
      this.from = from
      this.to = to
      this.rows = []
      view.dom.dataset.syntax = 'loading'
      this.send(message)
    }
    send(data) {
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.fail(), 5000)
      this.worker.postMessage(data)
    }
    receive(data) {
      if (this.job !== data.id) return
      clearTimeout(this.timer)
      if (data.error) {
        this.fail()
        return
      }
      const view = this.view,
        doc = view.state.doc
      if (data.rows?.length) this.rows.push(...data.rows)
      if (data.need && !data.preview) {
        const lines = []
        let size = 0
        for (let n = data.need; n <= this.to && lines.length < 512 && size < 131072; n++) {
          const line = doc.line(n)
          lines.push(line.length > 20000 ? null : line.text)
          size += line.length
        }
        this.send({ id: data.id, start: data.need, lines })
        return
      }
      const ranges = [],
        meta = new Map(),
        styles = new Map()
      for (const row of this.rows) {
        const line = doc.line(row.n)
        meta.set(row.n, { flags: row.flags, words: row.words })
        const tokens = row.tokens
        for (let i = 0; i < tokens.length; i += 2) {
          const start = tokens[i],
            end = Math.min(tokens[i + 2] ?? line.length, line.length)
          if (start >= end) continue
          const code = tokens[i + 1]
          if (!styles.has(code)) styles.set(code, style(code, data.colors))
          const css = styles.get(code)
          if (css)
            ranges.push(
              Decoration.mark({ class: 'day-token', attributes: { style: css } }).range(
                line.from + start,
                line.from + end,
              ),
            )
        }
      }
      this.rows = []
      view.dom.dataset.syntax = data.preview ? 'preview' : 'ready'
      view.dispatch({ effects: updateTokens.of({ marks: Decoration.set(ranges), hints: meta }) })
      if (data.preview) this.receive({ id: data.id, need: data.need })
    }
    fail() {
      this.destroy()
      this.view.dom.dataset.syntax = 'unavailable'
      this.view.dom.dispatchEvent(new CustomEvent('day-syntax-error', { bubbles: true }))
    }
    destroy() {
      clearTimeout(this.timer)
      this.worker?.terminate()
      this.worker = null
    }
  },
  { decorations: (v) => v.marks },
)

const pairs = (items) =>
  (Array.isArray(items) ? items : [])
    .map((p) => (Array.isArray(p) ? p : [p?.open, p?.close]))
    .filter(([a, b]) => typeof a === 'string' && a.length === 1 && typeof b === 'string' && b.length === 1)
const legal = new Map([
  ['{', '}'],
  ['[', ']'],
  ['(', ')'],
  ['<', '>'],
  ['"', '"'],
  ["'", "'"],
  ['\x60', '\x60'],
])
export function support(registry, language) {
  const config = registry.languages.get(language)?.config || {}
  const brackets = pairs(config.brackets).filter(([a, b]) => a !== b && legal.get(a) === b)
  const close = pairs(config.autoClosingPairs)
    .filter(([a, b]) => legal.get(a) === b)
    .map((p) => p[0])
  const surround = new Map(pairs(config.surroundingPairs))
  const tokens = {},
    line = config.comments?.lineComment,
    block = config.comments?.blockComment
  if (typeof line === 'string') tokens.line = line
  if (Array.isArray(block) && block.length === 2 && block.every((s) => typeof s === 'string'))
    tokens.block = { open: block[0], close: block[1] }
  return [
    settings.of({ registry, language, key: JSON.stringify([language, registry.version, registry.themeKey]) }),
    EditorState.languageData.of(() => [{ commentTokens: tokens, closeBrackets: { brackets: close } }]),
    bracketMatching(brackets.length ? { brackets: brackets.flat().join('') } : {}),
    EditorView.inputHandler.of((view, from, to, text) => {
      if (!surround.has(text) || from === to || view.composing || view.state.readOnly) return false
      const { state } = view
      const changes = state.replaceSelection(text + state.sliceDoc(from, to) + surround.get(text))
      if (state.selection.ranges.length !== 1) return false
      view.dispatch(changes, { userEvent: 'input.type' })
      return true
    }),
    close.length ? [closeBrackets(), keymap.of(closeBracketsKeymap)] : [],
    indentService.of((ctx, pos) => {
      const doc = ctx.state.doc,
        n = doc.lineAt(pos).number
      if (n < 2) return null
      const info = ctx.state.field(hints),
        prev = doc.line(n - 1)
      const up = info.get(n - 1)?.flags & 1 || brackets.some(([a]) => prev.text.trimEnd().endsWith(a))
      const down =
        info.get(n)?.flags & 2 || brackets.some(([, b]) => doc.line(n).text.trimStart().startsWith(b))
      return Math.max(
        0,
        ctx.lineIndent(prev.from) + (Number(!!up) - Number(!!down)) * getIndentUnit(ctx.state),
      )
    }),
    foldService.of((state, pos, end) => {
      const n = state.doc.lineAt(pos).number,
        info = state.field(hints)
      if (!(info.get(n)?.flags & 4)) return null
      let level = 1
      for (let i = n + 1; info.has(i); i++) {
        if (info.get(i).flags & 4) level++
        if (info.get(i).flags & 8 && !--level) return { from: end, to: state.doc.line(i).to }
      }
      return null
    }),
    codeFolding(),
    keymap.of(foldKeymap),
    EditorView.domEventHandlers({
      dblclick(event, view) {
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
        if (pos == null || event.altKey || event.shiftKey) return false
        const line = view.state.doc.lineAt(pos)
        const words = view.state.field(hints).get(line.number)?.words || []
        for (let i = 0; i < words.length; i += 2)
          if (pos >= line.from + words[i] && pos < line.from + words[i + 1]) {
            view.dispatch({ selection: { anchor: line.from + words[i], head: line.from + words[i + 1] } })
            return true
          }
        return false
      },
    }),
  ]
}
export const syntaxRuntime = [hints, renderer]
