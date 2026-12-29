// Drives the app on the dev server (mock backend) for the manual's screenshots: starts it in a known state, clicks, types and
// presses keys the way a person would, and takes pictures that remember where the named parts are.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openBrowser, sleep } from './browser.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const SHOTS = join(here, 'shots')
const INDEX = join(SHOTS, 'shots.json')
const URL_BASE = process.env.SAGA_URL ?? 'http://localhost:1420/'

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
const PREFS = { theme: 'dark', lastSeenVersion: '1.1.0' }
const PROJECT = { bpm: 120, key: { pc: 9, mode: 1 }, sync: true, matchKey: true }

/**
 * Runs in the page. Finds an element from a short description:
 *   "css:.a > b"   a CSS selector (also any string with no known prefix)
 *   "label:Play"   by aria-label or title, starting with that
 *   "text:Sync"    the smallest element whose own text is exactly that
 *   "has:Sync"     the smallest element whose text contains that
 * " >> " looks inside what came before, "#2" at the end takes the second match, and "^" goes up to the parent.
 */
function pageHelpers() {
  const shown = (e) => {
    const r = e.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'
  }
  const own = (e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()
  const smallest = (found) => found.filter((e) => !found.some((o) => o !== e && e.contains(o)))
  const all = (root, part) => {
    const [, kind, what] = /^(css|label|text|has):(.*)$/s.exec(part) ?? [null, 'css', part]
    const every = () => [...root.querySelectorAll('*')].filter(shown)
    if (kind === 'css') return [...root.querySelectorAll(what)].filter(shown)
    if (kind === 'label')
      return every().filter((e) => [e.getAttribute('aria-label'), e.getAttribute('title')].some((l) => l?.startsWith(what)))
    if (kind === 'text') return smallest(every().filter((e) => own(e) === what))
    return smallest(every().filter((e) => own(e).includes(what)))
  }
  window.__find = (query) => {
    let root = document
    for (const step of query.split(' >> ')) {
      const ups = /\^+$/.exec(step)?.[0].length ?? 0
      const bare = step.replace(/\s*\^+$/, '')
      const nth = Number(/#(\d+)$/.exec(bare)?.[1] ?? 1)
      const found = all(root, bare.replace(/#\d+$/, ''))
      root = found[nth - 1]
      for (let i = 0; i < ups; i++) root = root?.parentElement
      if (!root) return null
    }
    return root
  }
  window.__rect = (query) => {
    const e = window.__find(query)
    if (!e) return null
    const r = e.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height }
  }
}

/** `mac` lays the app out as on a Mac: ⌘ in its shortcuts, and room for the window's buttons at the left. */
export async function openApp({ mac = false } = {}) {
  const browser = await openBrowser()
  const { send, run } = browser
  if (mac) await send('Emulation.setUserAgentOverride', { userAgent: MAC, platform: 'MacIntel' })
  await send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-reduced-motion', value: 'reduce' },
      { name: 'prefers-color-scheme', value: 'dark' }
    ]
  })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${pageHelpers})()` })

  let seed = null
  let scale = 2
  let mouse = { x: 0, y: 0 }
  const mods = (names = '') => names.split('+').reduce((sum, n) => sum | ({ alt: 1, ctrl: 2, meta: 4, shift: 8 }[n] ?? 0), 0)
  const quote = JSON.stringify

  /** Shows only these elements, on nothing, or everything again. */
  const alone = async (queries) => {
    await send('Emulation.setDefaultBackgroundColorOverride', queries ? { color: { r: 0, g: 0, b: 0, a: 0 } } : {})
    await run(`(() => {
      document.getElementById('manual-alone')?.remove()
      document.querySelectorAll('[data-alone]').forEach((e) => e.removeAttribute('data-alone'))
      const queries = ${quote(queries ?? [])}
      if (!queries.length) return
      queries.forEach((q) => __find(q).setAttribute('data-alone', ''))
      const style = document.createElement('style')
      style.id = 'manual-alone'
      style.textContent = 'html, body { background: transparent !important } body * { visibility: hidden !important }' +
        '[data-alone], [data-alone] * { visibility: visible !important } [data-alone] { box-shadow: none !important }'
      document.head.append(style)
    })()`)
    await sleep(120)
  }

  /** Edge now and then draws a window with WebGL in it as one corner repeated all over. Then the logo is there more than once. */
  const tiled = (png) =>
    run(`(async () => {
      const image = await createImageBitmap(await (await fetch('data:image/png;base64,${png}')).blob())
      const c = new OffscreenCanvas(image.width, 60).getContext('2d')
      c.drawImage(image, 0, 0)
      const wide = Math.round(200 * devicePixelRatio)
      const row = new Uint32Array(c.getImageData(0, Math.round(24 * devicePixelRatio), image.width, 1).data.buffer)
      if (new Set(row.subarray(0, wide)).size < 8) return false
      for (let at = 40; at + wide < row.length; at++) if (row.subarray(0, wide).every((v, i) => v === row[at + i])) return true
      return false
    })()`)

  const app = {
    browser,
    run,
    sleep,
    /** Loads the app afresh. `prefs`, `project`, `lab` and `slicer` are what it remembers from "last time". */
    async start({ size = [1280, 800], at = 2, prefs = {}, project = {}, lab, slicer, query = '' } = {}) {
      scale = at
      await send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: at, mobile: false })
      const saved = { 'saga-prefs': [{ ...PREFS, ...prefs }, 0], 'saga-project': [{ ...PROJECT, ...project }, 0] }
      if (lab) saved['saga-lab'] = [lab, 0]
      if (slicer) saved['saga-slicer'] = [slicer, 4]
      const entries = Object.entries(saved).map(([name, [state, version]]) => [name, JSON.stringify({ state, version })])
      const source = `if (window === top) { localStorage.clear(); for (const [k, v] of ${quote(entries)}) localStorage.setItem(k, v) }`
      if (seed) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: seed })
      seed = (await send('Page.addScriptToEvaluateOnNewDocument', { source })).identifier
      await browser.goto(URL_BASE + query)
      await app.until('document.fonts.status === "loaded" && document.querySelectorAll("button").length > 10')
      await sleep(700)
    },
    async until(expression, ms = 8000) {
      for (let waited = 0; waited < ms; waited += 100) {
        if (await run(`!!(${expression})`)) return
        await sleep(100)
      }
      throw new Error(`Waited too long for ${expression}`)
    },
    async rect(query) {
      const r = await run(`__rect(${quote(query)})`)
      if (!r) throw new Error(`Not on screen: ${query}`)
      return r
    },
    async point(target, at = [0.5, 0.5]) {
      if (Array.isArray(target)) return { x: target[0], y: target[1] }
      const r = await app.rect(target)
      return { x: r.x + r.w * at[0], y: r.y + r.h * at[1] }
    },
    async hover(target, at) {
      mouse = await app.point(target, at)
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...mouse })
      await sleep(120)
    },
    async click(target, { at, button = 'left', count = 1, keys = '', wait = 250 } = {}) {
      const p = await app.point(target, at)
      mouse = p
      const buttons = button === 'right' ? 2 : 1
      const common = { ...p, button, modifiers: mods(keys) }
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p, modifiers: mods(keys) })
      for (let i = 1; i <= count; i++) {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...common, buttons, clickCount: i })
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...common, buttons: 0, clickCount: i })
      }
      await sleep(wait)
    },
    async drag(from, to, { keys = '', steps = 12, hold = false, fromAt, toAt } = {}) {
      const a = await app.point(from, fromAt)
      const b = await app.point(to, toAt)
      const m = { button: 'left', modifiers: mods(keys) }
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...a })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...a, ...m, buttons: 1, clickCount: 1 })
      for (let i = 1; i <= steps; i++) {
        const p = { x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p, ...m, buttons: 1 })
        await sleep(15)
      }
      if (!hold) await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...b, ...m, buttons: 0, clickCount: 1 })
      mouse = b
      await sleep(250)
    },
    async wheel(target, dy, { keys = '', at } = {}) {
      const p = await app.point(target, at)
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...p, deltaX: 0, deltaY: dy, modifiers: mods(keys) })
      await sleep(150)
    },
    async key(key, { keys = '', wait = 200 } = {}) {
      const codes = {
        ArrowLeft: 37,
        ArrowUp: 38,
        ArrowRight: 39,
        ArrowDown: 40,
        Enter: 13,
        Escape: 27,
        Backspace: 8,
        Delete: 46,
        Tab: 9,
        ' ': 32
      }
      const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key === ' ' ? 'Space' : key
      const e = { key, code, modifiers: mods(keys), windowsVirtualKeyCode: codes[key] ?? key.toUpperCase().charCodeAt(0) }
      const text = key.length === 1 && !keys ? { text: key } : key === 'Enter' ? { text: '\r' } : {}
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...e, ...text })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...e })
      await sleep(wait)
    },
    async type(text) {
      await send('Input.insertText', { text })
      await sleep(250)
    },
    /** Selects a sample by part of its name, scrolling it into the middle of the list first. */
    async select(name) {
      await app.until(`__find(${quote(`has:${name}`)})`)
      await run(`__find(${quote(`has:${name}`)}).scrollIntoView({ block: 'center' })`)
      await sleep(250)
      await app.click(`has:${name}`)
      await app.rest()
    },
    /** Moves the mouse out of the way, so nothing looks hovered. */
    async rest(to = [2, 400]) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to[0], y: to[1] })
      await sleep(200)
    },
    /** The part of the window in `box` as a PNG, in base64. */
    async capture(box) {
      for (let tries = 0; tries < 6; tries++) {
        const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 1 } })
        if (box.x || box.y || !(await tiled(data))) return data
        await sleep(400)
      }
      throw new Error('The picture keeps coming out tiled')
    },
    /**
     * Takes a picture. `clip` is what to show (a query, several to cover together, or [x, y, w, h]), `pad` the room around it.
     * `marks` names the parts the manual points at; where each one is goes in shots.json as fractions of the picture.
     * `only` leaves out everything behind the clipped elements, for a menu or a dialog on its own.
     */
    async shot(name, { clip, pad = 0, marks = {}, only = false } = {}) {
      const view = await run('({ w: innerWidth, h: innerHeight })')
      let r = { x: 0, y: 0, w: view.w, h: view.h }
      if (Array.isArray(clip) && typeof clip[0] === 'number') r = { x: clip[0], y: clip[1], w: clip[2], h: clip[3] }
      else if (clip) {
        const parts = await Promise.all([clip].flat().map((q) => app.rect(q)))
        const x = Math.min(...parts.map((p) => p.x))
        const y = Math.min(...parts.map((p) => p.y))
        r = { x, y, w: Math.max(...parts.map((p) => p.x + p.w)) - x, h: Math.max(...parts.map((p) => p.y + p.h)) - y }
      }
      const p = Array.isArray(pad) ? pad : [pad, pad, pad, pad]
      const x0 = Math.max(0, Math.floor(r.x - p[3]))
      const y0 = Math.max(0, Math.floor(r.y - p[0]))
      const x1 = Math.min(view.w, Math.ceil(r.x + r.w + p[1]))
      const y1 = Math.min(view.h, Math.ceil(r.y + r.h + p[2]))
      const box = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
      const at = {}
      for (const [mark, query] of Object.entries(marks)) {
        const m = Array.isArray(query) ? { x: query[0], y: query[1], w: query[2] ?? 0, h: query[3] ?? 0 } : await app.rect(query)
        at[mark] = [(m.x - box.x) / box.width, (m.y - box.y) / box.height, m.w / box.width, m.h / box.height].map((v) => +v.toFixed(4))
      }
      if (only) await alone([clip].flat())
      const data = await app.capture(box)
      if (only) await alone(null)
      mkdirSync(SHOTS, { recursive: true })
      writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'))
      const index = readIndex()
      index[name] = { w: box.width, h: box.height, scale, marks: at }
      writeFileSync(INDEX, `${JSON.stringify(sorted(index), null, 1)}\n`)
      console.log(`${name}  ${box.width}x${box.height}`)
    },
    /** Keeps the icon inside an element as SVG, so the manual can draw it at any size. */
    async icons(found) {
      const index = readIndex()
      index.icons ??= {}
      for (const [name, query] of Object.entries(found)) {
        const svg = await run(
          `(() => { const e = __find(${quote(query)}); return (e?.matches('svg') ? e : e?.querySelector('svg'))?.outerHTML ?? null })()`
        )
        if (!svg) throw new Error(`No icon in ${query}`)
        // The icon takes its size from the page it's on. The shapes inside keep theirs.
        index.icons[name] = svg
          .replace(/^<svg[^>]*>/, (tag) => tag.replace(/ (width|height)="[^"]*"/g, ''))
          .replace(/ (class|style|aria-hidden)="[^"]*"/g, '')
      }
      index.icons = sorted(index.icons)
      writeFileSync(INDEX, `${JSON.stringify(sorted(index), null, 1)}\n`)
    },
    close: browser.close
  }
  return app
}

const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)))

export function readIndex() {
  try {
    return JSON.parse(readFileSync(INDEX, 'utf8'))
  } catch {
    return {}
  }
}
