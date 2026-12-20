// Copyright © The Daybrite Project, SPDX-License-Identifier: MPL-2.0
// Extensions are data. Only read declared assets in memory, never resolve URLs or run scripts.
import { unzipSync } from 'fflate'
import { parse } from 'jsonc-parser'

function check(test) {
  if (!test) throw Error('InvalidExtension')
}
const text = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes)
const hex = (v) => typeof v === 'string' && /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(v)
function json(s) {
  const errors = []
  let value
  try {
    value = JSON.parse(s)
  } catch {
    value = parse(s, errors, { allowTrailingComma: true })
  }
  check(!errors.length && value && typeof value === 'object' && !Array.isArray(value))
  return value
}
function safePath(s) {
  check(typeof s === 'string' && !/[:\\\0]/.test(s) && !s.startsWith('/') && !s.split('/').includes('..'))
  const path = s.replace(/^(\.\/)+/, '')
  check(path.length > 0)
  return path
}
function id(s) {
  check(
    typeof s === 'string' &&
      s.length <= 100 &&
      s.trim() &&
      !(s in Object.prototype) &&
      !/[\0-\x1f]/.test(s) &&
      s !== 'plain' &&
      s !== 'system',
  )
  return s
}
function decodeGrammar(source) {
  if (source.trimStart().startsWith('<')) {
    const scope = /<key>\s*scopeName\s*<\/key>\s*<string>([^<]+)<\/string>/.exec(source)?.[1]
    check(scope && /<plist[\s>]/.test(source))
    return { scopeName: scope, source, path: 'grammar.tmLanguage' }
  }
  const data = json(source)
  check(typeof data.scopeName === 'string' && Array.isArray(data.patterns))
  return {
    scopeName: data.scopeName,
    source: JSON.stringify(data),
    path: 'grammar.json',
    name: data.name,
    files: data.fileTypes,
  }
}
function theme(raw, meta, read, depth = 0) {
  check(!raw.colors || (typeof raw.colors === 'object' && !Array.isArray(raw.colors)))
  check(depth < 8 && (raw.colors || raw.tokenColors || raw.include))
  const parent = raw.include ? theme(json(read(raw.include)), meta, read, depth + 1) : null
  const colors = { ...parent?.colors }
  for (const [key, value] of Object.entries(raw.colors || {})) if (hex(value)) colors[key] = value
  const rules = raw.tokenColors || []
  check(Array.isArray(rules) && rules.length + (parent?.rules.length || 0) < 8192)
  for (const r of rules) {
    check(r?.settings && typeof r.settings === 'object' && !Array.isArray(r.settings))
    check(
      r.scope == null ||
        typeof r.scope === 'string' ||
        (Array.isArray(r.scope) && r.scope.every((s) => typeof s === 'string')),
    )
    for (const k of ['foreground', 'background', 'fontStyle'])
      check(r.settings[k] == null || typeof r.settings[k] === 'string')
  }
  return {
    colors,
    rules: [...(parent?.rules || []), ...rules],
    dark: meta.uiTheme
      ? ['vs-dark', 'hc-black'].includes(meta.uiTheme)
      : ['dark', 'hc', 'hc-dark'].includes(raw.type) ||
        (!raw.type && parseInt(colors['editor.background']?.slice(1, 3), 16) < 128),
  }
}
function parseBundle(bytes) {
  check(bytes.byteLength > 0 && bytes.byteLength <= 8 * 1024 * 1024)
  let expanded = bytes.byteLength
  const languages = new Map(),
    grammars = new Map(),
    themes = new Map()
  function addTheme(raw, meta = {}, read = () => check(false)) {
    const key = id(meta.id || meta.label || raw.name)
    check(!themes.has(key) && typeof (meta.label || raw.name || key) === 'string')
    themes.set(key, {
      id: key,
      label: meta.label?.startsWith('%') ? key : meta.label || raw.name || key,
      ...theme(raw, meta, read),
    })
  }
  if (bytes[0] === 80 && bytes[1] === 75) {
    const paths = new Set()
    expanded = 0
    const files = unzipSync(bytes, {
      filter: (entry) => {
        check(!paths.has(entry.name) && paths.size < 512)
        paths.add(entry.name)
        check(entry.compression !== 0 || entry.size === entry.originalSize)
        check((expanded += entry.originalSize) <= 16 * 1024 * 1024)
        safePath(entry.name)
        check(!entry.name.split('/').some((k) => k in Object.prototype))
        return /\.(?:jsonc?|tmLanguage|plist)$/i.test(entry.name)
      },
    })
    for (const path of Object.keys(files).filter((p) => /^(?:[^/]+\/)?package\.json$/.test(p))) {
      const base = path.slice(0, -12)
      const read = (rel) => {
        const file = files[base + safePath(rel)]
        check(file)
        return text(file)
      }
      const c = json(text(files[path])).contributes
      if (!c) continue
      for (const l of c.languages || []) {
        const key = id(l.id)
        for (const list of [l.extensions, l.filenames, l.aliases])
          check(list == null || (Array.isArray(list) && list.every((v) => typeof v === 'string')))
        const prior = languages.get(key)
        languages.set(key, {
          id: key,
          label: l.aliases?.[0] || prior?.label || key,
          scope: prior?.scope,
          extensions: [...(prior?.extensions || []), ...(l.extensions || [])],
          filenames: [...(prior?.filenames || []), ...(l.filenames || [])],
          config: l.configuration ? json(read(l.configuration)) : prior?.config || {},
        })
      }
      for (const g of c.grammars || []) {
        const raw = decodeGrammar(read(g.path))
        check(
          raw.scopeName === g.scopeName &&
            (!grammars.has(g.scopeName) || grammars.get(g.scopeName).source === raw.source),
        )
        check(!g.injectTo || (Array.isArray(g.injectTo) && g.injectTo.every((s) => typeof s === 'string')))
        grammars.set(id(g.scopeName), { ...raw, injectTo: g.injectTo || [] })
        if (g.language && languages.has(g.language)) languages.get(g.language).scope = g.scopeName
      }
      for (const t of c.themes || []) {
        const file = safePath(t.path)
        const root = file.slice(0, file.lastIndexOf('/') + 1)
        addTheme(json(read(file)), t, (p) => read(root + safePath(p)))
      }
    }
  } else {
    const source = text(bytes)
    if (!source.trimStart().startsWith('<') && !json(source).scopeName) addTheme(json(source))
    else {
      const raw = decodeGrammar(source)
      const scope = id(raw.scopeName),
        key = id(scope.replace(/^(source|text)\./, ''))
      grammars.set(scope, raw)
      languages.set(key, {
        id: key,
        label: raw.name || key,
        scope,
        config: {},
        filenames: [],
        extensions: (raw.files || []).map((v) => (v.startsWith('.') ? v : '.' + v)),
      })
    }
  }
  for (const [key, l] of languages) {
    if (!l.scope) languages.delete(key)
    check(
      typeof l.label === 'string' &&
        [l.extensions, l.filenames].every((a) => Array.isArray(a) && a.every((v) => typeof v === 'string')),
    )
  }
  check(languages.size + themes.size > 0)
  return { languages, grammars, themes, expanded }
}

