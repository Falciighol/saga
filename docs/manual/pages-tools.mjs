// The chapters on the tools: the editor, the Slicer, similar sounds, the Lab, MIDI, recording and the mini player.

import { bullets, careful, cols, fig, h, note, p, steps, table, tip, tour } from './layout.mjs'

const editor = {
  title: 'The editor',
  pages: [
    {
      id: 'editor',
      title: 'Edit a sample',
      lead: 'Select a sample and press <kbd>E</kbd>, or click <b>Edit</b> in the preview. Your file never changes: edits are heard, dragged and saved as new files.',
      index: ['Editor', 'Revert edits', 'Zoom'],
      body: () => {
        const x = tour(
          'editor',
          { w: 178, at: { region: 'tl', cut: 'tr', tempo: 'tl', pitch: 'tl', loop: 'tl', shape: 'tl', output: 'tl' } },
          [
            ['back', 'Browser', 'goes back to the list. [[Esc]] does too.'],
            ['ruler', 'Ruler', 'in bars and beats.'],
            ['region', 'Loop region.', 'The part that plays. Drag across the waveform to make one. <<cuts>>'],
            ['cut', 'A cut.', 'This part is skipped. Click it to change it or bring it back.'],
            ['tempo', 'Tempo,', 'as in the preview. <<cards>>'],
            ['pitch', 'Pitch & key,', 'with fine tuning.'],
            ['loop', 'Loop region', 'or the selected cut.'],
            ['shape', 'Shape:', 'reverse, fades, gain and level.'],
            ['output', 'Output:', 'drag, save or export. <<output>>'],
            ['transport', 'Play, Stop, Loop', 'and a metronome click.'],
            ['zoom', 'Zoom.', '[[Mod]] and scroll does the same. **Fit** shows it all.'],
            ['revert', 'Revert edits', 'starts over.']
          ]
        )
        return cols(
          [72, null],
          x.legend,
          x.fig + note('Edits last until you quit Saga. To keep one, drag it into your DAW or click **Save variation**.')
        )
      }
    },
    {
      id: 'cuts',
      title: 'Loop, cut out or silence a part',
      lead: 'Drag across the waveform to select a part. Then loop it, or take it out.',
      index: ['Cutting out a part', 'Silencing a part', 'Trim silence', 'Loop region', 'Crossfade', 'Snap'],
      body: () => {
        const x = tour(
          'stage-cuts',
          { w: 176, at: { cut: 'tc', silence: 'tc' } },
          [
            ['cut', 'Cut out.', 'Saga skips this part and joins up the rest, so the sample gets shorter.'],
            ['silence', 'Silenced.', 'This part is quiet and the sample keeps its length. It’s selected here, so its ends can be dragged.']
          ],
          { n: 2 }
        )
        return cols(
          [null, 52],
          x.fig +
            `<div style="margin-top:5mm">${x.legend}</div>` +
            cols(
              [null, null],
              h('Loop a part') +
                bullets(
                  'Drag across the waveform. That part plays and repeats, and it’s what you’ll drag.',
                  'Drag its ends in the bar above to adjust it.',
                  '**Snap** lands on bars or beats. Turn it off for anything in between.',
                  '**Crossfade** smooths the point where the loop starts again.',
                  '**Loop the whole sample** clears the region.'
                ),
              h('Take something out') +
                bullets(
                  'Select it, then press [[⌫]] to cut it out, or [[⇧ ⌫]] to silence it.',
                  'Click a cut to move its ends, switch between the two, or **Restore** it.',
                  '**Trim silence** does the quiet at the start and end for you.',
                  '[[Mod Z]] takes back a cut. [[Mod ⇧ Z]] does it again.'
                )
            ),
          fig('card-region', { w: 52, cap: 'With a part selected.' }) + fig('card-cut', { w: 52, cap: 'With a cut selected.' })
        )
      }
    },
    {
      id: 'cards',
      title: 'Tempo, pitch and shape',
      lead: '<b>Sync</b> and <b>Match project key</b> are the same switches as in the title bar and the preview, for every sample. The rest is for this one alone.',
      index: ['Fades', 'Gain', 'Normalize', 'Fine tuning', 'Formants', 'Reverse'],
      body: () =>
        cols(
          [80, 80, null],
          fig('card-tempo', { w: 74 }) +
            bullets(
              '**Sync** plays loops at the project tempo.',
              '**Stretch** keeps the pitch. **Repitch** moves it with the speed, like tape.',
              '**Auto** counts it at half or double time when that’s closer. **½×**, **1×** and **2×** decide for it.',
              'The line at the bottom says where the tempo came from.'
            ),
          fig('card-pitch', { w: 74 }) +
            bullets(
              '**Match project key** moves it to your key.',
              '**− and +** add semitones on top, and **Fine** goes 50 cents either way. Double-click it for 0.',
              '**Preserve formants** keeps a voice sounding like the same person when you move it far.'
            ),
          fig('card-shape', { w: 74 }) +
            bullets(
              '**Reverse** plays it backwards.',
              '**Fade in** and **Fade out** are in milliseconds. A few take a click off the start or end.',
              '**Gain** goes from −24 to +12 dB. Double-click it for 0.',
              '**Normalize** brings the loudest peak to −1 dBFS, so samples come in at a similar level.'
            )
        )
    },
    {
      id: 'output',
      title: 'Save your edit',
      lead: 'Three ways out of the editor. They all make a new file and leave the original alone.',
      index: ['Variations', 'Exporting'],
      body: () =>
        cols(
          [72, null],
          fig('card-output', { w: 72, cap: 'The Output card. The tile says what the clip will be.' }),
          table(
            ['Choose', 'When you want to', 'Where the file goes'],
            [
              ['**Drag processed clip**', 'use it in your DAW now', 'Renders, in your saved sounds folder'],
              [
                '**Save variation**',
                'keep it in your library, to find and use again',
                'Variations, in your saved sounds folder. Saga adds that folder to your library.'
              ],
              ['**Export…**', 'put it in a folder of your own, or send it to someone', 'Wherever you choose']
            ],
            [44, 62]
          ) +
            p('New files are WAV. Their names say what’s different, so you can tell them apart: ~Arp Loop (124 BPM, Bm, reversed).wav~.') +
            tip('The saved sounds folder is ~Music/Saga~. You can choose another one under Settings › Saved sounds. <<files>>')
        )
    }
  ]
}

