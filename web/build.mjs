// Copyright © The Daybrite Project
// SPDX-License-Identifier: MPL-2.0
import {build} from 'esbuild'
import {readFile, writeFile} from 'node:fs/promises'

const out = '../resource/assets/day-piece-document-editor/'
const {metafile} = await build({
  entryPoints: ['editor.js'], outfile: out + 'editor.js',
  bundle: true, minify: true, metafile: true, target: 'es2020',
  banner: {js: '/*! Day editor adapter © The Daybrite Project, SPDX-License-Identifier: MPL-2.0. Third-party notices in LICENSES.txt. */'}
})
const packages = new Set()
for (const file of Object.keys(metafile.inputs)) {
  const dir = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)
  if (dir) packages.add(dir[1])
}
let notices = ''
for (const dir of [...packages].sort()) {
  const {name, version, license} = JSON.parse(await readFile(dir + '/package.json', 'utf8'))
  const text = await readFile(dir + '/LICENSE', 'utf8')
  notices += name + ' ' + version + ' (' + license + ')\n' + text.trim() + '\n\n'
}
await writeFile(out + 'LICENSES.txt', notices)
