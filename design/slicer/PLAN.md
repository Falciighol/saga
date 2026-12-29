# The Slicer: design plan

Status: 2026-12-23. Built and switched on for the next release. What's still to be checked in the real app is in
[the order](#building-it), steps 3 and 4. Open [mockups.html](mockups.html) in a browser to try the
design. It's interactive and makes sound, using three loops generated for the mockup.

![The Slicer](slicer.webp)

It also has a [light theme](slicer-light.webp).

## What it's for

A producer has a loop that's nearly right, or right but too familiar. The Slicer turns it into something new without
leaving Saga: cut it into cells, let a sequencer play them in time, choose which cell each step plays and how much of it,
shape the grains, and drag the result into the DAW.

What only Saga can do here is **keep the pattern and change the sample**. `↑ ↓` steps through the current list while the
pattern plays on, so one chop idea can be tried on fifty breaks.

It worked if someone gets from a selected loop to a new, tempo-matched sample in their DAW in under a minute.

## Decided with you

| Question | Answer |
| --- | --- |
| Where it lives | Its own view, a fourth button beside List, Map and Lab. The pattern belongs to the view, not the sample |
| Layout | Threads: the sample on top, the pattern below, a thread from each step to the cell it plays |
| Controls | Knobs, like a DAW plugin. Double-click resets one |
| Position and Size | Which part of the cell a step plays: where it starts, and how much of it |
| Which cell a step plays | Separate from the knobs, and set with the thread |
| Seeing the sound | A spectrum of the step that reacts to Size, Grains, Space and Ambient |
| How a sample comes out | Render (exact, one click) and live takes (record yourself turning knobs). Both land in the takes tray |
| First version | Step only. Keys mode and automation lanes come later |
| First sound | Granular from the start: a grain every 1/16, 20% Space, no Ambient, the whole cell |
| Grains | Fixed note values, from 2 bars to 1/32T. Every grain plays the part that Position and Size choose |
| Tempo | The Slicer's own choice: the project's, the sample's, or a custom one |

## How it works

**Sixteen cells make a sixteen-step pattern.** Step 5 plays cell 5 until you give it another. The pads show eight steps at a
time, with an arrow on each side and a strip below showing all of them.

**Cutting**
- *Equal:* 4, 8, 16, 32 or 64. Changing the count splits or merges cells, and each new cell takes the settings of the one it
  came from.
- *Manual:* 1 to 64. Moving, adding or removing a line switches to it.
- Drag a line to move it, `⇧` for fine moves, `⌘`/`Ctrl` to land on a hit. Double-click the waveform to add a cell, and
  double-click a line to remove it. `⌘`/`Ctrl` and the wheel, or a pinch, zooms.

**Giving a step another cell**

![Choosing another cell](another-cell.webp)

All four are in the mockup:

1. **Drag the end of the thread** onto another cell. The cell lights up and says "Step 4 plays cell 13". The quickest, and the
   one to teach.
2. **Click "Plays cell 4"** in the step display, then click a cell. For steps whose thread is hard to grab, as with 64 cells.
   `Esc` cancels.
3. **`⌥←` and `⌥→`** move through the cells while you listen.
4. **Double-click the thread,** or press "Back to cell 4", to go back to its own.

The step keeps its knobs when its cell changes. The word "linked" is kept for the knobs, so the two never get mixed up.

**Timing**
- *Tempo* is chosen beside Play, for the pattern alone, and it decides how long each cell lasts. The title bar's Sync doesn't
  change it.
  - *Project* follows the title bar, and counts a loop at half or double time where the preview would. It starts here.
  - *Sample* plays the file at its own tempo. It's off for a sample that has none, which plays at the project's.
  - *Custom* begins at the tempo that's playing, and typing in the field switches to it. The number is taken as it is, never
    as half or double time, so a lower tempo always makes longer cells.
- *Step* is how long each step lasts, and it's separate from the cells: moving a line changes which part plays, never for how
  long. A part that's too long is cut off at the end of its step, and one that's too short leaves a gap, or repeats or stretches
  if Size says so.
  - *Auto* is an equal share of the sample, by the count it was last cut into: 1/8 for two bars in 16. It starts here, and an
    untouched pattern keeps the loop's own length. A cell added by hand is one more step of the same length. A sample with no
    tempo gets 1/16.
  - *As long as its cell* follows the lines, for a loop cut by hand that should keep its own groove.
  - *A note value,* the same ones as Grains, from two bars (2/1) to 1/32T. With 1/1 every step fills a bar.

**Knobs**, in the order the sound passes through them

| Knob | What it does | Range | Starts at | Right-click |
| --- | --- | --- | --- | --- |
| Position | where in its cell each grain starts | 0–98% of the cell | 0% | |
| Size | how much of the cell each grain plays | 2–100% of the cell | 100% | when it runs out: stop, repeat or stretch |
| Grains | how often the part plays again | 2, 1, 1/2D, 1/2, 1/4D, 1/2T, 1/4, 1/8D, 1/4T, 1/8, 1/16D, 1/8T, 1/16, 1/32D, 1/16T, 1/32, 1/32T | 1/16 | the same values, as a list |
| Tune | pitch | ±24 st | 0 | semitones or cents |
| Space | spreads the grains left and right, at the same level | 0–100% | 20% | |
| Ambient | sends the grains into a reverb and flanger | 0–100% | 0% | |
| Output | level | −∞ to 0 dB | 0 dB | +6 dB output; the value shows the total |

- **Turning one:** drag up or down, `⇧` for fine moves. Double-click or `⌥`-click resets it. Click the value to type one.
  Scrolling goes from one of the marks around the knob to the next: 5%, a note value, a semitone or 2 dB.
  With a knob focused, the arrow keys turn it.
- **Position and Size never leave the cell.** A late Position leaves less to play, and Size's ring shows the part it can't
  reach in grey. Turning Size down starts from what really plays, so every bit of the turn does something.
- **When the part ends before the next grain,** there's a gap. Right-click Size to repeat the part until the next grain
  instead, or to stretch it that far.
- **A grain is the chosen part, played once.** One starts with the step, and another at every note value while the step
  lasts, each cutting off the one before. 1 is a whole bar, D is dotted and T a triplet. A value as long as the step or
  longer plays the part once. None starts with less than a fifth of its time left, so a step never ends on a stray tick.
- **Linked** is on for everything except Position at first. A linked turn moves every step *by the same amount*, so
  differences survive. A linked reset resets every step.
- "Time stretch on" is Saga's existing **Stretch / Repitch**. With Stretch, Tune changes only the pitch.

**Envelopes** (2026-12-28). *Sound / Envelope* in the step's title row switches its display from the cell to the step in time, with a
curve over it. One toggle says what the curve moves:

| Toggle | At 100% | At 0% |
| --- | --- | --- |
| Volume | full level | silence |
| Low-pass | open | only the lows are left (60 Hz) |
| High-pass | open | only the highs are left (8 kHz) |
| Ambient | what the Ambient knob says | none |

- **Up always lets more through,** and 100% is the step without an envelope. So one shape works for all four, and a preset never
  changes the toggle. It also means a high-pass cutoff goes down as the curve goes up.
- **It covers the whole step,** across all its grains. Volume and the filters come before Ambient, so the reverb rings on after a
  gate closes. The filters take 12 dB an octave.
- **Presets:** Pluck, Fade out, Swell, Pump, Breathe, Staccato, Gate and Echo, and any you save. A changed shape is called Custom.
- **Drawing:** drag a point, or a line to bend it. A level line goes up and down, and a vertical one left and right. Double-click adds
  a point or removes one. `⇧` is fine, `⌘`/`Ctrl` lands on grain starts, eighths and quarter levels, and `⌥`-click removes a point or
  straightens a line. `Tab` reaches the points, for the arrow keys.
- **Linked** gives every step the *same* envelope, unlike a knob's, which keeps the differences.

**Pads:** click selects and plays the step once. While the pattern plays it only selects, so nothing interrupts. Right-click: copy, paste, mute, reverse, take out of the sequence, play
another cell, or use its settings for every step. Paste copies the knobs and the envelope, and leaves the step on its cell. *Muted* keeps its
time and is silent. *Taken out* is skipped, so the pattern gets shorter.

**The step display** is the selected step's cell, wide, above the knobs. The part that plays is lit, and its edges can be
dragged: the left one is Position, the right one is Size. What's lit is drawn from the cell's real spectrum, with low sounds
violet and high ones lighter. The strip under it is the step in time: a block for each grain, as long as it sounds.

![What each knob does to the display](spectrum.webp)

- *Size and Position* move the lit part, here and in the same colors on the waveform, the pad and the thread.
- *Grains* sets the blocks on the strip. Only what there's time to hear before the next grain is lit, and the bars jump as
  each one starts.
- *Space* breaks it up and fans it out from the middle, lows at the bottom and highs at the top.
- *Ambient* adds echoes that drift up and away.
- Turning a knob shakes the bars, and they settle within a second. While it plays, the spot being read is lit.

**Getting a sample out**
- *Render* writes 1, 2 or 4 passes. The tail of the last pass is folded into the start so it loops cleanly.
- *Record* starts on the next bar and captures what you hear until you stop it. If the pattern isn't playing, it starts it and
  records from step 1. A take is at most 15 minutes, and so is a render.
- Both land in the takes tray, unsaved. Drag one to the DAW or save it. Saving puts it in **Variations**, where Saga
  already keeps samples made from other samples. Unsaved ones follow Settings › Recording, the same as recordings.
- The tray opens by itself when one lands, and the pattern's keys go on working. Clicking a take plays it and leaves the sliced
  sample alone; right-click › *Slice this take* cuts the take itself.
- They're named after the sample: `Break_174 (chopped, 120 BPM, Dm)`. The key is left out when steps are tuned apart.

**Keys** (`C` is free today)

| Key | Does |
| --- | --- |
| `C` | open or close the Slicer |
| `Space` | play or stop the pattern |
| `← →`, `⇧ ← →` | previous or next step, or eight steps |
| `⌥←`, `⌥→` | give the step the previous or next cell |
| `↑ ↓` | previous or next sample, same pattern. With a knob focused by `Tab`, turns it |
| `1`–`8` | play a pad on this page once. While the pattern plays, only selects it |
| `⌫` | take the step out of the sequence, or put it back |
| `⌘Z`, `⇧⌘Z` | undo and redo, for everything in the pattern |
| `⌘C`, `⌘V` | copy and paste a step's knobs and envelope |
| `R` | record a live take here, instead of opening the Record panel |

## States to build

- **Nothing selected:** says how to get here, with a button back to the list.
- **MIDI file selected:** says it can't be sliced and keeps the last sample.
- **Drive offline or file moved:** the pattern stays, the waveform says why, and Play is off.
- **Decoding:** the cell lines and pads show at once, and waveforms fill in.
- **64 cells:** numbers thin out when lines get closer than 18 px.
- **New sample under a manual cut:** lines keep their proportions, with one offer to cut it equally: a message with a button, on the first
  other sample after you moved a line.
- **Every step taken out:** Play and Render are off, with the reason.
- **Recording:** the red button and a timer. Anything that stops the pattern, leaving the view and quitting included, ends the take
  and keeps it, so there's nothing to warn about.
- **Small window (1,000 × 620):** the step display shrinks first, then the waveform and pads. All seven knobs stay reachable.
  An envelope keeps more height than the cell does, which the waveform gives up.
- **Mini player:** no Slicer there, the same as the Lab.
- **Reduced motion:** the playhead still moves. The display jumps to its new shape instead of moving there.
- **No WebGL:** the step display falls back to a plain waveform with the part that plays lit.

## Building it

**One renderer for hearing and writing.** `src-tauri/src/cells.rs` takes a sample's audio and a pattern, and returns sound
in blocks of any size (`Player::render`) or as a finished loop (`render_loop`). Live playback and Render both use it, so what
you hear is what you drag. Four things follow from the project's rules:

1. *It sits after the existing path instead of replacing it.* The audio comes from `dsp::shape`, and tempo and key shift
   from `computeProcessing`, so Editor cuts, regions, Sync and Match key carry over.
2. *Grain scatter is seeded per cell,* so every pass has the same grains and a render matches the preview.
3. *Grains are not made in the audio callback.* A thread of their own (`live_cells.rs`) renders about 50 ms ahead into a ring
   buffer, and the callback only copies.
4. *Space turns each panned grain down to match.* Panning a stereo grain folds one side onto the other, which is louder. The
   mockup measured 2.3 dB too much at 100% without this, and no difference with it.

**How the engine behaves** (built, and different from the mockup where it says so)
- With one grain per step, no Space and no Ambient, an untouched pattern gives back the loop itself, seams and loop point
  included.
- When pitch and speed differ (Stretch at another tempo, or Tune), a grain is read in overlapping pieces, 32 a second. They
  hand over at an even level. Otherwise a grain is read in one go, untouched.
- *More grains are louder on drums,* because the hit at the start of the part plays again each time. On the test loops the
  starting knobs add 1 to 2 dB, and 1/32T adds 4.5 dB to the break.
- A change is heard at once, as if the pattern had always been so, over a 5 ms crossfade.
- *A ceiling at full scale,* which the mockup did with a limiter. Panned grains can go over on a loop that's already loud.
  Anything that fits is untouched.
- The busiest patterns, stretched and with everything on, render over 450 times faster than real time on an Apple silicon Mac
  in a release build.
- *A step with an envelope is added up on a bus of its own* before its envelope, so a filter runs through its grains instead of starting
  again at each. Steps without one take the path they always did, to the bit. Vertical edges take 2 to 5 ms, so a gate doesn't click.
- *Tuning far up is not filtered.* Highs that would end up above what the file can hold fold back down as harshness, the way
  Repitch does in the preview.

**What exists and can be reused**

| Need | Already there |
| --- | --- |
| Beat grid, following a playing tempo | `sequence.rs` `Grid`, and the `PlaySequence` / `lab-transport` pattern |
| Zoomed waveforms | `waveform_detail` |
| Takes tray, retention, drag-out | `takes.rs`, `TakeList`, the `take-landed` event |
| Detailed peaks of one cell | `waveform_detail` again, for the cell's range |
| Muted and removed looks | `WaveRanges`, `.wave-removed` |

**What's new**

- *Hits.* `features.rs` finds onsets but only returns how many. It needs to return times, refined against the waveform,
  because its frames are too coarse to cut on.
- *Reverb and flanger,* written in Rust with no new dependency.
- *A save folder per take.* `takes::save` moved everything to Recordings. The Slicer's takes wait in `Takes/Slicer` and go to
  Variations.
- *A shared `Knob` and link toggle* in `components/ui`. DESIGN.md says Saga has "no fake knobs", so it needs a line that
  allows them here. The ones in the mockup are flat, with no metal, shine or shadow, which keeps the reason for the rule.
- *The step display,* in plain WebGL2 with no library. It's flat bars moved by one small shader, so three.js would add a
  dependency and nothing visible. It stops drawing when nothing moves, to stay out of the DAW's way.
- *A cell's spectrum,* worked out in Rust when a cell is first shown and kept in memory.
- *`store/slicer.ts`,* saved as `saga-slicer` with a `version` from day one, so a pattern survives a restart. Version 2 turned
  grains per second into note values: patterns from before start at 1/16. Version 3 put every pattern on Auto steps, and
  version 4 gave steps an envelope that does nothing yet.

**Order**

1. **Done.** `cells.rs` and `ambient.rs` with offline render and Rust tests: an untouched pattern keeps the loop's length,
   Size shortens what plays, Position never leaves its cell, renders repeat exactly, Space keeps the level, and a skipped step
   shortens the pattern.
2. **Done.** The view with the mock backend: header, waveform, lines, threads, pads, knobs, undo. The step display is the plain
   waveform (the "No WebGL" state) until step 3. Hits for `⌘`-dragging come from the waveform's loudness for now. 1,000 × 620,
   both themes, MIDI, offline and empty states are in. The button and `C` were behind a switch until step 5.
3. **Done.** Live playback, the `slicer-transport` event and the step display's spectrum. One Play / Stop button and `Space`, the
   metronome, a pad playing its step on click, *Follow* (the pads turn to the step that's playing), and 1/16 steps for a sample
   with no tempo. Knobs, cells, samples and tempo change while it plays, from the same place. **Still to check in the real app:**
   the sound through a sound card, and CPU and GPU use beside a DAW at 1/32T.
   Then Grains became note values that play the part again, and the pattern got its own tempo (2026-12-22).
   Then steps stopped following their cells: Auto, note values up to two bars, and 4 cells (2026-12-23).
4. **Done.** Render (1, 2 or 4 passes), live takes and the tray (`slicer_takes.rs`, `SlicerTakes.tsx`). A live take is read back from
   what was heard, so it's the same to the bit. The waveform's zoom moved to the end of its ruler to make room in the footer.
   **Still to check in the real app:** the sound of a take, dragging one into a DAW, and quitting while one records.
5. **Done.** The offer to cut a new sample equally, the switch (`SLICER_READY` is gone), README, CHANGELOG and the shortcut lists.
6. **Done.** Step envelopes: `envelope.rs`, `lib/envelope.ts` and `StepEnvelope.tsx`. **Still to check in the real app:** how the presets and
   filters sound.

## Not in this version

A pitch envelope (it would change how fast a step reads its cell, and so the playheads and Repitch), more than one envelope on a step, keys
mode and MIDI note input, automation lanes, swing, chance per step, several patterns at once, and slicing to a DAW
drum rack. The Step header leaves room for a Step / Keys switch.

## To judge by ear

The mockup still has the first idea of Grains (a number per second) and no tempo choice, so judge those in the app. It makes
sound, though only on made-up loops. The browser's reverb and flanger stand
in for the real ones.

`listening/` has eight WAVs rendered by the engine from the same three loops, one for each question below and a full pattern.
They stay out of the repository, and were made before Grains became note values.

- Whether 1/16 is the right first value. Steps of 1/8 then play their first half twice, so an untouched loop already stutters.
- Whether fast grains on drums should be turned down to match, since every hit plays again.
- Whether a short Size should leave a gap, as it does now, or repeat.
- How far Ambient can go before it hides the rhythm.
- Whether the filters close far enough, and steeply enough, at 60 Hz and 8 kHz.
- Whether Tune above +12 on bright drums sounds pleasantly rough or just harsh.
