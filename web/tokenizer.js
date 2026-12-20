// Copyright © The Daybrite Project, SPDX-License-Identifier: MPL-2.0
// No networking. The tokenizer, its Oniguruma engine and all grammar sources are local.
import { loadWASM } from 'vscode-textmate/wasm'
import binary from 'vscode-textmate/release/wasm/vscode-textmate.wasm'

const moduleReady = loadWASM(binary)
let registry, grammar, tm, sources, syntax, request, checkpoints, suffix, line, stack, resume
const stride = 128
function expression(input, global = false) {
  if (!input) return null
  const pattern = typeof input === 'string' ? input : input.pattern
  if (!pattern || pattern.length > 2048) return null
  try {
    return new RegExp(pattern, (global ? 'g' : '') + (input.flags?.includes('i') ? 'i' : ''))
  } catch {
    return null
  }
}
async function configure(data) {
  tm = await moduleReady
  grammar?.dispose()
  registry?.dispose()
  sources = data.sources || sources
  registry = new tm.Registry({
    theme: data.theme,
    loadGrammar: async (scope) => {
      const g = sources.get(scope)
      return g ? tm.parseRawGrammar(g.source, g.path) : null
    },
    getInjections: (scope) =>
      Array.from(sources)
        .filter(([, g]) => g.injectTo?.includes(scope))
        .map(([k]) => k),
  })
  grammar = await registry.loadGrammar(data.scope)
  if (!grammar) throw Error('NoGrammar')
  const { indentationRules: i, folding: f, wordPattern } = data.config
  syntax = {
    up: expression(i?.increaseIndentPattern),
    down: expression(i?.decreaseIndentPattern),
    next: expression(i?.indentNextLinePattern),
    start: expression(f?.markers?.start),
    end: expression(f?.markers?.end),
    word: expression(wordPattern, true),
  }
  checkpoints = new Map([[1, tm.INITIAL]])
  suffix = new Map()
}
function remember(number, state) {
  // Always retain the document start. Bound the rest independently of file size.
  if (checkpoints.size >= 16384) {
    const keys = checkpoints.keys()
    keys.next()
    checkpoints.delete(keys.next().value)
  }
  checkpoints.set(number, state)
}
function begin(data) {
  request = data
  if (data.edit) {
    const { first, oldEnd, newEnd } = data.edit
    suffix.clear()
    for (const [n, state] of checkpoints) {
      if (n > first) checkpoints.delete(n)
      if (n > oldEnd) suffix.set(n + newEnd - oldEnd, state)
    }
  }
  line = 1
  for (const n of checkpoints.keys()) if (n <= data.from && n > line) line = n
  stack = checkpoints.get(line)
  // A long jump should paint immediately. Preview from a neutral state,
  // then replace it with the exact result after scanning the missing prefix.
  // Never cache provisional states or use them to satisfy a later request.
  resume = null
  if (data.from - line > 2048) {
    resume = { line, stack }
    line = data.from
    stack = tm.INITIAL
  }
  postMessage({ id: data.id, need: line })
}
function tokenize(data) {
  const { id, from, to } = request
  if (data.id !== id || line !== data.start) return
  const rows = []
  const time = performance.now()
  for (const text of data.lines) {
    const visible = line >= from
    if (!resume && (line % stride === 1 || visible)) remember(line, stack)
    if (text !== null) {
      const parsed = grammar.tokenizeLine2(text, stack, 25)
      if (!parsed.stoppedEarly) {
        stack = parsed.ruleStack
        if (visible) {
          const flags =
            (syntax.up?.test(text) || syntax.next?.test(text) ? 1 : 0) |
            (syntax.down?.test(text) ? 2 : 0) |
            (syntax.start?.test(text) ? 4 : 0) |
            (syntax.end?.test(text) ? 8 : 0)
          const words = []
          if (syntax.word) {
            syntax.word.lastIndex = 0
            for (let m; (m = syntax.word.exec(text)) && m[0].length && words.length < 4096;)
              words.push(m.index, syntax.word.lastIndex)
          }
          rows.push({ n: line, tokens: parsed.tokens, flags, words })
        }
      }
    }
    line++
    // An unchanged suffix with an identical incoming stack is valid again.
    if (!resume && suffix.has(line) && stack.equals(suffix.get(line))) {
      for (const [n, state] of suffix) if (n >= line) remember(n, state)
      suffix.clear()
      if (line < from) {
        let best = line
        for (const n of checkpoints.keys()) if (n <= from && n > best) best = n
        if (best !== line) {
          line = best
          stack = checkpoints.get(best)
          break
        }
      }
    }
    if (performance.now() - time > 35) break
  }
  const done = line > to
  if (!resume) remember(line, stack)
  const preview = done && !!resume
  if (preview) {
    line = resume.line
    stack = resume.stack
    resume = null
  }
  postMessage({
    id,
    rows,
    colors: done ? registry.getColorMap() : null,
    preview,
    need: done && !preview ? 0 : line,
  })
}
let serial = Promise.resolve()
self.onmessage = ({ data }) => {
  serial = serial
    .then(async () => {
      if (data.lines) return tokenize(data)
      if (data.scope) await configure(data)
      begin(data)
    })
    .catch(() => postMessage({ id: data.id, error: true }))
}
