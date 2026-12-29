// A small driver for headless Edge or Chrome over the DevTools protocol, for the manual's screenshots (shots.mjs) and its
// PDF (build.mjs). It needs nothing installed: Node has a WebSocket client, and Windows has Edge.

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BROWSERS = [
  process.env.SAGA_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
]

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Starts a browser with a profile of its own, and returns one page to drive. */
export async function openBrowser() {
  const path = BROWSERS.find((p) => p && existsSync(p))
  if (!path) throw new Error('No Edge or Chrome found. Set SAGA_BROWSER to its path.')
  const profile = mkdtempSync(join(tmpdir(), 'saga-manual-'))
  const flags = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--hide-scrollbars',
    '--disable-extensions'
  ]
  const child = spawn(path, [...flags, 'about:blank'], { stdio: 'ignore' })

  const portFile = join(profile, 'DevToolsActivePort')
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100)
  await sleep(200)
  const port = readFileSync(portFile, 'utf8').split('\n')[0]
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const socket = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
  })

  let id = 0
  const waiting = new Map()
  const listeners = new Map()
  const errors = []
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.id) {
      const { resolve, reject } = waiting.get(m.id)
      waiting.delete(m.id)
      if (m.error) reject(new Error(m.error.message))
      else resolve(m.result)
    } else {
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? 'error')
      listeners.get(m.method)?.(m.params)
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      waiting.set(++id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
  await send('Page.enable')
  await send('Runtime.enable')

  return {
    send,
    errors,
    /** Loads a page and waits for it to finish. */
    async goto(url) {
      const loaded = new Promise((r) => listeners.set('Page.loadEventFired', r))
      await send('Page.navigate', { url })
      await loaded
    },
    /** Runs an expression in the page and returns its value. */
    async run(expression) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
      return r.result.value
    },
    async close() {
      // The browser can be gone before it answers, so its exit is what counts.
      send('Browser.close').catch(() => {})
      await new Promise((r) => (child.exitCode == null ? child.once('exit', r) : r()))
      await sleep(300)
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
    }
  }
}
