// Takes the README's pictures from the app on the dev server, with the mock library, as 2000×1250 WebP next to this file.
//
//   npm run dev                                 in one terminal
//   node docs/screenshots/take.mjs              every picture
//   node docs/screenshots/take.mjs slicer hero  only the ones you name
//
// Each shows what its alt text in the README says, so change the two together. The manual's driver does the clicking.

import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openApp } from '../manual/app.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const WINDOW = { size: [1440, 900], at: 2000 / 1440 }
const NO_KEY = { project: { key: null, sync: false, matchKey: false } }

/** Searches, and selects one of the samples it finds. */
const pick = async (app, search, name) => {
  await app.click('label:Search samples')
  await app.type(search)
  await app.click(`has:${name}`)
  await app.rest()
}
const reese = (app) => pick(app, 'synthwave', 'Nightdrive_Reese_Loop_118_Cm_05')

const hero = (theme) => async (app) => {
  await app.start({ ...WINDOW, prefs: { theme } })
  await reese(app)
  await app.sleep(1500)
}

/** Step 4 plays another cell with knobs of its own, 6 is muted, 7 is out, and a few later ones have moved too. */
function chopped() {
  const cells = [0, 1, 2, 10, 4, 5, 2, 7, 3, 12, 10, 11, 5, 9, 14, 15]
  const own = { 3: { position: 0.12, size: 0.64, grains: 1 / 6, tune: -5 }, 5: { mute: true }, 6: { skip: true } }
  const steps = cells.map((cell, i) => ({
    cell,
    ...{ position: 0, size: 1, grains: 0.25, tune: 0, space: 0.55, ambient: 0.18, level: 0 },
    ...{ mute: false, reverse: false, skip: false, envelope: { target: 'volume', points: [] } },
    ...own[i]
  }))
  const linked = { position: false, size: false, grains: false, tune: false, space: true, ambient: true, level: true, envelope: true }
  return { steps, linked, selected: 3 }
}

const pictures = {
  'hero-dark': hero('dark'),
  'hero-light': hero('light'),
  async filters(app) {
    await app.start({ ...WINDOW, ...NO_KEY })
    await app.click('css:[role=tab]#3')
    await app.click('label:Filters (')
    await app.rest()
  },
  async editor(app) {
    await app.start(WINDOW)
    await reese(app)
    await app.key('e')
    await app.sleep(2600)
  },
  async slicer(app) {
    await app.start({ ...WINDOW, prefs: { autoplay: false }, project: { ...NO_KEY.project, bpm: 174 }, slicer: chopped() })
    await pick(app, 'break', 'DT2_Break_Loop_174_04')
    await app.click('label:Clear search')
    await app.click('label:Slicer:')
    await app.sleep(900)
    await app.key(' ')
    await app.rest([2, 600])
    await app.sleep(1500)
  },
  async 'sound-map'(app) {
    await app.start(WINDOW)
    await reese(app)
    await app.key('g')
    await app.click('label:Clear search')
    await app.sleep(900)
    await app.click('css:aside >> label:Play')
    await app.rest([460, 610])
    await app.sleep(2500)
  },
  async 'lab-scales'(app) {
    await app.start({ ...WINDOW, ...NO_KEY, lab: { tool: 'scales', pc: 9, scaleId: 'dorian' } })
    await app.click('label:Lab:')
    await app.rest([700, 890])
  },
  async 'lab-progressions'(app) {
    await app.start({ ...WINDOW, ...NO_KEY, lab: { tool: 'progressions' } })
    await app.click('label:Lab:')
    await app.rest([700, 890])
  }
}

/** The PNG as WebP. The browser does it, so nothing has to be installed. */
const webp = (app, png) =>
  app.run(`(async () => {
    const image = await createImageBitmap(await (await fetch('data:image/png;base64,${png}')).blob())
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
    canvas.getContext('2d').drawImage(image, 0, 0)
    return { size: image.width + '×' + image.height, data: canvas.toDataURL('image/webp', 0.8).split(',')[1] }
  })()`)

const wanted = process.argv.slice(2)
const queue = Object.entries(pictures).filter(([name]) => !wanted.length || wanted.some((w) => name.startsWith(w)))
async function worker() {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [name, scene] = next
    const app = await openApp({ mac: true })
    try {
      await scene(app)
      const { size, data } = await webp(app, await app.capture({ x: 0, y: 0, width: WINDOW.size[0], height: WINDOW.size[1] }))
      if (app.browser.errors.length) throw new Error(app.browser.errors[0])
      const file = Buffer.from(data, 'base64')
      writeFileSync(join(here, `${name}.webp`), file)
      console.log(`${name}  ${size}  ${Math.round(file.length / 1000)} KB`)
    } catch (e) {
      process.exitCode = 1
      console.error(`${name}: ${e.message}`)
    } finally {
      await app.close()
    }
  }
}
await Promise.all([worker(), worker(), worker(), worker()])
