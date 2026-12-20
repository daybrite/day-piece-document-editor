// Copyright © The Daybrite Project, SPDX-License-Identifier: MPL-2.0
// Synthetic documents, extension authors and interface labels for browser tests.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium, webkit } from 'playwright'
import { zipSync, strToU8 } from 'fflate'
import { ExtensionRegistry } from './registry.js'

const registrations = new ExtensionRegistry()
assert.equal(registrations.languages.size, 0)
assert.equal(registrations.themes.size, 0)
const raw = strToU8(JSON.stringify({ scopeName: 'source.sample', patterns: [], fileTypes: ['smp'] }))
registrations.register('sample', raw)
assert.equal(registrations.detect('SAMPLE.SMP'), 'sample')
assert.throws(() => registrations.register('copy', raw))
registrations.enable('sample', false)
assert.equal(registrations.detect('a.smp'), 'plain')
registrations.remove('sample')
registrations.register('reinstalled', raw)
const manifest = strToU8(
  JSON.stringify({ contributes: { themes: [{ path: 'themes/main.json', id: 'test' }] } }),
)
const files = {
  'package.json': manifest,
  'themes/main.json': strToU8('{"include":"base.json","colors":{"editor.foreground":"#ffffff"}}'),
  'themes/base.json': strToU8('{/* JSONC */"colors":{"editor.background":"#000000"},}'),
}
registrations.register('theme', zipSync(files))
assert.deepEqual(registrations.themes.get('test').colors, {
  'editor.background': '#000000',
  'editor.foreground': '#ffffff',
})
for (const bytes of [
  strToU8('{'),
  strToU8('{"scopeName":"source.bad"}'),
  strToU8('{"name":"bad","tokenColors":[null]}'),
  strToU8('{"name":"bad","tokenColors":[{"settings":{},"scope":[1]}]}'),
  zipSync({ ...files, '../bad': raw }),
  zipSync({ ...files, 'themes/main.json': strToU8('{"include":"main.json"}') }),
  zipSync({ ...files, 'large.txt': new Uint8Array(16 * 1024 * 1024) }),
]) {
  assert.throws(() => registrations.register('broken', bytes))
  assert.equal(registrations.packs.size, 2)
}

