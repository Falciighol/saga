// The chapters people look things up in: settings, shortcuts, buttons, files, problems, words and the index.

import { bullets, caps, careful, cols, fig, h, icon, note, p, t, table } from './layout.mjs'

const settings = {
  title: 'Settings',
  pages: [
    {
      id: 'settings',
      title: 'Make Saga look right',
      lead: 'Open Settings with the button in the title bar, or press <kbd>Ctrl/⌘</kbd> <kbd>,</kbd>. Everything you change works right away.',
      index: ['Settings', 'Themes', 'Accent color', 'Interface size', 'Fonts'],
      body: () =>
        cols(
          [90, null],
          fig('settings', { w: 88, flat: true }),
          fig('window-light', { w: 128, cap: 'The Paper light theme.' }) +
            bullets(
              '**Theme:** Black dark, Paper light, or the same as your computer.',
              '**Accent:** six colors for buttons and what’s selected.',
              '**Interface size:** 75% to 200%. [[Mod +]] and [[Mod −]] change it anywhere, and [[Mod 0]] goes back to 100%.',
              '**Fonts:** one for names and menus, another for numbers. Some come with Saga, or use any font on your computer.'
            )
        )
    },
    {
      id: 'settings-ref',
      title: 'Every other setting',
      lead: 'In the order you find them. The second column is what Saga starts with.',
      index: ['Defaults', 'Reset settings'],
      body: () =>
        cols(
          [null, null],
          h('Appearance') +
            tight([['Tempos with two decimals', 'Off', 'Always shows ~124.00~ instead of ~124~.']]) +
            h('Playback') +
            tight([
              ['Play on select', 'On', 'Plays a sample as soon as you select it.'],
              ['Play next', 'Off', 'Goes on to the next one when a sample ends.'],
              ['Loop loops', 'On', 'Loops repeat until you stop them.'],
              ['Loop one-shots', 'Off', 'The same for one-shots.'],
              ['MIDI files play on', 'Keys', 'Or Pad, or Pluck.'],
              ['Mini player stays on top', 'On', 'Keeps it above your DAW.'],
              ['Output', 'System default', 'Where you hear Saga.']
            ]) +
            h('MIDI out') +
            tight([
              ['Send MIDI files to your DAW', 'Off', '<<midi-out>>'],
              ['Port, Channel', 'Channel 1', 'Where the notes go. A Mac has a port ready.'],
              ['Follow your DAW’s tempo', 'Off', '<<clock>>']
            ]) +
            note(
              '**Reset settings**, at the very end, puts appearance, playback and update settings back as they were. The rest stays, as do your library and favorites.'
            ),
          h('Library folders') +
            tight([
              ['Your folders', '', 'Leave folders out, change location, rescan, remove. <<folders>>'],
              ['Leave out folders named', 'Empty', 'In every library folder. ~*~ stands for anything.'],
              ['Show copies as one', 'On', '<<duplicates>>']
            ]) +
            h('Saved sounds') +
            tight([
              ['Location', '~Music/Saga~', 'For renders, variations and recordings.'],
              ['Renders', '', 'How much space they take, and a way to clear old ones. <<files>>']
            ]) +
            h('Recording') +
            tight([
              ['Shortcut from anywhere', 'None', 'Records while your DAW is in front.'],
              ['Hidden apps', 'None', '**Show all** brings them back.'],
              ['File format', '24-bit', 'Or 32-bit float.'],
              ['Unsaved takes', 'Keep', 'Or Trash them after 7 days, or on quitting.']
            ]) +
            h('Updates') +
            tight([['Check automatically', 'On', 'The only thing Saga uses the internet for.']])
        )
    }
  ]
}

function tight(rows) {
  return table(['Setting', 'At first', 'What it does'], rows, [43, 23]).replace('<table>', '<table class="tight">')
}

const WINDOWS = { Mod: 'Ctrl', Alt: 'Alt', '⇧': 'Shift', Lb: '[', Rb: ']', '⌫': 'Backspace' }
const MAC = { Mod: '⌘', Alt: '⌥', '⇧': 'Shift', Lb: '[', Rb: ']' }

