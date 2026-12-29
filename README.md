# Saga

**A fast, smart sample browser for music producers.** Point Saga at your sample folders and it
indexes them where they are, works out tempo, key and what each sound is, and lets you search,
audition and drag samples straight into your DAW, already stretched and pitched to fit your
track.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/hero-light.webp">
  <img alt="Saga's library view: a search for synthwave, with a Cm bass loop playing, synced from 118 to 120 BPM and shifted 3 semitones to the project key of A minor" src="docs/screenshots/hero-dark.webp">
</picture>

**[Download Saga](https://github.com/Falciighol/saga/releases/latest)** for macOS (Apple Silicon
and Intel) or Windows.

## Why Saga

- **Nothing moves unless you move it.** Your folders stay exactly as they are. Saga renames, moves
  or trashes a file only when you ask it to, and you can take it back.
- **Everything is searchable in an instant**, even across tens of thousands of samples and drives
  that come and go.
- **It hears your samples.** Tempo and key come from file names, embedded loop data or the audio
  itself, and every sound gets a fingerprint for Find similar and the sound map.
- **It plays in your key.** Set a project tempo and key once, and loops follow while you
  audition. Drag one into your DAW and you get exactly what you heard.
- **It stays out of your DAW's way.** Analysis runs at low priority on half your CPU cores, and
  audio devices and MIDI ports are only held while you preview or record, or follow your DAW's tempo.
- **It's private.** Everything happens on your computer. The only thing Saga fetches from the
  internet is the update check, and you can turn that off.

## Features

### Your whole library, one search away

Add folders or whole drives with the button, or drop them on the window. Folders are watched, so
new packs appear on their own. Unplug a drive and its favorites and tags wait until it's back.
When a slow drive holds up a scan, Saga says which one and explains how to move your samples to a faster one.
Saga never moves the folder itself: you copy it, then right-click it in Saga › **Change location…** and
choose the new place. Favorites, tags, collections and everything Saga learned about your samples come along.
**Remove from library…** takes a folder out of Saga and leaves its files alone. It asks first, since the favorites,
tags, collections, tempos and keys you gave its samples don't come back.
Untick the folders inside you'd rather leave out when you add one, or right-click a folder later
and choose **Exclude from library**, or pick folders to leave out from Settings; excluded folders
come back from the library folder's right-click menu or Settings. To leave out a kind of folder
everywhere, like the `Vocals` folder inside every pack, add its name under **Leave out folders
named** in Settings (`*` matches anything, so `Stem*` covers `Stems` and `Stem Mixes`).
Single samples can be left out too: see [Tidy up as you go](#tidy-up-as-you-go).
To tidy the folder list, `⌥`/`Alt`-click a folder's arrow to fold it with everything inside, right-click a
folder › **Collapse subfolders**, or use the button next to **Folders** to close them all.

- **Instant search** over names, folders, categories and tags, plus [field syntax](#search-syntax)
  like `bpm:120-128 key:Am+ is:loop`.
- **Filters** for one-shot or loop, category, tempo (with half and double time), key with Camelot
  compatibility, length, channels, format, sample rate, tags and the date a file was created
  (today, the last 7 or 30 days, this year, or any range of days). Histograms show how your
  library is spread before you pick a range.
- **Columns your way.** Right-click the list's header (or use the button at its end) to show or
  hide columns: date created, date added, format, sample rate, bit depth, channels, loudness and
  times played join the usual ones. Drag a column's title to move it (or focus it and press
  ⌥/Alt ← →), and click it to sort; dates sort newest first. Names always keep their room: when
  the columns don't fit, the list scrolls sideways.
- **Organize** with favorites, collections (right-click a sample, or drop samples on a
  collection; `⌫` takes them out again, and **Move to collection** puts them in another) and your
  own tags.
- **Pick as you listen.** `↑ ↓` to audition, `X` to pick the sample you're hearing (`⌘`/`Ctrl` `Enter`
  while the cursor is in the search box), and your picks stay while you carry on. Then drag them
  all into your DAW at once, or set their key or tempo, rename them, favorite or collect them.
  `⌘`/`Ctrl`-click, `Shift`-click and `⌘`/`Ctrl` `A` pick too; `Esc` or a new search clears them.
