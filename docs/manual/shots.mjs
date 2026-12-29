// Takes the manual's screenshots from the app on the dev server, with the mock library.
//
//   npm run dev                          in one terminal
//   node docs/manual/shots.mjs           every picture, into docs/manual/shots
//   node docs/manual/shots.mjs slicer    only the groups you name
//
// Then run build.mjs. The parts a page points at are found again each time, so the callouts follow the interface.

import { openApp } from './app.mjs'

const WINDOW = { size: [1360, 830], at: 1.5 }
const CLOSE = { size: [1360, 830], at: 2 }
const QUIET = { prefs: { autoplay: false } }

const loops = (app) => app.click('css:[role=tab]#3')
const reese = async (app) => {
  await loops(app)
  await app.select('Reese_Loop_118_Cm_05')
}
const MENU = 'css:[role=menu]'
const DIALOG = 'css:[role=dialog]'
const VIEWS = 'css:[role=group][aria-label=View]'

const groups = {
  async window(app) {
    await app.start(WINDOW)
    await reese(app)
    await app.sleep(2200)
    const marks = {
      search: 'label:Search samples ^',
      project: [617, 8, 344, 32],
      record: 'label:Record (R)',
      mini: 'label:Switch to the mini',
      settings: 'label:Settings',
      sidebar: [0, 60, 231, 470],
      types: 'css:[role=tablist]',
      filters: 'label:Filters (',
      views: VIEWS,
      list: 'css:[aria-label=Samples]',
      preview: 'css:section[aria-label=Preview]',
      drag: 'css:section[aria-label=Preview] >> label:Drag into',
      status: 'has:Listening to your ^^'
    }
    await app.shot('window', { marks })

    await app.start({ ...WINDOW, prefs: { autoplay: false, theme: 'light' } })
    await reese(app)
    await app.sleep(1500)
    await app.shot('window-light')

    await app.start({ ...CLOSE, ...QUIET })
    await app.shot('titlebar', {
      clip: 'css:header',
      marks: {
        search: 'label:Search samples ^',
        tempo: 'label:Project tempo ^',
        tap: 'label:Tap along',
        key: 'label:Project key',
        sync: 'label:Loops play at',
        volume: [984, 12, 106, 24],
        record: 'label:Record (R)',
        mini: 'label:Switch to the mini',
        settings: 'label:Settings'
      }
    })
    await app.shot('views', { clip: VIEWS, pad: 10 })
    await app.icons({
      list: 'label:List view',
      map: 'label:Sound map',
      lab: 'label:Lab:',
      slicer: 'label:Slicer:',
      mini: 'label:Switch to the mini',
      settings: 'label:Settings',
      volume: 'css:label[title=Volume]',
      shuffle: 'label:Shuffle',
      columns: 'label:Choose columns',
      star: 'label:Add DT2_Kick_Sub',
      all: 'text:All samples ^',
      favorites: 'css:nav >> text:Favorites ^',
      played: 'text:Recently played ^',
      added: 'text:Recently added ^',
      duplicates: 'text:Duplicates ^',
      folder: 'text:Recordings ^',
      search: 'label:Search samples ^',
      grip: 'label:Drag into'
    })
  },

  async list(app) {
    await app.start({ ...CLOSE, ...QUIET })
    await app.click('label:Expand Sample Packs')
    await app.rest()
    await app.shot('sidebar', {
      clip: 'css:nav',
      marks: {
        library: [10, 60, 211, 178],
        collections: 'text:Collections ^',
        folders: 'text:Folders ^^',
        add: 'text:Add folder… ^',
        status: 'has:Listening to your ^^',
        edge: 'label:Resize sidebar'
      }
    })
    await app.click('text:Sample Packs', { button: 'right' })
    await app.rest()
    await app.shot('folder-menu', { clip: MENU, only: true })
    await app.key('Escape')
    await app.click('text:Nightdrive EP', { button: 'right' })
    await app.hover('css:[role=menu] >> text:Color')
    await app.sleep(500)
    await app
      .shot('collection-menu', { clip: [MENU, 'css:[role=menu]#2'], only: true })
      .catch(() => app.shot('collection-menu', { clip: MENU, only: true }))

    await app.start({ ...CLOSE, ...QUIET })
    await app.hover('has:DT2_Kick_Sub_A_02')
    await app.shot('list', {
      clip: [249, 141, 1094, 352],
      marks: {
        play: 'label:Play DT2_Kick_Round',
        star: 'label:Remove DT2_Kick_Round',
        name: [337, 181, 150, 18],
        copies: 'has:3 copies',
        wave: [573, 185, 96, 28],
        bpm: 'label:Sort by tempo',
        key: 'has:in key',
        created: 'label:Sort by date',
        tags: [1149, 187, 84, 22],
        columns: 'label:Choose columns',
        drag: 'label:Drag into#2'
      }
    })
    await app.rest()
    await app.click('has:SortBest')
    await app.rest()
    await app.shot('sort-menu', { clip: MENU, only: true })
    await app.key('Escape')
    await app.click('label:Choose columns')
    await app.rest()
    await app.shot('columns-menu', { clip: MENU, only: true })
    await app.key('Escape')

    await app.click('css:[role=group][aria-label=Category] >> text:Bass')
    await app.click('css:[role=group][aria-label=Category] >> text:Synth', { keys: 'ctrl' })
    await app.rest()
    await app.shot('types', {
      clip: [232, 48, 1128, 92],
      marks: {
        types: 'css:[role=tablist]',
        categories: 'css:[role=group][aria-label=Category]',
        filters: 'label:Filters (',
        sort: 'has:SortBest',
        views: VIEWS
      }
    })

    await app.start({ ...CLOSE, ...QUIET })
    await app.click('label:Search samples')
    await app.type('nightdrive reese')
    await app.sleep(500)
    await app.rest()
    await app.shot('search', { clip: [0, 0, 1360, 330] })
    await app.click('label:Search samples')
    await app.key('a', { keys: 'ctrl' })
    await app.type('kick -909 bpm:120-128')
    await app.rest()
    await app.shot('search-syntax', { clip: 'label:Search samples ^', pad: 6 })
  },

  async filters(app) {
    await app.start({ size: [1360, 1000], at: 2, ...QUIET })
    await loops(app)
    await app.click('label:Filters (')
    await app.click('css:[role=dialog] >> has:House')
    await app.click('css:[role=dialog] >> text:Am', { wait: 400 })
    await app.rest()
    await app.shot('filters', {
      clip: DIALOG,
      only: true,
      marks: {
        tempo: 'css:[role=dialog] >> text:Tempo',
        presets: 'css:[role=dialog] >> has:House ^',
        length: 'css:[role=dialog] >> text:Length',
        audio: 'css:[role=dialog] >> text:Audio',
        key: 'css:[role=dialog] >> text:Key',
        compatible: 'css:[role=dialog] >> text:Include compatible keys',
        tags: 'css:[role=dialog] >> text:Tags',
        date: 'css:[role=dialog] >> text:Date created',
        search: 'css:[role=dialog] >> text:As a search'
      }
    })
    await app.click('css:[role=dialog] >> text:Done')
    await app.rest()
    await app.shot('filter-chips', { clip: [232, 92, 1128, 48] })
  },

  async preview(app) {
    await app.start(CLOSE)
    await reese(app)
    await app.sleep(2600)
    const P = 'css:section[aria-label=Preview]'
    await app.shot('preview', {
      clip: P,
      marks: {
        name: `${P} >> has:Nightdrive_Reese`,
        tag: `${P} >> has:Tag`,
        similar: `${P} >> label:Find samples`,
        edit: `${P} >> label:Edit and sync`,
        collect: `${P} >> label:Add to a collection`,
        folder: `${P} >> label:Show in folder`,
        drag: `${P} >> label:Drag into`,
        ruler: [265, 626, 1062, 24],
        wave: `${P} >> label:Waveform of`,
        play: [265, 763, 36, 36],
        loop: `${P} >> label:Loop (L)`,
        next: `${P} >> label:Play the next`,
        reverse: `${P} >> label:Reverse (`,
        tempo: `${P} >> label:Playing at`,
        pitch: `${P} >> label:Pitch`,
        key: `${P} >> has:Match`,
        click: `${P} >> label:Metronome`
      }
    })
    await app.shot('playbar', { clip: [249, 755, 800, 52] })
    await app.shot('drag-tile', { clip: `${P} >> label:Drag into`, pad: [8, 8, 8, 4] })
    await app.icons({
      similar: `${P} >> label:Find samples`,
      edit: `${P} >> label:Edit and sync`,
      collect: `${P} >> label:Add to a collection`,
      reveal: `${P} >> label:Show in folder`,
      loop: `${P} >> label:Loop (L)`,
      next: `${P} >> label:Play the next`,
      reverse: `${P} >> label:Reverse (`,
      click: `${P} >> label:Metronome`
    })
    await app.key('Escape')
    await app.icons({ play: `${P} >> label:Play (` })

    await app.click(`${P} >> label:Playing at`)
    await app.rest()
    await app.shot('tempo-menu', { clip: MENU, only: true })
    await app.key('Escape')
    await app.click(`${P} >> label:Pitch`)
    await app.rest()
    await app.shot('pitch-menu', { clip: MENU, only: true }).catch(() => app.shot('pitch-menu', { clip: DIALOG, only: true }))
    await app.key('Escape')
    await app.click('css:[aria-label=Samples] >> has:Reese_Loop_118_Cm_05', { button: 'right' })
    await app.rest()
    await app.shot('sample-menu', { clip: MENU, only: true })
    await app.hover('css:[role=menu] >> text:Key')
    await app.sleep(500)
    await app.rest()
    await app.shot('key-menu', { clip: [MENU, 'css:[role=menu]#2'], only: true })
  },

  async fit(app) {
    await app.start({ ...CLOSE, ...QUIET })
    await app.click('label:Project key')
    await app.rest()
    await app.shot('key-popover', {
      clip: DIALOG,
      only: true,
      marks: {
        wheel: 'css:[role=dialog] svg',
        lock: 'css:[role=dialog] >> text:Scale lock',
        midi: 'css:[role=dialog] >> has:Drag scale as MIDI ^',
        related: 'css:[role=dialog] >> text:Include related keys',
        none: 'css:[role=dialog] >> text:No project key'
      }
    })
    await app.key('Escape')
    await loops(app)
    await app.click('css:[role=group][aria-label=Category] >> text:Bass')
    await app.rest()
    await app.shot('key-column', { clip: [249, 141, 790, 264] })
    await app.start({ ...CLOSE, ...QUIET, project: { sync: false, matchKey: false } })
    await app.shot('project-controls', { clip: [607, 4, 364, 40] })
  },

  async pick(app) {
    await app.start({ ...CLOSE, ...QUIET })
    await loops(app)
    for (const name of ['DT2_Drum_Loop_118_01', 'DT2_Drum_Loop_128_03', 'DT2_Break_Loop_174_04', 'DT2_Break_Loop_128_06'])
      await app.click(`has:${name}`, { keys: 'ctrl' })
    await app.rest()
    await app.shot('picked', { clip: [232, 136, 1128, 414] })
    await app.shot('picked-bar', {
      clip: 'text:4 picked ^',
      only: true,
      marks: {
        count: 'text:4 picked',
        key: 'text:4 picked ^ >> text:Key',
        tempo: 'text:4 picked ^ >> text:Tempo',
        rename: 'text:4 picked ^ >> text:Rename…',
        star: 'text:4 picked ^ >> label:Add to favorites',
        collect: 'text:4 picked ^ >> label:Add to collection',
        more: 'text:4 picked ^ >> label:More:',
        drag: 'text:4 picked ^ >> text:Drag 4',
        clear: 'text:4 picked ^ >> label:Clear picks'
      }
    })

    await app.key('r', { keys: 'ctrl' })
    await app.sleep(500)
    await app.click('css:[role=dialog] >> label:New name').catch(() => app.click('css:[role=dialog] input'))
    await app.key('a', { keys: 'ctrl' })
    await app.key('Backspace')
    await app.click('css:[role=dialog] >> text:Category')
    await app.type('_')
    await app.click('css:[role=dialog] >> text:BPM')
    await app.type('_')
    await app.click('css:[role=dialog] >> text:Number')
    await app.click('css:[role=dialog] >> text:01')
    await app
      .click('css:[role=dialog] >> has:Leave out a tempo ^ >> css:[role=switch]')
      .catch(() => app.click('css:[role=dialog] >> has:Leave out a tempo'))
    await app.rest()
    await app.sleep(500)
    await app.shot('rename', {
      clip: DIALOG,
      only: true,
      marks: {
        name: 'css:[role=dialog] input',
        presets: 'css:[role=dialog] >> has:Presets',
        insert: 'css:[role=dialog] >> text:Insert ^',
        formats: 'css:[role=dialog] >> text:Tempo',
        preview: 'css:[role=dialog] >> text:Preview'
      }
    })
    await app.key('Escape')
    await app.key('m', { keys: 'ctrl+shift' })
    await app.sleep(600)
    await app.rest()
    await app.shot('move', { clip: DIALOG, only: true })
    await app.key('Escape')
    await app.key('Backspace', { keys: 'ctrl' })
    await app.sleep(500)
    await app.rest()
    await app.shot('trash', { clip: 'css:[role=alertdialog]', only: true })
  },

  async library(app) {
    await app.start({ ...CLOSE, ...QUIET })
    await app.click('text:Duplicates')
    await app.sleep(500)
    await app.click('text:Kicks')
    await app.rest()
    await app.sleep(300)
    await app.shot('duplicates', { clip: [232, 48, 1128, 782] })

    await app.start({ ...CLOSE, ...QUIET })
    await app.click('text:Add folder…')
    await app.sleep(900)
    await app.rest()
    await app.shot('add-folder', { clip: DIALOG, only: true })

    await app.start({ ...CLOSE, ...QUIET, query: '?slow-drive' })
    await app.sleep(1500)
    await app.rest()
    await app.shot('slow-drive', { clip: [1036, 56, 316, 172] })
    await app.click('text:How to move them…')
    await app.sleep(500)
    await app.rest()
    await app.shot('slow-drive-steps', { clip: DIALOG, only: true })

    await app.start({ ...WINDOW, ...QUIET })
    for (const name of ['Recordings', 'Splice', 'Sample Packs']) {
      await app.click(`css:nav >> text:${name}`, { button: 'right' })
      await app.click('css:[role=menu] >> has:Remove from library')
      await app.click('css:[role=alertdialog] >> text:Remove')
      await app.sleep(300)
    }
    await app.rest()
    await app.sleep(5500)
    await app.shot('welcome', { clip: [500, 72, 592, 330] })
  },

  async editor(app) {
    await app.start({ ...WINDOW, ...QUIET })
    await reese(app)
    await app.key('e')
    await app.sleep(500)
    await app.drag([680, 330], [842, 330])
    await app.key('Backspace')
    await app.drag([356, 330], [518, 330])
    await app.rest()
    await app.sleep(300)
    await app.shot('editor', {
      marks: {
        back: 'label:Back to the browser',
        ruler: [32, 132, 1296, 18],
        region: [356, 180, 324, 296],
        cut: 'label:Cut out:',
        tempo: [32, 492, 248, 262],
        pitch: [294, 492, 248, 262],
        loop: [556, 492, 248, 262],
        shape: [818, 492, 248, 262],
        output: [1080, 492, 248, 262],
        transport: [32, 785, 212, 36],
        zoom: [1200, 787, 128, 32],
        revert: 'text:Revert edits'
      }
    })

    await app.start({ ...CLOSE, ...QUIET })
    await reese(app)
    await app.key('e')
    await app.sleep(500)
    await app.shot('card-tempo', { clip: [32, 492, 248, 262] })
    await app.shot('card-pitch', { clip: [294, 492, 248, 262] })
    await app.shot('card-shape', { clip: [818, 492, 248, 262] })
    await app.shot('card-output', { clip: [1080, 492, 248, 262] })
    await app.drag([356, 330], [518, 330])
    await app.rest()
    await app.shot('card-region', { clip: [556, 492, 248, 262] })
    await app.shot('stage-region', { clip: [20, 126, 1320, 356] })
    await app.key('Backspace')
    await app.rest()
    await app.shot('card-cut', { clip: [556, 492, 248, 262] })
    await app.click('css:[role=group][aria-label=Snap] >> text:Beat')
    await app.drag([1009, 330], [1160, 330])
    await app.key('Backspace', { keys: 'shift' })
    await app.rest()
    await app.shot('stage-cuts', { clip: [20, 126, 1320, 356], marks: { cut: 'label:Cut out:', silence: 'label:Silenced:' } })
  },

  async slicer(app) {
    await app.start({ ...WINDOW, ...QUIET })
    await reese(app)
    await app.click('label:Slicer:')
    await app.sleep(900)
    // Another order: some pads play another cell, one is out and one is muted.
    await app.key('3')
    for (let i = 0; i < 6; i++) await app.key('ArrowRight', { keys: 'alt', wait: 40 })
    await app.key('5')
    for (let i = 0; i < 2; i++) await app.key('ArrowLeft', { keys: 'alt', wait: 40 })
    await app.key('6')
    await app.click('css:main >> label:Mute')
    await app.key('8')
    await app.key('Backspace')
    await app.key('3')
    await app.run('document.activeElement.blur()')
    await app.rest()
    await app.sleep(500)
    await app.shot('slicer', {
      marks: {
        sample: [24, 56, 500, 32],
        cells: [576, 56, 248, 32],
        step: [844, 56, 143, 32],
        time: 'css:[role=group][aria-label=Time]',
        undo: [1166, 59, 52, 26],
        wave: 'css:main >> css:[role=group][aria-label^="The sample, cut"]',
        pads: [68, 332, 1224, 92],
        strip: [164, 429, 1058, 14],
        panel: [33, 458, 1294, 167],
        knobs: [33, 645, 1294, 118],
        foot: [32, 789, 571, 32],
        render: [1068, 789, 260, 32]
      }
    })
    await app.browser.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 830, deviceScaleFactor: 2, mobile: false })
    await app.sleep(500)
    await app.shot('slicer-cells', { clip: [20, 98, 1320, 350] })
    await app.shot('slicer-bar', { clip: [564, 48, 664, 48] })
    await app.shot('slicer-knobs', {
      clip: [33, 640, 1294, 125],
      marks: Object.fromEntries(
        ['Position', 'Size', 'Grains', 'Tune', 'Space', 'Ambient', 'Output'].map((k) => [
          k.toLowerCase(),
          `css:[role=slider][aria-label=${k}]`
        ])
      )
    })
    await app.shot('slicer-foot', {
      clip: [16, 779, 1328, 51],
      marks: {
        play: 'label:Play or stop',
        take: 'label:Play the pattern and record',
        click: 'css:footer >> label:Metronome',
        tempo: 'label:Whose tempo',
        passes: 'label:Render 2 passes',
        render: 'label:Write the pattern',
        takes: 'label:The takes you made'
      }
    })
    await app.icons({
      mute: 'css:main >> label:Mute',
      takeout: 'css:main >> label:Take out',
      undo: 'label:Undo',
      redo: 'label:Redo',
      linked: 'label:Size: linked',
      own: 'label:Position:'
    })
    await app.click('css:main >> label:Step 3, #1', { button: 'right' })
    await app.rest()
    await app.shot('pad-menu', { clip: MENU, only: true })
    await app.key('Escape')

    await app.click('css:main >> text:Envelope')
    await app.click('css:main >> has:None')
    await app.rest()
    await app.sleep(200)
    await app.shot('envelope-presets', { clip: MENU, only: true })
    await app.click('css:[role=menu] >> has:Pump')
    await app.rest()
    await app.sleep(300)
    await app.shot('envelope', {
      clip: [33, 458, 1294, 182],
      marks: {
        show: 'css:[role=group][aria-label="What the step shows"]',
        preset: 'css:main >> has:Pump',
        target: 'css:main >> text:Low-pass ^'
      }
    })
    await app.click('label:Write the pattern')
    await app.sleep(2500)
    await app.rest()
    await app.shot('slicer-takes', { clip: [916, 672, 428, 158] })
  },

  async map(app) {
    await app.start({ ...WINDOW, ...QUIET })
    await app.click('label:Sound map')
    await app.sleep(1200)
    await app.click([700, 420])
    await app.sleep(500)
    await app.key('g')
    await app.sleep(900)
    await app.rest([640, 820])
    await app.shot('map', {
      marks: {
        color: 'label:Color by',
        arrange: 'label:Arrange by',
        legend: [248, 790, 330, 24],
        mode: 'label:Dragging on the map',
        zoom: [994, 728, 26, 82],
        panel: 'css:aside'
      }
    })
    await app.icons({ audition: 'label:Drag to hear', lasso: 'label:Drag to lasso', fit: 'label:Fit map' })

    await app.start({ ...CLOSE, ...QUIET })
    await reese(app)
    await app.key('g')
    await app.sleep(1200)
    await app.rest([640, 820])
    await app.shot('similar', {
      clip: 'css:aside',
      marks: {
        source: 'css:aside >> has:Nightdrive_Reese_Loop_118',
        compare: 'label:Compare by',
        score: [1262, 300, 90, 20],
        find: 'label:Hum, beatbox',
        scope: 'css:aside >> has:All sources'
      }
    })
    await app.click('label:Hum, beatbox')
    await app.sleep(1800)
    await app.shot('find-by-recording', { clip: [1040, 774, 320, 56] })
  },

  async lab(app) {
    await app.start({ ...WINDOW, ...QUIET, lab: { tool: 'scales', pc: 9, scaleId: 'dorian' } })
    await reese(app)
    await app.click('label:Lab:')
    await app.sleep(300)
    await app.rest([640, 822])
    await app.shot('scales', {
      marks: {
        root: 'label:Root note',
        list: [242, 104, 191, 710],
        shape: 'label:Scale shape',
        keys: 'label:Keyboard',
        play: 'label:Play the scale',
        chords: [464, 474, 596, 206],
        modes: 'label:Modes by brightness',
        project: [1097, 108, 247, 94],
        library: [1097, 222, 247, 264],
        mix: [1097, 506, 247, 202]
      }
    })
    await app.click('text:Progressions')
    await app.rest([640, 822])
    await app.shot('progressions', {
      marks: {
        key: [248, 54, 79, 32],
        feel: [781, 56, 282, 28],
        play: [1119, 54, 84, 32],
        bars: [252, 140, 808, 104],
        roll: [252, 261, 808, 130],
        next: [252, 408, 300, 90],
        scale: [252, 520, 808, 118],
        borrowed: [252, 654, 576, 112],
        drag: [1097, 108, 247, 64],
        save: [1097, 192, 247, 54],
        presets: [1097, 266, 247, 292],
        sound: 'label:Sound#1'
      }
    })
    await app.click('text:Key finder')
    await app.rest([640, 822])
    await app.shot('finder', {
      marks: {
        source: [248, 54, 228, 32],
        profile: [252, 178, 788, 162],
        along: [252, 360, 788, 142],
        likely: [1077, 106, 267, 158],
        scales: [1077, 284, 267, 190],
        use: [1077, 574, 267, 60],
        project: [1077, 650, 267, 96]
      }
    })
    await app.click('text:Notes I hear')
    for (const at of [
      [0.05, 0.9],
      [0.19, 0.9],
      [0.32, 0.9]
    ])
      await app.click('css:main [role=group][aria-label*=eyboard]', { at }).catch(() => {})
    await app.rest([640, 822])
    await app.shot('finder-notes', { clip: [236, 50, 1124, 432] })

    await app.start({ ...WINDOW, ...QUIET, lab: { tool: 'tempo', pc: 9, scaleId: 'dorian' } })
    await app.click('css:[role=tab]#2')
    await app.select('DT2_Kick_Round_G#_01')
    await app.click('label:Lab:')
    await app.rest([640, 822])
    await app.shot('tempo-tuning', {
      marks: {
        tempo: [252, 108, 300, 56],
        lengths: [252, 184, 768, 248],
        bars: [252, 451, 660, 70],
        hz: [1057, 108, 287, 202],
        tune: [1057, 330, 287, 200]
      }
    })
  },

  async midi(app) {
    await app.start({ ...WINDOW, ...QUIET })
    await app.click('css:[role=tab]#4')
    await app.click('has:CM1_Chord_Prog_90_Em_02')
    await app.rest()
    await app.sleep(500)
    await app.shot('midi', {
      clip: [232, 48, 1128, 782],
      marks: {
        tab: 'css:[role=tab]#4',
        categories: 'label:Category',
        rolls: [573, 185, 96, 292],
        roll: 'css:section[aria-label=Preview] [role=slider]',
        sound: 'css:section[aria-label=Preview] >> text:Keys ^^',
        daw: 'css:section[aria-label=Preview] >> text:DAW',
        drag: 'css:section[aria-label=Preview] >> label:Drag into'
      }
    })
    await app.click('has:CM1_Drum_Groove_140_06')
    await app.sleep(400)
    await app.click('css:section[aria-label=Preview] >> has:Kit')
    await app.sleep(300)
    await app.rest()
    await app.shot('midi-kit', { clip: DIALOG, only: true })
  },

  async record(app) {
    await app.start({ ...CLOSE, ...QUIET })
    await app.click('label:Record (R)')
    await app.sleep(400)
    await app.rest()
    await app.shot('record-source', { clip: [1020, 48, 340, 260] })
    await app.click('text:One app')
    await app.sleep(500)
    await app.rest()
    await app.shot('record-apps', { clip: MENU, only: true }).catch(() => app.shot('record-apps', { clip: [1020, 48, 340, 500] }))
    await app.key('Escape')
    await app.click('text:Everything you hear')
    await app.sleep(700)
    await app.rest()
    await app.shot('record-ready', {
      clip: [1020, 48, 340, 372],
      marks: {
        source: 'label:Recording from',
        stage: [1037, 152, 307, 124],
        arm: 'label:Arm: record',
        threshold: 'label:Threshold',
        start: 'css:aside >> text:Start on sound',
        stop: 'label:Stop after silence',
        keep: 'css:aside >> text:Keep going'
      }
    })
    for (let take = 0; take < 3; take++) {
      await app.key('r')
      await app.sleep(take === 0 ? 3200 : 2600)
      if (take === 0) await app.shot('record-on', { clip: [1020, 48, 340, 372] })
      await app.key('r')
      await app.sleep(700)
    }
    await app.sleep(500)
    await app.rest()
    await app.shot('takes', { clip: [1020, 420, 340, 226], marks: { options: 'label:Takes options' } })
    await app.click('label:Takes options')
    await app.rest()
    await app.shot('takes-menu', { clip: MENU, only: true })
  },

  async mini(app) {
    await app.start({ ...CLOSE, ...QUIET, size: [1360, 830] })
    await reese(app)
    await app.click('label:Switch to the mini')
    await app.browser.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 600, deviceScaleFactor: 3, mobile: false })
    await app.sleep(700)
    await app.rest([200, 300])
    await app.rest([399, 599])
    const marks = {
      ontop: 'label:Staying on top',
      full: 'label:Back to the full',
      search: 'label:Search samples ^',
      project: [12, 102, 251, 32],
      types: 'label:Sample type',
      list: [6, 186, 388, 256],
      wave: 'label:Waveform of',
      drag: 'css:section[aria-label=Preview] >> label:Drag into'
    }
    await app.shot('mini', { marks })
    await app.icons({ full: 'label:Back to the full', ontop: 'label:Staying on top' })
    await app.click('label:Record (R)')
    await app.sleep(700)
    await app.rest([399, 599])
    await app.shot('mini-record')
  },

  async settings(app) {
    await app.start({ size: [1360, 870], at: 2 })
    await app.click('label:Settings')
    await app.sleep(400)
    await app.rest()
    await app.shot('settings', { clip: DIALOG, only: true })
    const section = async (name, title) => {
      await app.run(
        `[...document.querySelectorAll('[role=dialog] section')].find((s) => s.textContent.startsWith(${JSON.stringify(title)})).scrollIntoView({ block: 'center' })`
      )
      await app.sleep(250)
      const r = await app.run(
        `(() => { const r = [...document.querySelectorAll('[role=dialog] section')].find((s) => s.textContent.startsWith(${JSON.stringify(title)})).getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })()`
      )
      await app.shot(name, { clip: r, pad: 14 })
    }
    await app.browser.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 1100, deviceScaleFactor: 2, mobile: false })
    await app.sleep(300)
    await section('settings-playback', 'Playback')
    await section('settings-midi', 'MIDI out')
    await section('settings-library', 'Library folders')
    await section('settings-saved', 'Saved sounds')
    await section('settings-recording', 'Recording')
  }
}

const wanted = process.argv.slice(2)
const queue = Object.entries(groups).filter(([name]) => !wanted.length || wanted.includes(name))
let failed = 0
async function worker() {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const app = await openApp()
    try {
      await next[1](app)
    } catch (e) {
      failed++
      console.error(`${next[0]}: ${e.message}`)
      await app.shot(`failed-${next[0]}`)
    }
    if (app.browser.errors.length) console.error(`${next[0]}: the page had errors\n${app.browser.errors.slice(0, 3).join('\n')}`)
    await app.close()
  }
}
await Promise.all([worker(), worker(), worker(), worker()])
if (failed) process.exitCode = 1
