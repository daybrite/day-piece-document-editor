// Copyright © The Daybrite Project
// SPDX-License-Identifier: MPL-2.0
// Synthetic document and labels. This measures the bundled browser editor,
// excluding disk I/O, native startup and the initial transfer from Rust.
import {strict as assert} from 'node:assert'
import {chromium, webkit} from 'playwright'

const fixture = new URL('../resource/assets/day-piece-document-editor/index.html', import.meta.url)
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    const page = await browser.newPage({viewport:{width:800,height:500}})
    await page.goto(fixture.href)
    const result = await page.evaluate(async () => {
      const request = window.dayEditor.request
      const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const count = 1_000_000
      request({op:'begin',revision:0,language:'javascript',menuItems:['undo'],custom:[],
        labels:{editor:'Fixture', help:'Test', actions:'Commands', undo:'Undo', cursorCount:'Cursors'}})
      const source = 'const item = 0;'.padEnd(79) + '\n'
      for (let n = 0; n < count; n += 1000) request({op:'append',text:source.repeat(1000)})
      const start = performance.now()
      const {lines} = request({op:'mount',ack:0})
      await frames()
      const openMs = performance.now() - start
      const jump = performance.now()
      const {line} = request({op:'read',ack:0,commands:[{line:count}]})
      await frames()
      const jumpMs = performance.now() - jump
      return {lines, line, openMs, jumpMs, rendered:document.querySelectorAll('.cm-line').length}
    })
    assert.equal(result.lines,1_000_001)
    assert.equal(result.line,1_000_000)
    assert.ok(result.rendered > 0 && result.rendered < 500)
    await page.keyboard.insertText('🦀')
    const [edited,replayed,acknowledged,undone] = await page.evaluate(() => {
      const read = (ack,commands=[]) => window.dayEditor.request({op:'read',ack,commands})
      return [read(0),read(0),read(1),read(1,['undo'])]
    })
    assert.equal(edited.revision,1)
    assert.deepEqual(edited.transactions, replayed.transactions)
    assert.deepEqual(edited.transactions[0].edits,[{from:79999920,to:79999920,text:'🦀'}])
    assert.deepEqual(acknowledged.transactions,[])
    assert.equal(undone.revision,2)
    assert.deepEqual(undone.transactions[0].edits,[{from:79999920,to:79999922,text:''}])
    console.log(engine.name(),result)
  } finally {await browser.close()}
}