// On the upper edge of a button, where the row above has nothing to cover.
const ON_TOP = [0.5, 0, 0, -0.9]

const slicer = {
  title: 'The Slicer',
  pages: [
    {
      id: 'slicer',
      title: 'Chop a loop into a new one',
      lead: 'Select a sample and press <kbd>C</kbd>. The Slicer cuts it into cells and plays them as steps of a pattern, in time with your track.',
      index: ['Slicer', 'Cells', 'Steps'],
      body: () => {
        const x = tour(
          'slicer',
          { w: 176, at: { cells: ON_TOP, step: ON_TOP, time: ON_TOP, undo: ON_TOP, pads: 'lt', strip: [0, 0.5, -15.1, 0] } },
          [
            ['sample', 'The sample.', 'The arrows, or [[↑]] [[↓]], try another one with the same pattern.'],
            ['cells', 'Cells:', 'how many, and cut equally or by hand.'],
            ['step', 'Step:', 'how long each step lasts.'],
            ['time', 'Stretch or Repitch,', 'as in the preview.'],
            ['undo', 'Undo and redo.', '[[Mod Z]]'],
            ['wave', 'The cells', 'on the waveform. Lines join each one to the steps that play it.'],
            ['pads', 'Pads.', 'Eight steps at a time. Click to hear one. <<cells>>'],
            ['strip', 'The whole pattern.', '**Follow** turns the pages while it plays.'],
            ['panel', 'The selected step,', 'as sound or as an envelope. <<envelopes>>'],
            ['knobs', 'Knobs', 'for the step, or all of them. <<knobs>>'],
            ['foot', 'Play,', 'record a take, and set the pattern’s tempo.'],
            ['render', 'Render', 'writes the pattern to a file. <<slicer-takes>>']
          ]
        )
        return cols(
          [74, null],
          x.legend,
          x.fig + note('Patterns stay when you change the sample or close Saga. So does everything else in the Slicer, except undo.')
        )
      }
    },
    {
      id: 'cells',
      title: 'Cut and rearrange',
      lead: 'At first every step plays its own cell, so the pattern sounds like the sample. Then you move things around.',
      index: ['Threads', 'Pads', 'Cutting by hand', 'Step length', 'Muting a step'],
      body: () =>
        cols(
          [160, null],
          fig('slicer-cells', {
            w: 160,
            cap: 'Step 3 plays cell 9, and step 5 plays cell 3. Step 6 is muted, and step 8 is out of the pattern.'
          }) +
            cols(
              [null, null],
              h('Cut') +
                bullets(
                  'Choose 4, 8, 16, 32 or 64 cells.',
                  'Drag a line to put a cut where you want it. Hold [[Mod]] to land on a hit.',
                  'Double-click the waveform to add a cell, and a line to remove it.',
                  '**Equal** goes back to even cells.'
                ),
              h('Rearrange') +
                bullets(
                  'Drag a step’s line to another cell, or press [[Alt ←]] [[Alt →]].',
                  '[[1]] to [[8]] play the pads on this page.',
                  '[[⌫]] takes a step out, and the pattern gets shorter. **Mute** keeps its place.',
                  '[[Mod C]] [[Mod V]] copy a step’s knobs and envelope to another.'
                )
            ),
          fig('pad-menu', { w: 78, flat: true, cap: 'Right-click a pad.' }) +
            h('How long a step lasts') +
            p(
              '**Auto** splits the sample’s length over its steps, so it stays in time. You can also give every step a note length, from two bars to 1/32T, or make each as long as its cell.'
            )
        )
    },
    {
      id: 'knobs',
      title: 'Shape the steps with knobs',
      lead: 'Each step plays its part of a cell in short pieces, called grains. The knobs decide what the pieces are and how they sound.',
      index: ['Knobs', 'Grains', 'Linked knobs', 'Position', 'Ambient', 'Space'],
      body: () => {
        const x = tour(
          'slicer-knobs',
          { w: 256, at: { position: 'l', size: 'l', grains: 'l', tune: 'l', space: 'l', ambient: 'l', output: 'l' } },
          [
            ['position', 'Position.', 'Where in the cell each grain starts.'],
            ['size', 'Size.', 'How much of the cell each grain plays.'],
            ['grains', 'Grains.', 'How often the part plays again while the step lasts, from two bars to 1/32T.'],
            ['tune', 'Tune.', 'Pitch, up to 24 semitones either way.'],
            ['space', 'Space.', 'Spreads the grains between left and right.'],
            ['ambient', 'Ambient.', 'Sends them into a reverb and flanger.'],
            ['output', 'Output.', 'The level.']
          ],
          { n: 4 }
        )
        return (
          x.fig +
          `<div style="margin-top:5mm">${x.legend}</div>` +
          cols(
            [118, null],
            h('Turn a knob') +
              table(
                ['Do this', 'To'],
                [
                  ['Scroll over it', 'go from mark to mark'],
                  ['Drag it up or down', 'stop anywhere. Hold [[⇧]] for finer steps.'],
                  ['Click its number', 'type a value'],
                  ['Double-click, or [[Alt click]]', 'put it back'],
                  ['Right-click it', 'see its options']
                ],
                [48]
              ),
            h('One step or all of them') +
              p(
                '::linked:: means the knob is linked, and turns every step together. Click the sign, and it only turns the selected step ::own::. Position starts unlinked, the others linked.'
              ) +
              h('Options worth knowing') +
              bullets(
                '**Size:** when a grain is shorter than its time, stop and leave a gap, repeat, or stretch.',
                '**Tune:** count in semitones or cents.',
                '**Output:** a boost for quiet patterns.'
              ) +
              tip('For a stutter, make **Size** small and turn up **Grains**. For a dreamy wash, stretch the grains and add **Ambient**.')
          )
        )
      }
    },
    {
      id: 'envelopes',
      title: 'Give steps an envelope',
      lead: 'An envelope changes a step while it plays: it can pluck, swell, pump or open a filter. Choose <b>Envelope</b> next to the step’s name.',
      index: ['Envelopes', 'Low-pass filter', 'High-pass filter', 'Pump'],
      body: () => {
        const x = tour(
          'envelope',
          { w: 196, at: { show: 't', preset: 't', target: 't' } },
          [
            ['show', 'Sound or Envelope.', 'What this panel shows.'],
            ['preset', 'Shape.', 'Pick a preset, or save your own.'],
            ['target', 'What it moves:', 'volume, a low-pass or high-pass filter, or how much Ambient the step gets.']
          ],
          { n: 3 }
        )
        return cols(
          [198, null],
          x.fig +
            `<div style="margin-top:6mm">${x.legend}</div>` +
            cols(
              [null, null],
              h('Draw it') +
                table(
                  ['Do this', 'To'],
                  [
                    ['Drag a point', 'move it. [[Mod]] lands on grains and eighths of the step.'],
                    ['Drag a line', 'bend it'],
                    ['Double-click the line', 'add a point, up to 32'],
                    ['Double-click a point', 'remove it']
                  ],
                  [38]
                ),
              h('Every step or just one') +
                p(
                  'Like the knobs, the envelope is linked at first, so all steps share it. Click ::linked:: to shape the selected step alone.'
                ) +
                tip('Pump with Volume, linked, gives you the ducking of a sidechain. Swell with Low-pass opens each step up.')
            ),
          fig('envelope-presets', { w: 46, flat: true, cap: 'The presets.' })
        )
      }
    },
    {
      id: 'slicer-takes',
      title: 'Play, render and record a pattern',
      lead: 'When it sounds right, turn the pattern into a sample.',
      index: ['Rendering a pattern', 'Live takes', 'Takes, in the Slicer', 'Pattern tempo'],
      body: () => {
        const x = tour(
          'slicer-foot',
          { w: 256, at: { play: 't', take: 't', click: 't', tempo: 't', passes: 't', render: 't', takes: 't' } },
          [
            ['play', 'Play', 'or stop. [[Space]]'],
            ['take', 'Record a live take.', '[[R]]'],
            ['click', 'Metronome.', ''],
            ['tempo', 'Tempo:', 'your project’s, the sample’s, or one of its own. Type a number for that.'],
            ['passes', 'Passes.', 'Render writes the pattern 1, 2 or 4 times.'],
            ['render', 'Render', 'to a new file.'],
            ['takes', 'Takes', 'you’ve made here.']
          ],
          { n: 4 }
        )
        return (
          x.fig +
          `<div style="margin-top:5mm">${x.legend}</div>` +
          cols(
            [76, 76, null],
            h('Render') +
              p(
                'Writes the pattern exactly as it plays, as a loop that repeats without a gap. It takes a moment, and then the takes open.'
              ),
            h('Record a live take') +
              p(
                'Press [[R]] and turn the knobs while it plays. Recording starts at the next bar. Press [[R]] again to stop and keep it. A take can last 15 minutes.'
              ),
            fig('slicer-takes', { w: 88, crop: [0.1, 1], cap: 'Drag a take into your DAW, or save it.' }) +
              p('A saved take goes to **Variations** in your saved sounds, with its new tempo in its name, and joins your library.')
          ) +
          tip('While a pattern plays, press [[↓]] to put the next sample of your list through it. One idea, fifty breaks.')
        )
      }
    }
  ]
}

