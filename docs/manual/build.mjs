// Makes the manual's PDF from pages.mjs and the pictures in shots/.
//
//   node docs/manual/build.mjs            writes "docs/manual/Saga Manual.pdf"
//   node docs/manual/build.mjs --pages d  also saves every page as a picture in the folder d, to look them over
//
// Page numbers, the contents, "page 17" links, the thumb index and the index all come from the order in pages.mjs, so pages can
// move freely. It fails when something doesn't fit on its page or a link goes nowhere.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openBrowser, sleep } from './browser.mjs'
import { pageOf } from './layout.mjs'
import { about, chapters, cover } from './pages.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const OUT = join(here, 'Saga Manual.pdf')
const CONTENTS = 2

// The cover and the contents come first, then "about", then every chapter.
let n = CONTENTS
pageOf.set('contents', CONTENTS)
const all = [
  { ...about, chapter: null },
  ...chapters.flatMap((c, i) => c.pages.map((page, j) => ({ ...page, chapter: { ...c, n: i + 1 }, opens: j === 0 })))
]
for (const page of all) pageOf.set(page.id, ++n)

const thumbs = (at) =>
  `<nav class="thumbs">${chapters.map((c, i) => `<a href="#${c.pages[0].id}"${i + 1 === at ? ' class="on"' : ''} title="${c.title}">${i + 1}</a>`).join('')}</nav>`
const foot = (number) =>
  `<div class="foot"><a href="#contents">Contents</a><a href="#keys">Shortcuts</a><a href="#buttons">Button guide</a><a href="#index">Index</a><span class="n">${number}</span></div>`

const sheet = ({ id, title, lead, body, chapter, opens }) => {
  const over = chapter ? `${chapter.n}&ensp;${chapter.title}` : ''
  // Headings become the PDF's bookmarks: chapter, page, section. So nothing else is one: not the cover, the contents or the index's letters.
  const label = opens ? `<h1 class="chapter">${over}</h1>` : `<div class="chapter">${over}</div>`
  return `<section class="page" id="${id}">${label}<h2>${title}</h2>${lead ? `<p class="lead">${lead}</p>` : ''}<div class="body">${body}</div>${foot(pageOf.get(id))}${thumbs(chapter?.n)}</section>`
}

function contents() {
  const rows = (pages) => pages.map((x) => `<a class="row" href="#${x.id}">${x.title}<i></i><span>${pageOf.get(x.id)}</span></a>`).join('')
  const list = chapters.map(
    (c, i) => `<section><p class="head"><a href="#${c.pages[0].id}"><i>${i + 1}</i>${c.title}</a></p>${rows(c.pages)}</section>`
  )
  list.unshift(`<section>${rows([about])}</section>`)
  return `<section class="page" id="contents"><div class="chapter"></div><h2>Contents</h2><div class="body"><div class="toc">${list.join('')}</div></div>${foot(CONTENTS)}${thumbs()}</section>`
}

/** Edge writes every bookmark unfolded, a list of 180. This folds them, so a reader starts with the chapters. A PDF is changed by adding to its end. */
function foldBookmarks(pdf) {
  const text = pdf.toString('latin1')
  const root = text.match(/\/Outlines (\d+) 0 R/)[1]
  const items = [...text.matchAll(/(?<=\n)(\d+) 0 obj\n<<\/Title [^]*?endobj\n/g)].filter(([item]) => /\/Parent \d+ 0 R/.test(item))
  const top = items.filter(([item]) => item.includes(`/Parent ${root} 0 R`)).length
  const list = text.match(new RegExp(`(?<=\n)${root} 0 obj\n[^]*?endobj\n`))
  const changed = [
    [root, list[0].replace(/\/Count \d+/, `/Count ${top}`)],
    ...items.filter(([item]) => /\/Count \d/.test(item)).map(([item, id]) => [id, item.replace(/\/Count (\d+)/, '/Count -$1')])
  ]
  let end = pdf.length
  const table = changed.map(([id, object]) => {
    const row = `${id} 1\n${String(end).padStart(10, '0')} 00000 n \n`
    end += object.length
    return row
  })
  const [, trailer] = text.match(/trailer\n<<([^]*?)>>\nstartxref/)
  const [, before] = text.match(/startxref\n(\d+)\n%%EOF\s*$/)
  const added = `${changed.map(([, object]) => object).join('')}xref\n${table.join('')}trailer\n<<${trailer}\n/Prev ${before}>>\nstartxref\n${end}\n%%EOF\n`
  return Buffer.concat([pdf, Buffer.from(added, 'latin1')])
}