const chrome = {
  'editor.background': 'paper',
  'editor.foreground': 'ink',
  'sideBar.background': 'panel',
  'editorGroupHeader.tabsBackground': 'toolbar',
  descriptionForeground: 'muted',
  'panel.border': 'edge',
  focusBorder: 'accent',
  'list.activeSelectionBackground': 'tint',
  'list.hoverBackground': 'hover',
  'editor.lineHighlightBackground': 'active',
  'editor.selectionBackground': 'selection',
}
export class ExtensionRegistry {
  constructor() {
    this.packs = new Map()
    this.rebuild()
  }
  rebuild() {
    this.languages = new Map()
    this.grammars = new Map()
    this.themes = new Map()
    for (const pack of this.packs.values())
      if (pack.enabled) {
        for (const kind of ['languages', 'grammars', 'themes'])
          for (const [k, v] of pack[kind]) this[kind].set(k, v)
      }
    this.version = (this.version || 0) + 1
  }
  register(key, bytes) {
    const pack = parseBundle(bytes)
    check(!this.packs.has(key) && this.packs.size < 128)
    let total = pack.expanded
    for (const existing of this.packs.values()) total += existing.expanded
    check(total <= 32 * 1024 * 1024)
    for (const existing of this.packs.values())
      for (const kind of ['languages', 'grammars', 'themes'])
        for (const name of pack[kind].keys()) check(!existing[kind].has(name))
    pack.enabled = true
    this.packs.set(key, pack)
    this.rebuild()
    return pack
  }
  enable(key, enabled) {
    this.packs.get(key).enabled = enabled
    this.rebuild()
  }
  remove(key) {
    this.packs.delete(key)
    this.rebuild()
  }
  detect(name) {
    name = name.toLowerCase()
    let best = 'plain',
      length = 0
    for (const l of this.languages.values()) {
      if (l.filenames.some((f) => name === f.toLowerCase())) return l.id
      for (const suffix of l.extensions)
        if (suffix.length > length && name.endsWith(suffix.toLowerCase())) {
          best = l.id
          length = suffix.length
        }
    }
    return best
  }
  appearance(key, dark, overrides = {}) {
    const root = document.documentElement
    const picked = this.themes.get(key) || [...this.themes.values()].find((t) => t.dark === dark)
    root.classList.toggle('dark', picked?.dark ?? dark)
    root.dataset.theme = picked?.id || 'system'
    for (const [k, v] of Object.entries(chrome)) {
      const value = picked?.colors[k]
      if (value) root.style.setProperty('--' + v, value)
      else root.style.removeProperty('--' + v)
    }
    const styles = getComputedStyle(root)
    for (const prop of ['keyword', 'string', 'highlight']) {
      root.style.removeProperty('--' + prop)
      if (hex(overrides[prop])) root.style.setProperty('--' + prop, overrides[prop])
    }
    const get = (name) => styles.getPropertyValue('--' + name).trim()
    const rules =
      picked?.rules ||
      ['keyword, storage', 'string', 'comment', 'constant.numeric', 'entity.name'].map((scope, n) => ({
        scope,
        settings: { foreground: get(['keyword', 'string', 'muted', 'number', 'name'][n]) },
      }))
    const extra = []
    for (const [prop, scope] of [
      ['keyword', 'keyword, storage'],
      ['string', 'string'],
    ]) {
      if (hex(overrides[prop])) extra.push({ scope, settings: { foreground: overrides[prop] } })
      else {
        const value = rules.find((r) => String(r.scope).split(/,\s*/).includes(prop))?.settings?.foreground
        if (hex(value)) root.style.setProperty('--' + prop, value)
      }
    }
    this.theme = {
      settings: [{ settings: { foreground: get('ink'), background: get('paper') } }, ...rules, ...extra],
    }
    this.themeKey = JSON.stringify([this.version, picked?.id, dark, overrides])
  }
}