const similar = {
  title: 'Find similar sounds',
  pages: [
    {
      id: 'similar',
      title: 'Find sounds like this one',
      lead: 'Like a kick, but it’s not quite right? Select it and press <kbd>G</kbd>. Saga lists the closest sounds in your library.',
      index: ['Similar sounds', 'Find by recording', 'Timbre'],
      body: () => {
        const x = tour('similar', { w: 66, at: { source: [1, 0.5, 11.5, 0], compare: 'r', score: 'r', scope: [1, 0.5, 11, 0] } }, [
          ['source', 'The sound you started from.', 'Drag it from here too.'],
          [
            'compare',
            'Compare by',
            'everything, or only **Timbre** (dark or bright, clean or noisy), **Pitch** (which notes, how high) or **Envelope** (attack, length and decay).'
          ],
          ['score', 'Score.', '1 is the same sound. The list starts with the closest.'],
          ['find', 'Find by recording.', 'Hum it, beatbox it or play it into your microphone.'],
          ['scope', 'Where to look:', 'all your folders, or one of them.']
        ])
        return cols(
          [72, 84, null],
          x.fig,
          x.legend +
            h('Go through them') +
            bullets(
              '[[↑]] [[↓]] walk down the list, and each one plays.',
              'Press [[G]] on one of them to carry on from there.',
              'Drag any of them into your DAW, or right-click it.'
            ),
          h('Start from something else') +
            bullets(
              '**A file:** drop any audio file on this panel. It doesn’t have to be in your library.',
              '**Your voice:** click **Find by recording**, make the sound, and click again.'
            ) +
            fig('find-by-recording', { w: 72, cap: 'Saga listens until you click again.' }) +
            note(
              'Find similar works once Saga has listened to your samples, so right after you add folders it finds only some of them. It’s for samples, not for MIDI files.'
            )
        )
      }
    },
    {
      id: 'map',
      title: 'The sound map',
      lead: 'Press <kbd>M</kbd>. Every dot is a sample, and samples that sound alike sit close together.',
      index: ['Sound map', 'Lasso', 'Brightness'],
      body: () => {
        const x = tour('map', { w: 168, at: { color: 'b', arrange: 'b', panel: 'lt' } }, [
          ['color', 'Color by', 'category, brightness or loudness.'],
          ['arrange', 'Arrange by', 'timbre, pitch or envelope.'],
          ['legend', 'Groups.', 'Click one to see it alone.'],
          [
            'mode',
            'Dragging',
            'plays every sound you pass over ::audition::, or draws around a group ::lasso::. [[⇧]] switches for one drag.'
          ],
          ['zoom', 'Zoom', 'in, out, or fit the whole map.'],
          ['panel', 'Similar sounds.', 'Click a dot to hear it and see its closest matches, joined by lines. <<similar>>']
        ])
        return cols(
          [82, null],
          x.legend +
            h('Get around') +
            table(
              ['Do this', 'To'],
              [
                ['Scroll, or [[Alt drag]]', 'move the map'],
                ['[[Mod]] and scroll, or pinch', 'zoom'],
                ['Draw around some dots', 'pick a group and add it to a collection']
              ],
              [40]
            ) +
            tip('Your search and filters work here too. What matches stays lit, so try ~is:fav~ or a tempo range.'),
          x.fig
        )
      }
    }
  ]
}