- **Audition** by selecting: loops repeat, click the waveform to seek (or drag it into your DAW),
  and choose the output device in Settings. Playback has click-free fades. Turn on **Play next** to hear the list
  through: when a sample ends, the next one plays, and loops play once.

![The filter panel: tempo and length histograms with range sliders, a Camelot key wheel, audio format options and tags](docs/screenshots/filters.webp)

### Tempo and key, detected

Saga reads tempo and key in order of trust: what the file name says (`Loop_124_Am`, `128bpm`,
`F# minor`), embedded loop data (ACID chunks in WAV, Apple Loops in AIFF, CAF), then the audio
itself. Values detected from the audio are marked with ≈ (`≈123.8`, `≈Am`) so you know to check
them. Loops cut to whole bars get their exact tempo from their length. Pitched one-shots (808s,
bass, synth and vocal hits) get their root note, and drums and effects never get a key.

On real packs whose names state tempo and key, detection gets the tempo right for 70–80% of
loops. Keys are only shown when the fit is strong, and those are the right key or its relative
about 70% of the time.

When Saga gets one wrong, set it yourself: click the key or tempo in the preview, right-click a
sample, or pick several and use the bar that appears. In the Lab's key finder, **Use as its
key** writes the key you settled on onto the sample. Values you set win over everything else,
survive rescans, and drive filters, sorting and key matching; **Use what Saga found** puts the
detected ones back. Tempos show to two decimals when they have them (`123.45`), or always if you
turn on **Tempos with two decimals** in Settings.

### Rename files with their key and tempo

Select samples and choose **Rename…** to write what Saga knows into the file names. Build the new
name from tokens (the current name, folder, collection, number, key, BPM, date created, category)
and any text, or pick a preset like `{name}_{bpm}_{key}`. Click a token again to take it out, or **Clear** to start over.
Choose how keys are written (`F#m`, `F#min`, `F# Min`, `F# minor` or Camelot `11A`), optionally as
their relative major (`F#m` becomes `A`), whether tempos are rounded, and whether they're followed
by `BPM`. **Save as preset…** keeps a pattern with all its choices under your own name, so
`File Name_C Maj_120 BPM_2026-01-01` is one click away next time. Values a name already has are
left out, so `Loop_124_Am` doesn't become `Loop_124_Am_124_Am`. A preview shows every new name and
any clash before anything changes.

To tidy a folder of mismatched names, open it, select everything and use **Folder name and number**
(`{folder} {n}`): `Hip Hop Drums 1`, `Hip Hop Drums 2` and so on, in the order the list shows. From a
collection, `{collection} {n}` does the same with the collection's name. Numbers can start anywhere,
be padded (`01`, `001`) and count across the whole selection or start again in each folder. Files
can trade names, so numbering a folder again just works.

Files are renamed where they are, along with Ableton's `.asd` analysis file next to them, and keep
their favorites, tags and collections. **Undo** puts the old names back. DAW projects that already
use a file will look for it under its old name.

### Tidy up as you go

Come across a sample that's in the wrong place, or one you never want to hear again? Right-click
it, or pick several and press ⋯ on the bar that appears:

- **Exclude from library** hides it from Saga and leaves the file where it is. To bring it back,
  right-click its library folder › **Include excluded samples…**, or use Settings. Its favorite,
  tags and collections come back with it.
