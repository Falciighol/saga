// The building blocks pages.mjs is written with. Text takes a little markup:
//
//   **bold**   ~code~   [[Mod K]] keycaps (Mod is Ctrl or ⌘, Alt is Alt or ⌥)   ::star:: an icon from the app
//   <<filters>> a link that reads "page 17"   <<filters|Filters>> one that reads "Filters, page 17"

import { readIndex } from './app.mjs'

const shots = readIndex()
/** Page id → number. build.mjs fills it in before any page is made. */
export const pageOf = new Map()

// Lb and Rb are the [ and ] keys, which would end the markup early.
const KEYS = { Mod: 'Ctrl/⌘', Alt: 'Alt/⌥', Lb: '[', Rb: ']', '⇧': 'Shift' }
export const caps = (keys, names = KEYS) =>
  keys
    .split(' ')
    .map((k) => `<kbd>${(names[k] ?? k).replace(/</g, '&lt;').replace(/[⌘⌥⌫⇧]/g, '<i class="sym">$&</i>')}</kbd>`)
    .join('')

export function icon(name) {
  const svg = shots.icons?.[name]
  if (!svg) throw new Error(`No icon called ${name}`)
  return `<span class="icon">${svg}</span>`
}

export const link = (id, words) => {
  if (!pageOf.has(id)) throw new Error(`No page called ${id}`)
  return `<a href="#${id}">${words ? `${words}, ` : ''}page&nbsp;${pageOf.get(id)}</a>`
}

export const t = (text) =>
  text
    .replace(/\[\[.*?\]\]|[⌘⌥⌫⇧]/g, (s) => (s.length > 1 ? s : `<i class="sym">${s}</i>`))
    .replace(/\[\[(.+?)\]\]/g, (_, keys) => `<span class="keys">${caps(keys)}</span>`)
    .replace(/::(\w+)::/g, (_, name) => icon(name))
    .replace(/<<([\w-]+)(?:\|(.+?))?>>/g, (_, id, words) => link(id, words))
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/~(.+?)~/g, '<code>$1</code>')

export const p = (text) => `<p>${t(text)}</p>`
export const h = (text) => `<h3>${t(text)}</h3>`
export const bullets = (...items) => `<ul>${items.map((i) => `<li>${t(i)}</li>`).join('')}</ul>`
export const steps = (...items) => `<ol class="steps">${items.map((i) => `<li><div>${t(i)}</div></li>`).join('')}</ol>`
const box = (kind, label) => (text) => `<aside class="box ${kind}"><b>${label}</b><span>${t(text)}</span></aside>`
export const tip = box('tip', 'Tip')
export const note = box('note', 'Good to know')
export const careful = box('careful', 'Careful')

/** A table. `widths` are in mm, and the last column takes what's left. */
export const table = (head, rows, widths = []) =>
  `<table>${widths.length ? `<colgroup>${head.map((_, i) => `<col${widths[i] ? ` style="width:${widths[i]}mm"` : ''}>`).join('')}</colgroup>` : ''}` +
  `<thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead>` +
  `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${t(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`

/** Side by side. Widths are in mm, or null for whatever is left. */
export const cols = (widths, ...parts) =>
  `<div class="cols" style="grid-template-columns:${widths.map((w) => (w ? `${w}mm` : 'minmax(0,1fr)')).join(' ')}">${parts.map((x) => `<div>${x}</div>`).join('')}</div>`

/**
 * Where a badge can go around its part: a share of the part's size, then mm. On a side (l, r, t, b) it stands beside the part, so it
 * never covers what it points at. lt and rt do the same next to the top line of something tall. tl, tc and tr sit on the edge itself.
 */
const SPOTS = {
  l: [0, 0.5, -2.7, 0],
  r: [1, 0.5, 2.7, 0],
  t: [0.5, 0, 0, -2.5],
  b: [0.5, 1, 0, 2.5],
  lt: [0, 0, -2.7, 2.2],
  rt: [1, 0, 2.7, 2.2],
  tl: [0, 0, 0, 0],
  tc: [0.5, 0, 0, 0],
  tr: [1, 0, 0, 0]
}

/**
 * A picture, `w` mm wide. `marks` get numbered badges in that order, `at` says where each goes (a name from SPOTS, or its own four
 * numbers). `crop` shows only part of the height, as two shares of it.
 */
export function fig(name, { w, marks = [], at = {}, boxed = [], cap, from = 1, flat = false, crop } = {}) {
  const shot = shots[name]
  if (!shot) throw new Error(`No picture called ${name}`)
  const badges = marks.map((m, i) => {
    const r = shot.marks[m]
    if (!r) throw new Error(`No mark ${m} in ${name}`)
    const [fx, fy, dx, dy] = Array.isArray(at[m]) ? at[m] : SPOTS[at[m] ?? 'l']
    const pct = (v) => `${(v * 100).toFixed(2)}%`
    const frame = boxed.includes(m)
      ? `<i class="frame" style="left:${pct(r[0])};top:${pct(r[1])};width:${pct(r[2])};height:${pct(r[3])}"></i>`
      : ''
    return `${frame}<i class="badge" style="left:calc(${pct(r[0] + r[2] * fx)} + ${dx}mm);top:calc(${pct(r[1] + r[3] * fy)} + ${dy}mm)">${from + i}</i>`
  })
  const tall = (w * shot.h) / shot.w
  const alt = (cap ?? name.replace(/-/g, ' ')).replace(/"/g, '&quot;').replace(/[*~]|\[\[|\]\]/g, '')
  const img = `<img src="shots/${name}.png" alt="${alt}" style="height:${tall.toFixed(2)}mm${crop ? `;margin-top:${(-tall * crop[0]).toFixed(2)}mm` : ''}">`
  return (
    `<figure style="width:${w}mm"><div class="shot${flat ? ' flat' : ''}">` +
    `${crop ? `<div class="crop" style="height:${(tall * (crop[1] - crop[0])).toFixed(2)}mm">${img}</div>` : img}${badges.join('')}</div>` +
    `${cap ? `<figcaption>${t(cap)}</figcaption>` : ''}</figure>`
  )
}

/** The numbered explanations that go with a picture's badges. */
export const legend = (items, { n = 1, from = 1 } = {}) =>
  `<ol class="legend" style="columns:${n}">${items
    .map(([, term, text], i) => `<li><i class="badge">${from + i}</i><div><b>${t(term)}</b> ${t(text)}</div></li>`)
    .join('')}</ol>`

/** A picture and its explanations, made from the same list so the numbers always agree. */
export const tour = (name, options, items, legendOptions) => ({
  fig: fig(name, { ...options, marks: items.map(([mark]) => mark) }),
  legend: legend(items, legendOptions)
})