const lab = {
  title: 'The Lab',
  pages: [
    {
      id: 'scales',
      title: 'Scales',
      lead: 'Press <kbd>H</kbd> for the Lab, four tools for the harmony of a track. Scales shows and plays 37 of them.',
      index: ['Lab', 'Scales', 'Chords', 'Modes'],
      body: () => {
        const x = tour(
          'scales',
          { w: 178, at: { list: 'lt', shape: 'lt', keys: 'lt', chords: 'lt', modes: 'lt', project: 'lt', library: 'lt', mix: 'lt' } },
          [
            ['root', 'Root note.', '[[←]] [[→]] change it.'],
            ['list', 'Scales,', 'with the notes each one has. [[↑]] [[↓]] go through them.'],
            ['shape', 'Shape.', 'The scale on a circle of 12 notes.'],
            ['keys', 'Keyboard.', 'Click to play. The numbers are the notes’ places in the scale.'],
            ['play', 'Play scale.', '[[Space]]'],
            ['chords', 'Chords', 'in the scale. Click to hear one. [[⇧ click]] adds it to your progression.'],
            ['modes', 'Mode brightness.', 'The seven modes from bright to dark, on the same root.'],
            ['project', 'Project key.', 'Use this scale for your track, or list the samples that fit it.'],
            ['library', 'In your library.', 'Samples that go with it.'],
            ['mix', 'Mix-friendly keys', 'to move or modulate to.']
          ]
        )
        return cols([72, null], x.legend + tip('Play a sample first, then click notes and chords over it.'), x.fig)
      }
    },
    {
      id: 'progressions',
      title: 'Chord progressions',
      lead: 'Sketch 2, 4 or 8 bars of chords, hear them in time, and drag them into your DAW as MIDI.',
      index: ['Progressions', 'Chord suggestions', 'Borrowed chords', 'Saved ideas'],
      body: () => {
        const x = tour('progressions', { w: 176, at: { play: 'b', drag: 'lt', sound: 'lt' } }, [
          ['key', 'Key and scale.', 'Change it, and the chords move along.'],
          ['feel', 'How it plays.', 'Hold, Pulse or Arp, and how many bars.'],
          ['play', 'Play.', '[[Space]]'],
          ['bars', 'Bars.', 'Click one, then a chord below. Right-click for more. [[⌫]] clears it.'],
          ['roll', 'The notes', 'your DAW will get.'],
          ['next', 'Next chord.', 'Ideas for the bar you’re on.'],
          ['scale', 'In the scale.', 'Triads or 7ths.'],
          ['borrowed', 'Borrowed.', 'From outside the scale, for color.'],
          ['drag', 'Drag MIDI to DAW.', 'Exactly what plays.'],
          ['save', 'Save idea…', 'keeps it on the left.'],
          ['presets', 'Presets', 'to start from.'],
          ['sound', 'Sound.', 'Keys, Pad or Pluck, for the whole Lab.']
        ])
        return cols(
          [74, null],
          x.legend,
          x.fig + tip('Play a loop first, then press Play here. The chords lock to its beat, so you can write them over it.')
        )
      }
    },
    {
      id: 'finder',
      title: 'Find a key',
      lead: 'Which key is this sample in, or the tune in your head?',
      index: ['Key finder', 'Pitch profile'],
      body: () => {
        const x = tour(
          'finder',
          { w: 152 },
          [
            ['source', 'Listen to', 'the selected sample, or to notes you pick.'],
            ['profile', 'Pitch profile.', 'How much of the sound is on each note.'],
            ['along', 'Play along.', 'Start the sample, then play these keys over it. If they clash, try the next key.'],
            ['likely', 'Likely keys,', 'best first. **Tagged** is the one in the file’s name.'],
            ['scales', 'Scales that fit,', 'for more color than plain major or minor.'],
            ['use', 'This sample.', '**Use as its key** keeps the key you settled on.'],
            ['project', 'Project key.', 'Use it for your track.']
          ],
          { n: 1 }
        )
        return cols(
          [82, null],
          x.legend +
            h('From notes you hear') +
            p(
              'Choose **Notes I hear** and click the notes of the melody or bassline on the keyboard. Any octave will do. If one of them feels like home, say so under **Home note**, and Saga can tell apart keys that share the same notes.'
            ),
          x.fig + fig('finder-notes', { w: 104, cap: 'With C, E and G picked, C major comes out on top.' })
        )
      }
    },
    {
      id: 'tuning',
      title: 'Tempo and tuning',
      lead: 'Delay times, note frequencies, and a tuner for kicks and 808s.',
      index: ['Delay times', 'Tuning a one-shot', '808s, tuning', 'Frequencies', 'A = 432'],
      body: () => {
        const x = tour('tempo-tuning', { w: 172 }, [
          ['tempo', 'Project tempo.', 'The same as in the title bar. Halve it, double it or tap it.'],
          [
            'lengths',
            'Note lengths',
            'in milliseconds, straight, dotted and triplet, for delays, LFOs and compressor release. Click one to copy it.'
          ],
          ['bars', 'Bars', 'in seconds.'],
          ['hz', 'Notes of your key in Hz,', 'from sub to mid, at A = 440 or 432. Handy for EQ and sub bass.'],
          ['tune', 'Tune a one-shot.', 'What note it rings at, and the nearest one in your key.']
        ])
        return cols(
          [78, null],
          x.legend +
            h('Tune a kick or an 808') +
            steps(
              'Set your project key.',
              'Select the one-shot in the list, then press [[H]] and choose **Tempo & tuning**.',
              'Click **Tune to** and the note Saga suggests.',
              'Drag it out, or save a variation to keep it.'
            ) +
            p('From the list, right-click it › **Tune it to the key** does the same in one go.') +
            note('Some drums have no steady note. Saga says so rather than guessing.'),
          x.fig
        )
      }
    }
  ]
}