- **Move to folder…** (`⌘⇧M` / `Ctrl` `⇧` `M`) moves the file on your drive to another folder of
  your library, or to a new one you name there, with Ableton's `.asd` file next to it. Type to find
  the folder, `↑ ↓` to choose it and `Enter` to move; the last few you used are on top. You can also
  drop samples on a folder in the sidebar, which asks first. Favorites, tags, collections, and tempo
  and key you set stay with the sample, and **Undo** puts it back. Nothing is written over: when a
  name is taken, the file stays unless you have Saga add a number to it. DAW projects that use the
  file look for it where it was. Files move within one drive, not between drives.
- **Move to Trash…** (`⌘⌫` / `Ctrl` `⌫`) moves the file itself, with Ableton's `.asd` file next to
  it. Saga asks first and says what's at stake, then waits ten seconds before the file goes, so
  **Undo** brings back everything about it. After that, you can still put it back from the Trash,
  but Saga sees it as a new sample. DAW projects that use the file show it as missing.

Samples on a drive that isn't connected stay where they are.

### Each sound once

Packs repeat themselves, and so do "best of" folders. When several samples have exactly the same
audio, whatever they're called and even when one is a WAV and the other an AIFF, the list and
Similar sounds show one row for them, marked **2 copies**.

- **Click the mark** (or right-click › **Show 2 copies**) to see where each one is, and choose one
  to show it in its folder.
- **The row stands for the copy that matters**: the one in the folder or collection you're in,
  or else one you've marked (a favorite, a tag, a collection, a tempo or key you set), or else the
  oldest.
- **What you do to the row happens to that copy only.** Before you move or trash it, Saga says
  when a copy stays, and where. That copy then takes its place in the list.
- **Two things take the copies along.** `⌘`/`Ctrl` `A` picks every file in the folder or search, so
  renaming a whole pack misses none (the bar says "+ 2 copies"; dragging still takes each sound
  once). Move to Trash says how many of the files are copies before you agree. And taking a sample
  out of a collection takes out its copies in that collection.

