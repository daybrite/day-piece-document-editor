// Copyright © The Daybrite Project, SPDX-License-Identifier: MPL-2.0
import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'
const out = '../resource/assets/day-piece-document-editor/'
const options = { bundle: true, minify: true, metafile: true, target: 'es2020' }
const worker = await build({
  ...options,
  entryPoints: ['tokenizer.js'],
  write: false,
  loader: { '.wasm': 'binary' },
})
const page = await build({
  ...options,
  entryPoints: ['editor.js'],
  outfile: out + 'editor.js',
  define: { DAY_WORKER: JSON.stringify(worker.outputFiles[0].text) },
  banner: {
    js: '/*! Day editor adapter © The Daybrite Project, SPDX-License-Identifier: MPL-2.0. Third-party notices in LICENSES.txt. */',
  },
})
const packages = new Set()
for (const build of [worker, page])
  for (const file of Object.keys(build.metafile.inputs)) {
    const dir = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)
    if (dir) packages.add(dir[1])
  }
let notices = ''
for (const dir of [...packages].sort()) {
  const { name, version, license } = JSON.parse(await readFile(dir + '/package.json', 'utf8'))
  const text = await readFile(dir + '/LICENSE', 'utf8').catch(() => readFile(dir + '/LICENSE.md', 'utf8'))
  notices += name + ' ' + version + ' (' + license + ')\n' + text.trim() + '\n\n'
  if (name === 'vscode-textmate') notices += (await readFile(dir + '/ThirdPartyNotices.txt', 'utf8')) + '\n'
}
// Normalize upstream whitespace so checkout line endings do not affect the inventory.
await writeFile(out + 'LICENSES.txt', notices.replace(/[ \t\r]+$/gm, '').replaceAll('\r\n', '\n').trimEnd() + '\n')