const midi = {
  title: 'MIDI and your DAW',
  pages: [
    {
      id: 'midi',
      title: 'MIDI files',
      lead: 'Saga lists the MIDI files in your folders under <b>MIDI</b>, apart from your samples. They work the same way: listen, fit, drag.',
      index: ['MIDI files', 'Drum kit'],
      body: () => {
        const x = tour('midi', { w: 154, at: { tab: 't', categories: 't', sound: 't', daw: 't', drag: 't' } }, [
          ['tab', 'MIDI.', 'Your MIDI files. ~is:midi~ in the search does the same.'],
          ['categories', 'What they play:', 'chords, melodies, basslines, drums or arps.'],
          ['rolls', 'Notes,', 'instead of a waveform.'],
          ['roll', 'Piano roll.', 'Click to play from there.'],
          ['sound', 'Sound.', 'Hear the notes on Keys, Pad or Pluck.'],
          ['daw', 'DAW.', 'Hear them on your own synth instead. <<midi-out>>'],
          ['drag', 'Drag to DAW.', 'A MIDI file in your tempo and key.']
        ])
        return cols(
          [96, null],
          x.legend +
            p(
              '**Sync** plays a file at your tempo and **Match** moves its notes to your key. Drums are never moved. Your own file stays as it is: Saga writes a new one when something’s different.'
            ) +
            cols(
              [null, 46],
              h('Drums') +
                p(
                  'Drum parts play one-shots from your library. **Kit** shows which, and you can click one to pick another. Or right-click any one-shot › **Use for MIDI drums**.'
                ),
              fig('midi-kit', { w: 46, flat: true })
            ),
          x.fig + note('Find similar, the sound map, the editor and the Slicer work from sound, so they’re for samples only.')
        )
      }
    },
    {
      id: 'midi-out',
      title: 'Hear MIDI files on your own synths',
      lead: 'With MIDI out, the notes play on the instrument of your DAW’s selected track instead of on Saga’s sounds.',
      index: ['MIDI out', 'loopMIDI', 'Port'],
      body: () =>
        cols(
          [74, 74, null],
          h('On a Mac') +
            steps(
              'In Saga, open Settings › **MIDI out** and turn on **Send MIDI files to your DAW**. Your DAW now has a MIDI input called **Saga**.',
              '**Logic Pro and Cubase** play it on the selected track right away.',
              '**Ableton Live**: under Settings › Link, Tempo & MIDI, turn on **Track** for Saga. Then arm the track, or set its Monitor to **In**.'
            ) +
            h('Then') +
            p(
              'Click **DAW** under Sound in the preview. Play, seek, loop, Sync and Match work as before. If the track is recording, your DAW records the notes.'
            ),
          h('On Windows') +
            p('Windows can’t make a MIDI port for an app, so you need one more program.') +
            steps(
              'Install **loopMIDI**, which is free, and make a port with it.',
              'In Saga, open Settings › **MIDI out**, turn it on, and pick that port.',
              'In your DAW, turn the same port on as a MIDI input.',
              'Select or arm a track with an instrument.'
            ) +
            tip('**Play a chord** in Settings checks the whole way. If you hear C major on your track, it works.'),
          fig('settings-midi', { w: 94, cap: 'Settings › MIDI out.' }) +
            note(
              'Notes go out on channel 1, which suits most tracks. For a synth that plays a full General MIDI file, choose **The file’s own channels**.'
            )
        )
    },
    {
      id: 'clock',
      title: 'Follow your DAW’s tempo',
      lead: 'Saga can take the project tempo from your DAW, so you never type it in. Turn on Settings › MIDI out › <b>Follow your DAW’s tempo</b>.',
      index: ['Following your DAW’s tempo', 'MIDI clock', 'Ableton Live', 'Logic Pro', 'Cubase', 'FL Studio'],
      body: () =>
        cols(
          [132, null],
          h('Send clock from your DAW to Saga') +
            table(
              ['DAW', 'Where to turn it on'],
              [
                ['**Ableton Live**', 'Settings › Link, Tempo & MIDI. Turn on **Sync** for the Saga output.'],
                [
                  '**Logic Pro**',
                  'File › Project Settings › Synchronization › MIDI. Tick **Clock** in the Saga row, and leave MTC and MMC off.'
                ],
                ['**Cubase**', 'Transport › Project Synchronization Setup. Tick **Saga** under MIDI Clock Destinations.'],
                ['**FL Studio**', 'Options › MIDI settings. Pick **Saga** under Output and turn on **Send master sync**.']
              ],
              [32]
            ) +
            p('The same steps are in Saga, under **How to send clock from your DAW**.') +
            careful(
              '**On Windows**, make a second port with loopMIDI just for clock, and pick it under **Clock from**. Where the steps say Saga, choose that port. One port for both would send the clock back into your DAW.'
            ),
          h('What to expect') +
            bullets(
              'Most DAWs only send clock while they play. After changing the tempo in Logic, press play once.',
              'A new tempo comes through about two beats after it settles.',
              'While clock comes in, a **DAW** mark lights up next to the project tempo, and Settings says so too.',
              'It’s MIDI on your computer. Nothing goes over the internet.'
            ) +
            h('Not working?') +
            bullets(
              'Is your DAW playing?',
              'Is clock turned on for Saga’s port, and not only notes?',
              'On Windows, is loopMIDI running, and is the same port picked on both sides?'
            )
        )
    }
  ]
}