function index() {
  const terms = new Map()
  for (const page of all) for (const term of page.index ?? []) terms.set(term, [...(terms.get(term) ?? []), page.id])
  const sorted = [...terms].sort(([a], [b]) => a.localeCompare(b, 'en', { sensitivity: 'base' }))
  let letter = ''
  return sorted
    .map(([term, ids]) => {
      const first = /[a-z]/i.test(term[0]) ? term[0].toUpperCase() : '0–9'
      const head = first === letter ? '' : `<p class="head">${(letter = first)}</p>`
      return `${head}<div>${term}&ensp;${ids.map((id) => `<a href="#${id}">${pageOf.get(id)}</a>`).join(', ')}</div>`
    })
    .join('')
}

const made = all.map((page) =>
  sheet({ ...page, lead: page.lead, body: page.id === 'index' ? `<div class="index">${index()}</div>` : page.body() })
)
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Saga manual</title><link rel="stylesheet" href="manual.css"></head><body>${cover()}${contents()}${made.join('')}</body></html>`
const file = join(here, 'manual.html')
writeFileSync(file, html)

const browser = await openBrowser()
let problems = []
try {
  await browser.goto(pathToFileURL(file).href)
  await browser.run('document.fonts.ready.then(() => Promise.all([...document.images].map((i) => i.decode())))')
  problems = await browser.run(`(() => {
    const out = []
    for (const a of document.querySelectorAll('a[href^="#"]')) if (!document.getElementById(a.getAttribute('href').slice(1))) out.push('dead link ' + a.getAttribute('href'))
    for (const page of document.querySelectorAll('.page:not(.cover)')) {
      const body = page.querySelector('.body').getBoundingClientRect()
      const lead = page.querySelector('.lead')?.getBoundingClientRect()
      if (lead && lead.bottom > body.top - 4) out.push(page.id + ': the introduction runs into the page')
      for (const e of page.querySelectorAll('.body *')) {
        const r = e.getBoundingClientRect()
        if (e.classList.contains('badge') || e.closest('svg')) continue
        if (r.bottom > body.bottom + 1 || r.right > body.right + 1) { out.push(page.id + ': ' + e.tagName.toLowerCase() + ' goes ' + Math.round(Math.max(r.bottom - body.bottom, r.right - body.right)) + ' px past the page'); break }
      }
    }
    return out
  })()`)

  const at = process.argv.indexOf('--pages')
  if (at > 0) {
    const dir = process.argv[at + 1]
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1123, height: 794, deviceScaleFactor: 1.4, mobile: false })
    await sleep(300)
    const tops = await browser.run(
      `[...document.querySelectorAll('.page')].map((p) => { const r = p.getBoundingClientRect(); return [r.x + scrollX, r.y + scrollY, r.width, r.height] })`
    )
    for (const [i, [x, y, width, height]] of tops.entries()) {
      const { data } = await browser.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x, y, width, height, scale: 1 }
      })
      writeFileSync(join(dir, `p${String(i + 1).padStart(2, '0')}.png`), Buffer.from(data, 'base64'))
    }
  }

  const { data } = await browser.send('Page.printToPDF', {
    printBackground: true,
    preferCSSPageSize: true,
    generateDocumentOutline: true,
    generateTaggedPDF: true
  })
  const pdf = foldBookmarks(Buffer.from(data, 'base64'))
  writeFileSync(OUT, pdf)
  console.log(`${OUT}\n${all.length + 2} pages, ${(pdf.length / 1e6).toFixed(1)} MB`)
} finally {
  await browser.close()
  rmSync(file, { force: true })
}
if (problems.length) {
  console.error(problems.join('\n'))
  process.exitCode = 1
}