Saga looks for copies by itself, in the background, once it has listened to your samples. Only
identical audio counts: for sounds that are merely close, use [Find similar](#find-similar-and-the-sound-map).
MIDI files aren't compared, the counts beside your folders still count every file, and the sound map
still shows every sample. To list every copy, turn off **Show copies as one** in Settings.

**Duplicates**, under Library in the sidebar, is where you clean them up. It's there once Saga has
found some.

- **Folder by folder.** Copies are grouped by the folders they're in, such as "41 sounds in both
  folders", with how much of each folder they are and how many are favorites or in collections. Open
  a group to see its sounds and choose one by one.
- **Hear for yourself.** Every copy has its own play button. Here they play exactly as the files are,
  without Sync, Match key or your edits, so any difference you hear is in the files. The Reverse and
  pitch keys leave them alone.
- **You choose what stays.** Click the folder, or the copy, you want to keep. Until you do, Saga
  keeps everything, and it never suggests which one should go.
- **Exclude or trash the others.** Exclude only hides them in Saga. Move to Trash asks first. The copy
  you keep takes over their favorites, tags and collections, any tempo or key you set, and the drum
  sounds you picked them for in MIDI files. **Undo** puts it all back.
- **One always stays.** Before a copy goes to the Trash, Saga checks that the file you're keeping is
  really there and hasn't changed.

### Fits your track while you listen

Type a project tempo in the title bar (nudge it with `↑ ↓` or tap it) and pick a key from the key
wheel.

- **Sync** plays loops at the project tempo. Stretch keeps the pitch; Repitch speeds up like
  tape. Saga picks half or double time when that's closer, or you choose.
- **Key matching** shifts tonal samples to the project key by the smallest interval, with manual
  semitones and cents on top and formant preservation for vocals.
- **How each key fits** shows next to it in the list and the mini player: `Am in key`,
  `C relative`, `Dm fits`, or `Gm +2 st`, how far key matching would move it.
- **Scale lock** makes `[ ]` step a sample through the project key's scale instead of by
  semitones.
- **The key as MIDI**: drag the tile in the key popup into your DAW for a clip that runs up the
  project key's scale, with a bar for each related key if you want them.
- **Follow your DAW's tempo**: turn it on in Settings › **MIDI out** and the project tempo follows
  the MIDI clock your DAW sends while it plays, so Sync and MIDI files keep to its tempo without you
  typing it in. A new tempo comes through about two beats after it settles. Settings says whether
  clock is coming in, and a **DAW** mark by the project tempo lights up while it does. It's MIDI on
  your computer: nothing goes over the network. Send clock from your DAW to **Saga** (Settings
  lists these steps too):
  - **Logic Pro**: File › Project Settings › Synchronization › MIDI, tick **Clock** in the
    **Saga** row (leave MTC and MMC off). Logic sends clock only while it plays, so press play once
    after changing its tempo.
  - **Ableton Live**: Settings › Link, Tempo & MIDI, turn on Sync for the **Saga** output.
  - **Cubase**: Transport › Project Synchronization Setup, tick **Saga** under MIDI Clock
    Destinations.
  - **FL Studio**: Options › MIDI settings, pick **Saga** under Output and turn on Send master sync.
  - **Windows**: Windows can't make a port for an app, so make a second port with
    [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html) just for clock (one port for
    both would loop the clock back into your DAW with Saga's notes). Pick it under **Clock from**,
    and send clock to it as above.

### Shape it, then drag it

Press `E` for the editor: a full-width, zoomable waveform with a bar ruler, a loop region snapped
to bars or beats (with a crossfade at the loop point), reverse, fades, gain and normalize, and a
metronome click locked to the project tempo.

To clean up a recording, drag across the part you don't want and press `⌫` to cut it out and join up the rest, or
`⇧⌫` to silence it and keep the length. **Trim silence** does the start and end for you. What you cut stays on the
waveform, dimmed: click it to drag its ends, switch between the two, or restore it. Like every edit, it leaves your
file alone and lasts until you quit, unless you save a variation.

![The editor: a zoomable stereo waveform with a bar ruler, and cards for tempo, pitch and key, loop region, shape and output](docs/screenshots/editor.webp)

Drag any row, the preview's waveform or the editor's output into your DAW or Finder. A processed sample is
rendered first, and the render matches what you heard because preview and render share the same
code. Renders you drag out are kept in `Music/Saga/Renders` (or a folder you choose in Settings),
so DAW projects that use them keep working; Settings shows how much space they take and can move
old ones to the Trash. You can also **Export…** to any folder, or **Save variation** to add it to your library with the new
tempo and key in its name (`Arp Loop (124 BPM, Bm, reversed).wav`).

### Slice it into something new

Press `C` for the Slicer. It cuts the selected sample into 4 to 64 cells and plays them back as a
pattern, in time with your project, each step with its own part of a cell and its own grains.

- **Cut** into equal cells, or drag the lines yourself (hold `⌘`/`Ctrl` to land on a hit). Double-click
  the waveform to add a cell, and a line to remove it.
- **Rearrange** by dragging a step's thread to another cell. Right-click a pad to copy, paste, mute or
  reverse a step, or take it out.
- **Shape each step** with seven knobs. Position and Size choose the part of the cell that plays, Grains
  plays it again at any note value from two bars to 1/32T, and Tune, Space (stereo spread), Ambient
  (reverb and flanger) and Output do the rest. Each knob turns every step together or only the
  selected one. Scroll over a knob to go from mark to mark, or drag it for anything in between.
- **Give steps an envelope** that moves their volume, a low-pass or high-pass filter, or Ambient while they
  play. Start from one of eight presets (Pluck, Fade out, Swell, Pump, Breathe, Staccato, Gate, Echo), then
  drag its points and bend its lines. Double-click to add or remove a point, and save the shapes you like as
  your own presets.
- **Keep the pattern, change the sample**: `↑ ↓` steps through your list while the pattern plays on, so
  one idea can be tried on fifty breaks.
- **Set the time**: play at the project's tempo, the sample's or one of its own, with steps from two bars
  to 1/32T.

When it's right, **Render** writes the pattern 1, 2 or 4 times to a new loop, or press `R` to record
yourself turning the knobs. Both wait in the Slicer's takes: drag one into your DAW, or save it to
`Music/Saga/Variations`, with its new tempo in its name. The sample you sliced is never changed.

![The Slicer: a drum loop cut into 16 cells, threads from eight step pads to the cells they play, and the selected step's spectrum over seven knobs](docs/screenshots/slicer.webp)

### MIDI files

Saga finds the `.mid` files in your folders too and lists them under **MIDI**, next to One-shots and
Loops, so a search for a kick never turns up a drum pattern. Each one gets its tempo and key (from
the name, then the file, then the notes themselves, marked ≈), its length in bars, and what it plays:
chords, melody, bass, drums or an arp. A small piano roll stands in for the waveform.

- **Hear it**: the notes play on the Lab's Keys, Pad or Pluck (pick under **Sound** in the
  preview, or in Settings), and drum parts play one-shots from your own library. **Kit** shows
  which kick, snare and hats they use; click one to pick another, or right-click any one-shot ›
  **Use for MIDI drums**.
- **Hear it in your DAW**: click **DAW** under **Sound** and the notes go to your DAW instead, so
  they play on the instrument of its selected track, the way Cubase's MediaBay does. Pause, seek,
  loop, Sync and Match key work as usual, and stopping lets go of every note. Set it up once in
  Settings › **MIDI out**:
  - **macOS**: Saga makes a MIDI input for your DAW named **Saga**. Logic and Cubase play it on
    the selected track as soon as it's there. In Ableton Live, turn on Track for **Saga** under
    Settings › Link, Tempo & MIDI, then arm the track or set its Monitor to In.
  - **Windows**: Windows can't make a port for an app, so make one with
    [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html) (free), pick it in Saga,
    and turn it on as a MIDI input in your DAW.
  - Everything goes out on channel 1, which suits most tracks; pick **The file's own channels**
    for a General MIDI synth. **Play a chord** checks that your DAW hears Saga. If the track is
    recording, your DAW records what Saga sends.
  - To play at your DAW's tempo without typing it in, turn on **Follow your DAW's tempo** too
    (see [Fits your track while you listen](#fits-your-track-while-you-listen)).
- **Fit it**: Sync plays it at the project tempo and Match key transposes it, like a loop. Drums
  are never transposed.
- **Drag it**: you get exactly what you heard, written as a new `.mid` in `Music/Saga/Renders` with
  the new tempo and key in its name (`Chords_Am (120 BPM, Bm).mid`). With nothing changed, you drag
  the original. The file in your library is never touched.

Find similar, the sound map and the editor work from the sound, so they're for samples only.

### Record from anything

Press `R` for the Record panel and pick what to record: an input (a mic, or an instrument on any
channel or pair of your interface), one app (a browser tab, a player, a plugin's standalone), or
everything you hear except Saga's own sounds. Apps you'll never record from can be hidden from that
list: point at one and click its eye, and it waits under Hidden. Press `R` again to arm. The take starts on the first
sound, keeps its attack, and ends after a moment of silence. The threshold for both follows the
source's noise floor, or type a level in dB, or drag its line on the waveform. With **Keep going**, every sound
becomes its own take, so eight hits on a drum machine give you eight takes.

A take is a sample straight away: Saga trims the silence around it and finds its tempo and key
(marked ≈), so Sync and Match key work on it like on anything in your library. Drag it into your
DAW, save it (or press Save all above the list to keep every take), or move it to the Trash. Dragging saves it too, into `Music/Saga/Recordings`, which
is part of your library, because your project will use the file. Takes are WAV at the source's
own sample rate, 24-bit or 32-bit float.

Set a shortcut in Settings › Recording to arm, record and stop while your DAW has focus, and the
Dock or taskbar icon shows a red dot while a take records. The mini player has the same controls,
with the newest take ready to drag. Recording one app, or everything you hear, needs macOS 14.2 or
Windows 10 version 2004 or later, and macOS asks once for permission to record other apps.

### Find similar and the sound map

Press `G` (or right-click › Find similar) for the closest-sounding samples in your library,
compared overall or by timbre, pitch or envelope. Drop any audio file on the Similar sounds panel
to search by it, or use **Find by recording** to hum, beatbox or play something into the
microphone.

Press `M` for the **sound map**: every sample laid out so similar sounds sit together, colored by
category, brightness or loudness. Your search and filters light up their matches. Click a sound
to hear it and link its closest matches, or drag across the map to hear each sound you pass.
Shift-drag (or the lasso tool) draws around a group to add it to a collection, and scrolling or
pinching moves around. Details of the sound under the pointer show in the Similar sounds panel,
out of the way of its neighbours.

![The sound map: samples as colored dots clustered by category, with a bass loop selected, lines to its closest matches, and the Similar sounds panel listing them by score](docs/screenshots/sound-map.webp)

### The Lab

Press `H` for a workspace for the harmony of a track.

- **Scales**: 37 of them, from the seven modes through harmonic and melodic minor, pentatonics and
  blues to Hirajoshi and Double harmonic. Each shows on a 12-note circle and a keyboard with its
  degrees, the notes that give it its color, and its chords. Click to hear any of it.
- **Back to your library**: make a scale the project key, or show the samples that fit it,
  including keyless samples whose notes fit, best fit first.
- **Progressions**: sketch 2, 4 or 8 bars from the scale's chords, borrowed chords or suggestions
  for what comes next, or start from a preset like Night drive or Andalusian cadence. It plays at
  the project tempo, or locks to the beat of a loop that's playing. Drag the MIDI tile into your
  DAW for a clip of exactly what plays.
- **Key finder**: the keys and scales that fit a sample, or notes you pick on a keyboard.
- **Tempo & tuning**: delay and LFO times at the project tempo, note frequencies at A = 440 or
  432, and *Tune a one-shot*, which measures a kick or 808 and tunes it to the key.

![The Lab's Scales view: A Dorian on a pitch circle and keyboard, its chords with their functions, a brightness ladder of the modes, and matching samples from the library](docs/screenshots/lab-scales.webp)

![The Lab's Progressions view: a four-bar i–♭VI–♭III–♭VII progression in A minor with a piano roll, chord suggestions and presets](docs/screenshots/lab-progressions.webp)

### And also

- **Mini player**: a narrow window with search, the list, the preview and recording that can
  stay on top next to your DAW.
- **Themes and fonts**: a true-black dark theme and a warm paper light one, six accent colors, a choice of bundled interface
  and numbers fonts (they work offline) or any font installed on your computer, and an interface
  size from 75% to 200%.
- **Updates itself**: new versions download in the background and install when you restart.
  Afterwards a small note says what changed, and Settings › Updates › What's new lists every
  version.

The first time Saga sees your library it listens to every sample once (the sidebar says
"Listening to your samples"). That takes a few minutes for a big library. Search works right
away, and Find similar and the map fill in as it goes.

## Search syntax

| Type            | Means                                          |
| --------------- | ---------------------------------------------- |
| `dusty kick`    | names, folders or tags containing both words   |
| `-dirty`        | exclude a word                                 |
| `bpm:120-128`   | tempo range (`bpm:124` and `bpm:>140` work too) |
| `key:Am`        | exactly A minor (`key:8A` works too)           |
| `key:Am+`       | A minor and compatible keys                    |
| `is:loop`       | loops only (also `is:oneshot`, `is:midi`, `is:fav`, `is:mono`) |
| `cat:kick`      | category (`cat:chords` finds MIDI chords)      |
| `tag:warm`      | tag (`-tag:808` to exclude)                    |
| `len:<2s`       | length (`len:1-4s`, `len:>500ms`)              |
| `ext:wav`       | file format                                    |

## Keyboard shortcuts

On Windows, use Ctrl where these say ⌘, and Alt where they say ⌥.

| Browsing | |
| --- | --- |
| `↑ ↓` | Browse samples (⇧ for 10) |
| `Space` / `Enter` | Play or pause / play from the start |
| `←` | Back to the start |
| `X` / `⌘Enter` | Pick or unpick the sample you're hearing (`⌘Enter` works in the search box too) |
| `F` / `L` | Favorite / toggle looping |
| `⌫` | Remove from the open collection |
| `⌘⇧M` | Move the picked samples, or the selected one, to another folder (asks where) |
| `⌘⌫` | Move the picked samples, or the selected one, to the Trash (asks first) |
| `⌘K` (or `⌘F`, `/`) | Search |
| `⌘⇧F` | Filters |
| `Esc` | Clear the picks or search, close the editor, or stop |
| `⌘A` | Pick all results (`⌘`-click or `⇧`-click to pick several) |
| `⌘R` | Rename the picked samples, or the selected one |
| `⌘⇧R` | Reveal in Finder (Show in folder on Windows) |
| `⌥`/`Alt`-click a folder's arrow | Open or close it with every folder inside closed |
| `⌘,` | Settings |
| `⌘+` `⌘−` `⌘0` | Interface bigger, smaller, 100% |

| Processing | |
| --- | --- |
| `E` | Editor |
| `⌫` / `⇧⌫` | In the editor: cut out / silence the selected part |
| `⌘Z` / `⌘⇧Z` | In the editor: undo / redo a cut |
| `⇧R` | Reverse |
| `[ ]` | Semitone down / up (through the key's scale with scale lock) |
| `S` / `K` | Sync to project tempo / match project key |
| `T` | Tap tempo |

| Views | |
| --- | --- |
| `M` | Sound map or list (on the map, `↑ ↓` walk the similar sounds; in Duplicates, they go from sound to sound) |
| `G` | Find similar |
| `H` | The Lab (inside it, `↑ ↓ ← →` pick scales, roots, bars and chords, `Space` plays, `⌫` clears a bar and `Esc` stops) |
| `C` | The Slicer |

| In the Slicer | |
| --- | --- |
| `Space` | Play or stop the pattern |
| `↑ ↓` | Another sample, same pattern |
| `← →` | Previous or next step (⇧ for 8) |
| `⌥←` / `⌥→` | Give the step the previous / next cell |
| `1`–`8` | Play a step on this page |
| `⌫` | Take the step out of the pattern, or put it back |
| `⌘C` / `⌘V` | Copy / paste a step's knobs and envelope |
| `⌘Z` / `⌘⇧Z` | Undo / redo |
| `R` | Record a live take, or stop and keep it |

| Recording | |
| --- | --- |
| `R` | Record panel, then arm, record now and stop |
| `Esc` | Disarm, or stop and keep the take |
| `⌫` / `⌘S` / `F2` | In the takes: move to the Trash / save to your library / rename |

## Building from source

```bash
npm install
npm run tauri:dev
```

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for prerequisites, tests, the code layout and how
releases are made. Saga is built with [Tauri 2](https://tauri.app) (Rust) and React.

## License

Saga is free to use, including for music you release or sell, but it may not be redistributed or
sold. You can read the source, build it and modify it for your own use. See [LICENSE](LICENSE).

If Saga earns a place in your workflow, you can [support its development](https://falcighol.gumroad.com).
Donations are voluntary and don't change what the license gives you.

## Roadmap

Next up: **Ableton Link**, so the project tempo follows your DAW.