const record = {
  title: 'Record',
  pages: [
    {
      id: 'record',
      title: 'Record from anything',
      lead: 'Press <kbd>R</kbd> for the Record panel, and choose what to record. The browsing keys keep working beside it.',
      index: ['Recording', 'Threshold', 'Recording an app', 'Keep going', 'Arm'],
      body: () => {
        const x = tour('record-ready', { w: 74, at: { threshold: 'r', stop: 'r' } }, [
          ['source', 'Source.', 'Click to choose another.'],
          ['stage', 'Level.', 'The dashed lines are the threshold. Drag one to move it.'],
          ['arm', 'Arm.', '[[R]] Recording starts with the first sound, and keeps its attack.'],
          ['threshold', 'Threshold.', 'How loud a sound has to be. **Auto** follows the noise in the room or on the line.'],
          ['start', 'Start on sound.', 'Turn it off to start right away.'],
          ['stop', 'Stop after', 'this much silence. **Off** records until you stop it.'],
          ['keep', 'Keep going.', 'Every sound becomes a take of its own. Play eight hits on a drum machine and you have eight takes.']
        ])
        return cols(
          [80, 80, null],
          h('Three sources') +
            fig('record-source', { w: 76 }) +
            bullets(
              '**An input:** a mic, or an instrument on any channel of your interface.',
              '**One app:** a browser tab, a player or a synth’s own program. Point at one you’ll never record and click its eye to hide it.',
              '**Everything you hear,** except Saga itself.'
            ) +
            h('Record a take') +
            steps(
              'Press [[R]] to arm. Saga waits for sound.',
              'Play. It records, and stops after the silence.',
              'Press [[R]] to start or stop by hand. [[Esc]] stops too, and keeps the take.'
            ),
          x.fig + fig('record-on', { w: 74, crop: [0.27, 1], cap: 'Recording. [[R]] or the red button stops it.' }),
          x.legend + note('One app and Everything you hear need macOS 14.2 or Windows 10 version 2004, or later.')
        )
      }
    },
    {
      id: 'takes',
      title: 'Your takes',
      lead: 'A take is a sample straight away. Saga trims the silence around it and works out its tempo and key.',
      index: ['Takes', 'Recordings', 'Unsaved takes', 'Recording shortcut'],
      body: () =>
        cols(
          [90, 66, null],
          fig('takes', { w: 86, cap: 'New takes come in on top. ≈ marks what Saga worked out.' }) +
            table(
              ['With a take selected', 'Key'],
              [
                ['Play or pause', '[[Space]]'],
                ['Previous or next take', '[[↑]] [[↓]]'],
                ['Save it to your library', '[[Mod S]]'],
                ['Rename it', '[[F2]]'],
                ['Move it to the Trash', '[[⌫]]']
              ],
              [56]
            ),
          h('Keep it') +
            bullets(
              '**Drag it** into your DAW. That saves it too, because your project will use the file.',
              '**Save** it, or click **Save all** for every take.'
            ) +
            p('Saved takes go to **Recordings** in your saved sounds folder, which is part of your library.') +
            h('Or let it go') +
            p(
              'Takes you don’t save wait in this list. Under ⋯, choose whether they stay until you delete them, or go to the Trash after 7 days or when Saga quits.'
            ) +
            fig('takes-menu', { w: 60, flat: true }),
          h('Record while you’re in your DAW') +
            p(
              'Set a shortcut under Settings › Recording › **Shortcut from anywhere**. It arms, records and stops while your DAW is in front. Saga’s icon shows a red dot while it records.'
            ) +
            fig('settings-recording', { w: 86, cap: 'Settings › Recording. 32-bit float keeps sound that goes past full scale.' })
        )
    }
  ]
}