const pack = await readFile(process.argv[2] || '../demo/resource/assets/extensions.zip', 'base64')
const fixture = new URL('../resource/assets/day-piece-document-editor/index.html', import.meta.url)
const custom = zipSync({
  'extension/package.json': strToU8(
    JSON.stringify({
      contributes: {
        languages: [{ id: 'fixture', extensions: ['.fixture'], configuration: 'config.json' }],
        grammars: [
          { language: 'fixture', scopeName: 'source.fixture', path: 'grammar.json' },
          { scopeName: 'fixture.injection', injectTo: ['source.fixture'], path: 'injection.json' },
        ],
      },
    }),
  ),
  'extension/config.json': strToU8(
    JSON.stringify({
      comments: { lineComment: '//' },
      brackets: [['{', '}']],
      folding: { markers: { start: '^#region', end: '^#end' } },
      wordPattern: '[a-z-]+',
    }),
  ),
  'extension/injection.json': strToU8(
    JSON.stringify({
      scopeName: 'fixture.injection',
      injectionSelector: 'L:source.fixture',
      patterns: [{ match: 'injected', name: 'keyword' }],
    }),
  ),
  'extension/grammar.json': strToU8(
    JSON.stringify({
      scopeName: 'source.fixture',
      patterns: [
        { begin: '/[*]', end: '[*]/', name: 'comment.block' },
        { match: 'mark', name: 'keyword' },
      ],
    }),
  ),
})
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(7000)
    const errors = []
    page.on('pageerror', (e) => {
      errors.push(e.message)
      console.log(e.message.slice(0, 240))
    })
    page.on('console', (m) => {
      if (m.type() === 'error') console.log(m.text().slice(0, 240))
    })
    await page.goto(fixture.href)
    const result = await page.evaluate(
      ({ pack, custom }) => {
        const data = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
        const r = (window.reg = new dayEditor.ExtensionRegistry())
        r.register('catalog', data(pack))
        r.register('custom', data(custom))
        r.register(
          'plist',
          new TextEncoder().encode(
            '<?xml version="1.0"?><plist version="1.0"><dict><key>scopeName</key><string>source.plisttest</string><key>patterns</key><array><dict><key>match</key><string>mark</string><key>name</key><string>keyword</string></dict></array></dict></plist>',
          ),
        )
        r.appearance('daylight', false)
        const ed = (window.ed = dayEditor.create(document.querySelector('main'), () => {}, r))
        window.loadDoc = (language, text) => {
          const opts = { language, label: 'Fixture' }
          ed.activate(ed.state(text, opts), opts)
        }
        window.loadDoc('fixture', '😀mark\n/*\nmark\n*/\nmark')
        return [r.detect('a.rs'), r.detect('fake.fixture'), r.languages.size, r.themes.size]
      },
      { pack, custom: Buffer.from(custom).toString('base64') },
    )
    assert.deepEqual(result.slice(0, 2), ['rust', 'fixture'])
    const ready = async () => {
      await page.locator('.cm-editor[data-syntax=ready],.cm-editor[data-syntax=unavailable]').waitFor()
      assert.equal(await page.locator('.cm-editor').getAttribute('data-syntax'), 'ready')
    }
    await ready()
    const color = (n) =>
      page
        .locator('.cm-line')
        .nth(n)
        .locator('.day-token')
        .first()
        .evaluate((el) => getComputedStyle(el).color)
    assert.equal(await color(0), 'rgb(129, 57, 186)')
    assert.notEqual(await color(0), await color(2))
    assert.equal(await color(0), await color(4))
    await page.evaluate(() => ed.view.dispatch({ changes: { from: 7, to: 9, insert: '  ' } }))
    await ready()
    assert.equal(await color(0), await color(2))
    await page.evaluate(() => ed.execute('undo'))
    await ready()
    assert.notEqual(await color(0), await color(2))
    await page.evaluate(() => ed.execute('comment'))
    assert.match(await page.locator('.cm-content').innerText(), /^\/\//)
    await page.evaluate(() => loadDoc('fixture', '#region\nwords\n#end'))
    await ready()
    assert.ok(await page.evaluate(() => ed.execute('toggleFold')))
    await page.locator('.cm-foldPlaceholder').waitFor()
    await page.evaluate(() => ed.execute('unfoldAll'))
    await page.evaluate(() => loadDoc('fixture', 'injected'))
    await ready()
    assert.equal(await color(0), 'rgb(129, 57, 186)')
    await page.evaluate(() => loadDoc('plisttest', 'mark'))
    await ready()
    assert.equal(await color(0), 'rgb(129, 57, 186)')
    // Reconcile a distant preview with a multiline construct that opened offscreen.
    await page.evaluate(() => {
      loadDoc('fixture', '/*\n' + 'mark\n'.repeat(4096) + '*/')
      ed.line(4096)
    })
    await page.locator('.cm-line').first().filter({ hasText: 'mark' }).waitFor()
    await ready()
    assert.notEqual(await color(0), 'rgb(129, 57, 186)')
    await page.evaluate(() => ed.view.dispatch({ changes: { from: 0, to: 2, insert: '  ' } }))
    await ready()
    assert.equal(await color(0), 'rgb(129, 57, 186)')
    for (const theme of await page.evaluate(() => Array.from(reg.themes.keys()))) {
      await page.evaluate((key) => {
        reg.appearance(key, false)
        ed.configure({ language: 'fixture', label: 'Test' })
      }, theme)
      await ready()
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
    }
    const langs = await page.evaluate(() => Array.from(reg.languages.keys()))
    for (const lang of langs) {
      await page.evaluate((l) => loadDoc(l, 'fn foo(x: int) { return "a" + 42; }\n// Test\n# Heading'), lang)
      try {
        await ready()
      } catch (e) {
        console.error(lang)
        throw e
      }
    }
    await page.evaluate(() => {
      window.Worker = class {
        constructor() {
          throw Error('Disabled')
        }
      }
      loadDoc('fixture', 'mark')
    })
    assert.equal(await page.locator('.cm-editor').getAttribute('data-syntax'), 'unavailable')
    await page.locator('.cm-content').press('x')
    assert.equal(await page.locator('.cm-content').innerText(), 'xmark')
    // Use the single-document protocol as the Rust controller does. Switching
    // grammar and theme must leave pending edits and undo history untouched.
    await page.reload()
    const mount = await page.evaluate((chunk) => {
      const request = dayEditor.request
      request({
        op: 'begin',
        language: 'rust',
        revision: 0,
        theme: 'forest',
        menuItems: ['undo'],
        custom: [],
        labels: { editor: 'Fixture', help: 'Fixture', actions: 'Commands', undo: 'Undo' },
      })
      request({ op: 'extension', chunk: chunk.slice(0, 100), end: false })
      request({ op: 'extension', chunk: chunk.slice(100), end: true })
      request({ op: 'append', text: 'fn main() {}' })
      return request({ op: 'mount', ack: 0 })
    }, pack)
    assert.ok(mount.catalog.languages.includes('rust'))
    assert.ok(mount.catalog.themes.includes('forest'))
    await ready()
    const read = (options) =>
      page.evaluate((opts) => dayEditor.request({ op: 'read', ack: 0, ...opts }), options)
    await page.locator('.cm-content').press('x')
    const switched = await read({ language: 'plain', theme: 'midnight' })
    assert.equal(switched.syntax, 'plain')
    assert.equal(switched.canUndo, true)
    assert.equal(switched.transactions.length, 1)
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'midnight')
    await read({ language: 'javascript', theme: 'daylight', commands: ['undo'] })
    await ready()
    assert.equal(await page.locator('.cm-content').innerText(), 'fn main() {}')
    assert.equal((await read({})).revision, 2)
    assert.deepEqual(errors, [])
    console.log(engine.name(), result, 'passed')
  } finally {
    await browser.close()
  }
}
