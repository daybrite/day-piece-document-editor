// Copyright © The Daybrite Project
// SPDX-License-Identifier: MPL-2.0
// Exercise the built Day application and its real WebAssembly transport offline.
import {chromium, webkit} from 'playwright'
import {strict as assert} from 'node:assert'
import {resolve, sep} from 'node:path'
import {readFile} from 'node:fs/promises'

const dist = resolve('../demo/build/day/cargo/web-dom/debug/dist')
// Mount under the GitHub Pages project path so root-relative asset URLs fail here.
const site = new URL('https://fixture.invalid/day-piece-document-editor/')
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch()
  try {
    const page = await browser.newPage({viewport:{width:900,height:600}, serviceWorkers:'block'})
    const errors = []
    page.on('pageerror', e => { console.error(e.message); errors.push(e.message) })
    page.on('console', m => { if(m.type() === 'error') console.error(m.text().slice(0,500)) })
    await page.route(/^https?:/, async route => {
      const url = new URL(route.request().url())
      if (url.origin !== site.origin || !url.pathname.startsWith(site.pathname)) return route.abort()
      const path = resolve(dist, url.pathname.slice(site.pathname.length) || 'index.html')
      if (!path.startsWith(dist + sep)) return route.abort()
      try {
        await readFile(path)
        return route.fulfill({path})
      } catch { return route.fulfill({status:404}) }
    })
    await page.goto(site.href)
    const frame = page.frameLocator('iframe')
    const box = frame.getByRole('textbox', {name:'Rust source'})
    try {
      await box.waitFor({timeout:10000})
    } catch (error) {
      console.error(await page.locator('body').innerText(), page.frames().map(f=>f.url()))
      throw error
    }
    assert.equal(await box.getAttribute('aria-multiline'), 'true')
    await frame.locator('.cm-editor[data-syntax=ready] .day-token').first().waitFor({timeout:10000})
    const before = await box.innerText()
    assert.match(before,/fn fibonacci/)
    assert.equal(await box.locator('.day-highlight').count(),2)
    assert.equal(await box.locator('.day-highlight').first().textContent(),'fibonacci')
    const sample = await readFile('../demo/resource/assets/sequence.rs')
    const status = page.getByText(/Cursors/)
    const checkBytes = async n => {
      await page.waitForFunction(n => document.body.innerText.replace(/[^0-9]/g,'').endsWith(String(n)),n,{timeout:4000})
    }
    await checkBytes(sample.length)
    await page.getByRole('button',{name:'+ Cursor'}).click()
    await page.keyboard.insertText('🦀')
    await checkBytes(sample.length + 8)
    assert.equal((await box.innerText()).match(/🦀/g)?.length,2)
    await page.getByRole('button',{name:'Undo'}).click()
    await checkBytes(sample.length)
    assert.equal(await box.innerText(),before)
    await page.getByRole('button',{name:'Redo'}).click()
    await checkBytes(sample.length + 8)
    await page.getByRole('button',{name:'Actions'}).click()
    await frame.getByRole('menuitem',{name:'Keep primary cursor'}).click()
    await page.keyboard.press('Shift+F10')
    const menu = frame.getByRole('menu')
    await menu.waitFor({timeout:2000})
    await page.keyboard.press('Escape')
    assert.equal(await menu.isVisible(),false)
    await box.click({button:'right',position:{x:25,y:32}})
    await frame.getByRole('menuitem',{name:'Go to main function'}).click({timeout:3000})
    await page.waitForFunction(() => /Ln\D*16\D*Col/.test(document.body.innerText),null,{timeout:4000})
    // Deliver a plain-text paste with synthetic clipboard data (never touch the OS clipboard).
    await box.evaluate(node => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain','<b>test</b>')
      node.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData}))
    })
    await checkBytes(sample.length + 8 + 11)
    assert.equal(await box.locator('b').count(),0)
    assert.match(await box.innerText(), /<b>test<\/b>fn main/)
    await page.setViewportSize({width:360,height:640})
    await page.waitForTimeout(200)
    assert.ok((await box.boundingBox()).height > 200)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),360)
    console.log(engine.name(),await status.innerText())
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
}