const mini = {
  title: 'The mini player',
  pages: [
    {
      id: 'mini',
      title: 'Keep Saga beside your DAW',
      lead: 'A narrow window with what you need while you work: search, the list, the preview and recording.',
      index: ['Mini player', 'On top'],
      body: () => {
        const x = tour('mini', { w: 92, at: { ontop: 't', full: 't', drag: 't' } }, [
          ['ontop', 'On top', 'keeps it above other windows. Click to turn that off.'],
          ['full', 'Full window', 'goes back.'],
          ['search', 'Search,', 'with the same words and fields.'],
          ['project', 'Tempo, key and Sync,', 'as in the title bar.'],
          ['types', 'One-shots, loops or MIDI.', 'Click the chosen one again to see everything.'],
          ['list', 'The list.', 'Click to hear, drag to use.'],
          ['wave', 'Waveform.', 'Click to play from there.'],
          ['drag', 'Drag', 'what you hear into your DAW.']
        ])
        return cols(
          [100, 80, null],
          x.fig,
          p('Click ::mini:: in the title bar to shrink Saga. It keeps your search, your folder and the sample you’re hearing.') + x.legend,
          fig('mini-record', { w: 62, cap: 'Press [[R]] to record without leaving it.' })
        )
      }
    }
  ]
}

export const tools = [editor, slicer, similar, lab, midi, record, mini]