/** Shortcuts as [what, keys]. "|" stands between keys that do the same. */
const shortcuts = (rows) => {
  const cell = (keys, names) =>
    keys
      .split('|')
      .map((k) => `<span class="keys">${caps(k, names)}</span>`)
      .join(' &nbsp;')
  return `<table class="tight"><colgroup><col><col style="width:31mm"><col style="width:29mm"></colgroup><thead><tr><th>To</th><th>Windows</th><th>Mac</th></tr></thead><tbody>${rows
    .map(([what, keys]) => `<tr><td>${t(what)}</td><td>${cell(keys, WINDOWS)}</td><td>${cell(keys, MAC)}</td></tr>`)
    .join('')}</tbody></table>`
}

const button = (name, label, keys, what) =>
  `<tr><td>${name === 'record' ? '<span class="recdot"></span>' : icon(name)}</td><td><b>${label}</b></td><td>${keys ? t(`[[${keys}]]`) : ''}</td><td>${t(what)}</td></tr>`
const buttons = (title, rows) =>
  `${h(title)}<table class="tight"><colgroup><col style="width:7mm"><col style="width:33mm"><col style="width:20mm"><col></colgroup><tbody>${rows.map((r) => button(...r)).join('')}</tbody></table>`

const lookup = {
  title: 'Look it up',
  pages: [
    {
      id: 'keys',
      title: 'Shortcuts: browse and edit',
      lead: 'Single keys work when the cursor isn’t in a text field. The same list is in Settings › Keyboard.',
      index: ['Keyboard shortcuts'],
      body: () =>
        cols(
          [null, null],
          h('Browse') +
            shortcuts([
              ['Go through samples (Shift for 10)', '↑|↓'],
              ['Play or pause', 'Space'],
              ['Play from the start', 'Enter'],
              ['Back to the start', '←'],
              ['Pick or unpick the sample you’re hearing', 'X|Mod Enter'],
              ['Pick all results', 'Mod A'],
              ['Pick several', 'Mod click|⇧ click'],
              ['Favorite', 'F'],
              ['Loop', 'L'],
              ['Search', 'Mod K|/'],
              ['Filters', 'Mod ⇧ F'],
              ['Clear, close or stop, whichever comes first', 'Esc']
            ]) +
            h('Files') +
            shortcuts([
              ['Rename', 'Mod R'],
              ['Move to another folder', 'Mod ⇧ M'],
              ['Move to the Trash', 'Mod ⌫'],
              ['Take out of the open collection', '⌫'],
              ['Show in folder', 'Mod ⇧ R']
            ]),
          h('Fit your track') +
            shortcuts([
              ['Sync to the project tempo', 'S'],
              ['Match the project key', 'K'],
              ['Tap the tempo', 'T'],
              ['Pitch down or up', 'Lb|Rb'],
              ['Reverse', '⇧ R']
            ]) +
            h('In the editor') +
            shortcuts([
              ['Open or close the editor', 'E'],
              ['Cut out the selected part', '⌫'],
              ['Silence it', '⇧ ⌫'],
              ['Undo a cut', 'Mod Z'],
              ['Redo it', 'Mod ⇧ Z']
            ]) +
            h('Window') +
            shortcuts([
              ['Settings', 'Mod ,'],
              ['Bigger or smaller interface', 'Mod +|Mod −'],
              ['Interface at 100%', 'Mod 0'],
              ['Open or close a folder with all inside closed', 'Alt click']
            ])
        )
    },
    {
      id: 'keys-tools',
      title: 'Shortcuts: views and tools',
      lead: 'Some keys do something else inside a tool. Leave it, and they’re back to normal.',
      index: ['Keyboard shortcuts'],
      body: () =>
        cols(
          [null, null],
          h('Views') +
            shortcuts([
              ['Sound map, or back to the list', 'M'],
              ['The Lab', 'H'],
              ['The Slicer', 'C'],
              ['Find similar sounds', 'G'],
              ['On the map: walk the similar sounds', '↑|↓']
            ]) +
            h('In the Lab') +
            shortcuts([
              ['Play the scale or progression', 'Space'],
              ['Scales: another scale', '↑|↓'],
              ['Scales: another root', '←|→'],
              ['Progressions: pick a bar', '←|→'],
              ['Progressions: change its chord', '↑|↓'],
              ['Progressions: clear the bar', '⌫'],
              ['Stop the sound', 'Esc']
            ]) +
            h('Record') +
            shortcuts([
              ['Open the panel, arm, record now, stop', 'R'],
              ['Disarm, or stop and keep the take', 'Esc'],
              ['In the takes: save', 'Mod S'],
              ['In the takes: rename', 'F2'],
              ['In the takes: move to the Trash', '⌫']
            ]),
          h('In the Slicer') +
            shortcuts([
              ['Play or stop the pattern', 'Space'],
              ['Another sample, same pattern', '↑|↓'],
              ['Previous or next step (Shift for 8)', '←|→'],
              ['Give the step another cell', 'Alt ←|Alt →'],
              ['Play a step on this page', '1|…|8'],
              ['Take the step out, or put it back', '⌫'],
              ['Copy a step’s knobs and envelope', 'Mod C'],
              ['Paste them', 'Mod V'],
              ['Undo', 'Mod Z'],
              ['Redo', 'Mod ⇧ Z'],
              ['Record a live take, or stop it', 'R']
            ]) +
            h('With the mouse') +
            table(
              ['Do this', 'To'],
              [
                ['[[Alt click]] a tag in Filters', 'leave that tag out'],
                ['[[Mod]] and scroll', 'zoom in the editor, the Slicer and on the map'],
                ['[[⇧]] and drag, on the map', 'switch between listening and drawing around dots'],
                ['[[⇧]] and drag, in the Slicer', 'move in finer steps'],
                ['[[⇧ click]] a chord in Scales', 'put it in your progression']
              ],
              [56]
            ).replace('<table>', '<table class="tight">')
        )
    },
    {
      id: 'buttons',
      title: 'Button guide',
      lead: 'The buttons without words, and what they’re called.',
      index: ['Buttons', 'Icons'],
      body: () =>
        cols(
          [null, null],
          buttons('Title bar and views', [
            ['volume', 'Volume', '', 'How loud Saga plays.'],
            ['record', 'Record', 'R', 'Opens the Record panel.'],
            ['mini', 'Mini player', '', 'Shrinks Saga to a small window.'],
            ['settings', 'Settings', 'Mod ,', ''],
            ['list', 'List', '', 'Your samples in a list.'],
            ['map', 'Sound map', 'M', 'Your samples as dots.'],
            ['lab', 'Lab', 'H', 'Scales, chords and keys.'],
            ['slicer', 'Slicer', 'C', 'Cut a sample into a pattern.']
          ]) +
            buttons('Sidebar and list', [
              ['favorites', 'Favorite', 'F', 'Filled in when it’s one.'],
              ['played', 'Recently played', '', ''],
              ['added', 'Recently added', '', ''],
              ['duplicates', 'Duplicates', '', 'Sounds you have more than once.'],
              ['shuffle', 'Shuffle', '', 'Another order every time.'],
              ['columns', 'Choose columns', '', 'What the list shows.'],
              ['grip', 'Grip', '', 'Drag from here, or anywhere on the row.']
            ]) +
            buttons('Sound map', [
              ['audition', 'Drag to hear', '', 'Plays every sound you pass.'],
              ['lasso', 'Drag to lasso', '', 'Draws around a group.'],
              ['fit', 'Fit map', '', 'Shows all of it.']
            ]),
          buttons('Preview and editor', [
            ['play', 'Play', 'Space', ''],
            ['loop', 'Loop', 'L', 'Repeats the sample.'],
            ['next', 'Play next', '', 'Goes on down the list.'],
            ['reverse', 'Reverse', '⇧ R', 'Plays it backwards.'],
            ['click', 'Metronome', '', 'Clicks along.'],
            ['similar', 'Find similar', 'G', ''],
            ['edit', 'Edit', 'E', 'Opens the editor.'],
            ['collect', 'Collect', '', 'Adds it to a collection.'],
            ['reveal', 'Show in folder', '', 'Finds the file on your computer.']
          ]) +
            buttons('Slicer', [
              ['linked', 'Linked', '', 'The knob turns every step.'],
              ['own', 'Not linked', '', 'It turns the selected step.'],
              ['mute', 'Mute', '', 'The step is silent and keeps its place.'],
              ['takeout', 'Take out', '⌫', 'The step leaves the pattern.'],
              ['undo', 'Undo', 'Mod Z', ''],
              ['redo', 'Redo', 'Mod ⇧ Z', '']
            ]) +
            buttons('Mini player', [
              ['ontop', 'On top', '', 'Stays above other windows.'],
              ['full', 'Full window', '', 'Back to the whole of Saga.']
            ])
        )
    },
    {
      id: 'files',
      title: 'Where Saga keeps things',
      lead: 'Your samples stay in their own folders. What you make with Saga goes in the saved sounds folder.',
      index: ['Saved sounds folder', 'Renders', 'Backing up', 'Clearing renders'],
      body: () =>
        cols(
          [150, null],
          h('Saved sounds') +
            table(
              ['Folder', 'What’s in it', 'Cleared?'],
              [
                [
                  '~Music/Saga/Renders~',
                  'Samples you changed and dragged, and MIDI clips. Your DAW projects use these files.',
                  'Only when you ask'
                ],
                ['~Music/Saga/Variations~', 'What you save from the editor and the Slicer. Part of your library.', 'Never'],
                ['~Music/Saga/Recordings~', 'Takes you saved or dragged. Part of your library.', 'Never']
              ],
              [46, 70]
            ) +
            p(
              'Choose another place under Settings › **Saved sounds**. Files you already have stay where they are, so your projects keep working.'
            ) +
            h('Saga’s own folder') +
            p(
              'What Saga knows about your samples is in one folder: tempos, keys, favorites, tags and collections. Takes you haven’t saved are there too. To back it up, quit Saga and copy it.'
            ) +
            table(
              ['On', 'Saga’s own folder'],
              [
                ['Windows', '~%APPDATA%\\com.falcighol.saga~'],
                ['Mac', '~&#126;/Library/Application Support/com.falcighol.saga~']
              ],
              [46]
            ),
          fig('settings-saved', { w: 92, cap: 'Settings › Saved sounds shows how much space renders take.' }) +
            h('Make room') +
            p('Choose which renders to clear, by age, then click **Clear**. They go to your computer’s Trash.') +
            careful(
              'Projects that use a render you cleared will miss it. Clearing the ones older than a month is the safest choice, and you can put them back from the Trash.'
            )
        )
    },
    {
      id: 'trouble',
      title: 'When something isn’t right',
      lead: 'The usual questions, and what to try first.',
      index: ['Problems', 'No sound', 'Missing samples', 'Missing files in a DAW'],
      body: () =>
        cols(
          [null, null],
          trouble([
            [
              'I don’t hear anything',
              'Check the volume in the title bar, then Settings › Playback › **Output**. For a MIDI file, see if **DAW** is on under Sound: its notes then go to your DAW.'
            ],
            [
              'A sample I have isn’t in the list',
              'Click **All samples**, choose the type **All**, and clear the search and filters. Still missing? It may share a row with a copy, or be excluded. Right-click its library folder to include it again.'
            ],
            [
              'Samples say they’re not connected',
              'Connect the drive. If you moved the folder, right-click it › **Change location…**. <<folders>>'
            ],
            [
              'A loop doesn’t play in time',
              'Its tempo may be wrong, or counted at half or double. Click the tempo in the preview. <<tempo>>'
            ],
            [
              'A sample clashes with my track',
              'Check its key by ear, above all if it has ≈. The key finder lets you play along to compare. <<finder>>'
            ],
            [
              'The scan takes very long',
              'Listening to thousands of samples takes a while, more so from a hard disk or a network drive. You can use Saga meanwhile. If the drive is the cause, Saga says so. <<folders>>'
            ]
          ]),
          trouble([
            [
              'My DAW can’t find a file',
              'It was renamed, moved or cleared. Use **Undo** if the note is still there, or put it back from the Trash. Or show your DAW where the file is now.'
            ],
            [
              'The drag tile says it couldn’t render',
              'Click it to try again. If it happens again, check that the sample’s drive is connected and that there’s room on your disk.'
            ],
            [
              'Saga records silence from an app',
              'On a Mac, Saga needs permission to record other apps. If you said no, use the **Open settings** button Saga shows. Also check that the app is playing.'
            ],
            [
              'Shortcuts do nothing',
              'The cursor is probably in a text field. Press [[Esc]], then try again. An open window, such as Settings, also has the keys to itself.'
            ],
            ['A key does something else', 'In the Lab, the Slicer and the takes, some keys have their own meaning. <<keys-tools>>'],
            ['Everything is too small or too big', '[[Mod +]] and [[Mod −]] change the size anywhere. [[Mod 0]] puts it back.']
          ])
        )
    },
    {
      id: 'words',
      title: 'Words Saga uses',
      lead: 'Short meanings, with the page that says more.',
      index: ['Glossary'],
      body: () =>
        `<div class="cols" style="grid-template-columns:1fr 1fr">${[
          [
            ['BPM', 'Beats per minute, the tempo of a track or loop.'],
            ['Camelot', 'A number and a letter for each key, such as 8A for A minor. Neighbors mix well.'],
            ['Category', 'What a sound is: kick, bass, vocal and so on. <<types>>'],
            ['Cell', 'One of the equal or hand-cut parts of a sample in the Slicer. <<cells>>'],
            ['Collection', 'A group of samples you make. The files stay where they are. <<favorites>>'],
            ['Compatible keys', 'Your key, its two neighbors on the wheel, and its relative major or minor.'],
            ['Copies', 'Samples with exactly the same audio. <<duplicates>>'],
            ['DAW', 'The program you make music in, such as Live, Logic, Cubase or FL Studio.'],
            ['Envelope', 'How something changes while a sound plays. <<envelopes>>'],
            ['Formants', 'What makes a voice sound like that voice. Keeping them avoids the chipmunk effect.'],
            ['Grain', 'A short piece of sound, played by itself or over and over. <<knobs>>'],
            ['Library folder', 'A folder or drive you added to Saga. <<folders>>']
          ],
          [
            ['Loop', 'A sample that repeats in time, usually whole bars.'],
            ['Match', 'Moves a sample to your project key. <<key>>'],
            ['MIDI clock', 'A signal a DAW sends so others can keep its tempo. <<clock>>'],
            ['One-shot', 'A sample that plays once: a hit, a note, an effect.'],
            ['Project tempo and key', 'Your track’s, set in the title bar. <<project>>'],
            ['Relative key', 'The major and minor key with the same notes, such as C and Am.'],
            ['Render', 'The file Saga makes of a changed sample when you drag it. <<drag>>'],
            ['Semitone', 'The step from one key on a piano to the next. Saga writes it as st. A cent is a hundredth of it.'],
            ['Sync', 'Plays loops at your project tempo. <<tempo>>'],
            ['Take', 'Something you recorded, or made in the Slicer. <<takes>>'],
            ['Timbre', 'The color of a sound: dark or bright, clean or noisy.'],
            ['Variation', 'An edited sample you saved to your library. <<output>>']
          ]
        ]
          .map((side) => `<div>${table(['Word', 'Meaning'], side, [38])}</div>`)
          .join('')}</div>`
    },
    { id: 'index', title: 'Index', index: [], body: () => '' }
  ]
}

function trouble(items) {
  return items.map(([question, answer]) => `<div>${h(question)}<div style="margin-top:1mm">${p(answer)}</div></div>`).join('')
}

export const reference = [settings, lookup]
