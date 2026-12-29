# Developing Saga

Saga is a [Tauri 2](https://tauri.app) app: a Rust backend (indexing, analysis, audio engine)
and a React + TypeScript frontend (Vite, Tailwind, Zustand).

## Run it

You need Node 20.19+ or 22.12+ and a stable Rust toolchain
([Tauri's prerequisites](https://tauri.app/start/prerequisites/) list the platform bits).

```bash
npm install
npm run tauri:dev
```

Release build (creates `src-tauri/target/release/bundle/…`):

```bash
npm run tauri:build
```

Working on the UI without the Rust side: `npm run dev` and open http://localhost:1420 in a
browser. A mock backend with fake samples (`src/dev/mockBackend.ts`) kicks in automatically
outside Tauri. Commands that return data need a case there too. The README's screenshots are taken
from it: with `npm run dev` running, `node docs/screenshots/take.mjs` takes them all again, or only
the ones you name (`take.mjs slicer hero`).

`npm run typecheck` checks the frontend (`npm run build` runs it first as well). There's no
frontend test runner yet. Linting and formatting are covered under "Lint and format" below.

On macOS, `npm run tauri` puts `scripts/macos/actool` first on the PATH. Tauri's bundler runs
`actool` with stdin closed, which breaks compiling the Icon Composer icon
(`src-tauri/icons/Source/Saga.icon`); the wrapper gives it an empty stdin. Bundling that icon
needs Xcode 26.

## Lint and format

The frontend uses ESLint 9 (flat config, `eslint.config.js`), Prettier (`.prettierrc`) and
[Lefthook](https://github.com/evilmartians/lefthook) for git hooks. `npm install` installs the
hooks through the `prepare` script.

| Command | What it does |
| --- | --- |
| `npm run lint` | ESLint over the frontend, formatting included. Errors fail it, warnings don't. |
| `npm run lint:fix` | The same, applying the safe fixes (this reformats TypeScript too). |
| `npm run format:check` | Lists the files under `src` that Prettier would change. |
| `npm run format` | Rewrites `src/**/*.{ts,tsx,css}` with Prettier. |
| `npm run fix` | `lint:fix`, then `format`. |

The Prettier settings (`.prettierrc`: no semicolons, single quotes, no trailing commas, 140 columns)
decide the formatting, and ESLint enforces them through `eslint-plugin-prettier`, so a formatting
difference is a lint error. The core ESLint style rules (`semi`, `quotes`, `comma-dangle` and so
on) are off, because they would contradict Prettier. Don't add them back.

The pre-commit hook (`lefthook.yml`) runs ESLint on staged `.ts`/`.tsx` files, and Prettier's check
on staged `.css` files. Skip it for one commit with `LEFTHOOK=0 git commit`.

Three of `react-hooks` 7's React Compiler checks (`refs`, `set-state-in-effect`, `immutability`) and
`react-refresh/only-export-components` are warnings, not errors, because Saga doesn't use the
compiler and the baseline has deliberate cases of each.

## Tests

```bash
cd src-tauri && cargo test --lib
```

This runs on macOS and Windows. On Windows it depends on `src-tauri/build.rs` embedding the
Common Controls manifest into the test binary, and on the IPC tests sending the page's own origin
(`w.url()`). The comments there explain why.

Covers key and name parsing, keys that fit a scale, how well a pitch profile fits one, embedded
metadata, analysis, resampling and mixing, search and filters, indexing a real folder end to
end, stretch and repitch accuracy, regions, cuts, crossfades and reverse, finding
the silence around a sound, the metronome, the Lab
synth's tuning and envelopes, progressions landing with the click and following a loop's beats,
MIDI clips, MIDI out's timing and letting go of notes (through a fake port), the DAW's tempo from
synthetic MIDI clock (jitter, Windows' millisecond stamps, tempo changes, ramps, stop), renders, tempo, key
and pitch detection, similarity, the map layout, and every frontend command through Tauri's IPC
layer (with the exact JSON the frontend sends).

To check the name parser against your own library (names only, nothing is decoded):

```bash
cd src-tauri && SAGA_SCAN_DIR="/path/to/samples" cargo test --lib meta::report -- --ignored --nocapture
```

Detection accuracy, how well stored pitch profiles fit the keys in sample names (where the
notes-that-fit threshold comes from; set `SAGA_DUMP=profiles.json` to keep the profiles) and
similarity quality against your own tagged samples (decodes a few hundred files, read-only):

```bash
cd src-tauri && SAGA_SCAN_DIR="/path/to/samples" cargo test --release --lib detect::report -- --ignored --nocapture
cd src-tauri && SAGA_SCAN_DIR="/path/to/samples" cargo test --release --lib sounds::report -- --ignored --nocapture
```

How fast a drive reads samples, and whether Saga would call it slow. Files read lately come from memory and look
fast, so run it right after connecting the drive:

```bash
cd src-tauri && SAGA_SCAN_DIR="/Volumes/Backup/Samples" cargo test --release --lib drives::tests::report -- --ignored --nocapture
```

On a Mac, these make Saga's real MIDI ports: the first listens to MIDI out the way a DAW does, the
second sends a clock to the port Saga follows the DAW's tempo on, the way a DAW does (they need the
Mac's MIDI server, so they're left out of the usual run):

```bash
cd src-tauri && cargo test --lib midi_out -- --ignored
cd src-tauri && cargo test --lib midi_clock -- --ignored
```

## Layout

```
src-tauri/src
  indexer.rs   scanning, file watching, parallel analysis, batched writes
  analysis.rs  decode → duration, peaks, loudness, sound description
  features.rs  one pass over the audio: timbre, pitch and envelope features, onsets, chroma, pitch
  detect.rs    tempo, key and root note from the audio
  sounds.rs    in-memory similarity index (standardized features, per-aspect distances)
  map.rs       sound map layout: t-SNE of landmark samples, everything else placed among them
  record.rs    microphone capture for Find by recording
  capture.rs   the Record panel's takes: sources, start on sound, stop on silence, writing as it
               records, trimming, crash recovery
  capture_win.rs  Windows: WASAPI process loopback (one app, or everything but Saga), app list
  capture_mac.rs  macOS: Core Audio process taps (one app, or everything but Saga), app list
  takes.rs     unsaved takes: saving into Recordings (Variations for the Slicer's), the Trash, clearing old ones
  synth.rs     Lab note voices (keys, pad, pluck) mixed into the preview
  sequence.rs  Lab progression player: beat grid on the mixer clock, loop following, scheduling
  midi.rs      Standard MIDI Files: writing Lab progressions; reading library files (notes, tempo,
               key, length, category, the list's piano roll); rewriting one transposed or re-tempoed
  midi_audio.rs  MIDI previews: a file rendered to audio with the Lab's voices and the kit's one-shots
  midi_out.rs  MIDI out: a MIDI file sent to a DAW through Saga's own port (macOS) or a picked one,
               timed on its own thread, with every held note let go on stop
  midi_clock.rs  following the DAW's tempo: MIDI clock heard on Saga's own port (macOS) or a picked
               one, the tempo fitted from the ticks' timestamps and passed on only when it settles
  kit.rs       the drum kit MIDI previews play: a one-shot from the library for each drum sound
  decode.rs    Symphonia streaming decode (WAV, AIFF, FLAC, MP3, OGG, M4A, CAF)
  chunks.rs    ACID / smpl / Apple Loops / CAF metadata
  meta.rs      name parsing and the rules that combine name, metadata and duration
  keys.rs      keys, Camelot codes, compatibility, keys that fit a scale, how well notes fit one
  db.rs        SQLite + FTS5 index, favorites, tags, collections, scale_fit() over stored profiles
  query.rs     filters and search syntax → SQL
  audio.rs     preview engine (CPAL mixer, live stretch/repitch voices, metronome, progressions,
               the Slicer's pattern, rendered MIDI files)
  dsp.rs       shared processing: region, cuts, reverse, fades, gain, stretch, repitch, WAV writing
  cells.rs     the Slicer's sound: a sample cut into cells, and a pattern of steps that play them as grains
               (design/slicer/PLAN.md)
  envelope.rs  a step's envelope in the Slicer: its curve over the step, and the filters it moves
  live_cells.rs  plays that pattern live: a thread makes the sound a moment ahead, the audio callback copies it
  slicer_takes.rs  samples made in the Slicer: rendering the pattern, and live takes of it as it's heard
  ambient.rs   the Slicer's reverb and flanger
  spectrum.rs  how loud each band of a cell is over time, for the Slicer's step display
  render.rs    offline renders, file naming, scratch renders and clearing, zoomable waveform detail,
               where a sound starts and ends (Trim silence)
  fonts.rs     installed font discovery for the font settings
  model.rs     types exchanged with the frontend (mirrored in src/lib/types.ts)
  rename.rs    renaming sample files on request, in two passes so files can trade names
  copies.rs    finding samples with exactly the same audio, showing each sound once in Similar sounds
               (the list's folding is in db.rs), and the Duplicates view: copies grouped by the folders
               they're in, and keeping one while the others go
  relocate.rs  moving sample files to another folder of the library on request, and back
  relink.rs    pointing a library folder at where the user has put it (Change location…), keeping everything about its samples
  drives.rs    which drive a folder is on, and timing a few files to tell whether it's slow
  removal.rs   moving sample files to the Trash on request, once the time to undo it is up
  commands.rs  Tauri commands
  lib.rs       app state, startup, command registration, IPC tests
src
  store/       Zustand stores: browse (queries, paging, selection, picked samples), library,
               player, prefs, project (tempo/key/scale, and per-sample edits), editor, cuts (cutting, silencing and
               trimming in the editor, with undo), ui
               (list/map/duplicates/lab/slicer, mini player), similar, soundmap, lab, slicer (the Slicer's pattern, its undo
               and everything that changes it), slicerPlay (playing it, where it is, Render and live takes), updates, whatsNew (the card
               after an update and the What's new dialog), record (the Record panel, the live
               waveform, takes), midiOut (MIDI out's port and channel, kept by the backend), midiClock
               (following the DAW's tempo and its port, kept by the backend), move (the Move dialog, moving
               files and undoing it), duplicates (the Duplicates view: what's open and which copies to keep), toasts
  hooks/       useHotkeys (every app-wide keyboard shortcut), useTheme (theme, fonts, size),
               useElementSize and useElementWidth, useMidiClip (a MIDI file's notes for the preview)
  components/lab/  the Lab: scale list, pitch circle, keyboard, chords, progressions, key finder,
               tempo & tuning, side panels
  components/slicer/  the Slicer: the waveform with its cell lines, the threads, the pads and the selected
               step's knobs, with its spectrum in plain WebGL2 (spectrumGl.ts) or its envelope
               (StepEnvelope.tsx). The pattern's own rules (cutting, turning a knob, note lengths) are in
               lib/cells.ts, and an envelope's (its presets, moving points) in lib/envelope.ts. SlicerTakes.tsx
               has Record, Render and the takes tray
  components/editor/  the editor's cut controls; the rest of the editor is in Editor.tsx
  components/record/  the Record panel, its live stage, controls and takes, and the mini player strip
  components/settings/  Settings sections in files of their own (Recording, MIDI out with following
               the DAW's tempo) and the Row they share
  components/ui/  the shared components every screen is built from (buttons, fields, toggles, tabs,
               modals, nav rows, tags, empty states, loading signs, icons) and the shared class strings in cx.ts
               (card, floating, fieldClass, segmentClass); design/saga-design-system/DESIGN.md
               says when to use which
  components/  UI; menus in Menu.tsx; the transport pieces the preview and the mini player share
               (clock, drag tile, pitch stepper, waveform seeking) in PlayerControls.tsx; marked ranges over
               any waveform in WaveRanges.tsx; the
               list's columns (cells, header, the Columns menu) in ListColumns.tsx; the What's new
               card and dialog in WhatsNew.tsx; a MIDI file's preview (note view, Sound, Kit) in
               NoteView.tsx
  lib/         API bindings (api.ts) and types, actions (what menus, buttons and keys share:
               dragging out, setting key/tempo, collections, Find similar), processing
               (tempo/key math, one source of truth for preview and render), theory (scales,
               spelling, chords, key finding, scale fit, scale steps), progressions (presets,
               voicing, rhythms, suggestions), keys and keyMidi (key names, Camelot, the key's
               MIDI clip), rename, renameTokens and renamePresets (the batch rename
               pattern, its tokens and presets), folders (finding a folder by typing), listColumns (the list's columns, their
               order and which show), renders, soundmap, theme (the palette for each theme and accent) and
               color (the OKLCH ramps it's built from),
               fonts, interface size (scale), where toasts sit (toastPlace), when a wait is worth a sign (wait), platform (⌘ or Ctrl), autoTitle (tooltips for
               cut-off text), changelog (reads the bundled CHANGELOG.md for What's new),
               waveform drawing, midi and noteRoll (MIDI files' roll, drums and facts, and drawing
               their notes), formatting
  dev/         the mock backend for working on the UI in a browser (mockRecord.ts pretends to record,
               mockMidi.ts makes up MIDI files)
```

[`CLAUDE.md`](../CLAUDE.md) and [`.claude/rules/`](../.claude/rules) hold the conventions,
including [a map of how these parts connect](../.claude/rules/wiring.md) (commands, events,
stores, persisted settings, code mirrored between Rust and TypeScript) and [where each keyboard
shortcut is handled and documented](../.claude/rules/keyboard-shortcuts.md).

## Releasing

Installed copies look for a new version shortly after launch and every 12 hours (Settings ›
Updates, where it can be turned off or run by hand). A new version downloads in the background
and installs only when the user clicks Restart. The app reads
`https://github.com/Falciighol/saga/releases/latest/download/latest.json` and only accepts
bundles signed with the key whose public half is in `src-tauri/tauri.conf.json`
(`plugins.updater.pubkey`). Dev builds never check on their own.

What changed in each version is written once, in [`CHANGELOG.md`](../CHANGELOG.md), for producers
(the format is in the comment at its top). Add to its `## Unreleased` section as changes land. The
app bundles the file: after an update it shows a small "You're on Saga x.y.z" card, and Settings ›
Updates › What's new lists every version. The same notes go into the GitHub release.

To ship a version (in Claude Code, `/release` walks through these steps and the notes):

```bash
npm run set-version -- 0.2.0
git push origin main v0.2.0
npm run release:mac       # on the Mac
npm run release:windows   # on the Windows PC
```

1. `npm run set-version` turns CHANGELOG.md's `## Unreleased` into `## 0.2.0 — <today>` (it
   stops if there are no notes for the version), writes the version to `package.json`,
   `tauri.conf.json`, `Cargo.toml` and `Cargo.lock`, commits them with the changelog
   (`chore: bump version to 0.2.0 …`) and tags `v0.2.0`. Pass `--no-git` to only edit the files.
   `node scripts/version.mjs --check` says whether the four agree and CHANGELOG.md has notes for
   the version. The workflow runs it and refuses a tag that fails.
2. The pushed tag starts `.github/workflows/release.yml` (it can also be run from the Actions
   tab). It is the only thing that creates the release: a **draft** whose notes come from
   `.github/RELEASE_TEMPLATE.md` (install steps), with "What's new" filled from the version's
   CHANGELOG.md notes by `scripts/release-notes.mjs`. Nothing is built in CI. Fix wording in
   CHANGELOG.md rather than only in the draft, so the app and GitHub say the same thing.
3. `npm run release:mac` builds the Mac version on your Mac: one universal app for Apple Silicon
   and Intel, signed with your Developer ID and notarized by Apple (notarizing in CI would use up
   the macOS runner minutes). It checks that Gatekeeper accepts the app, uploads the .dmg and the
   update bundle (`Saga_universal.app.tar.gz`, which the updater downloads) to the draft, and adds
   the Mac entries to `latest.json`. It never creates a release: if the workflow hasn't opened the
   draft yet, it stops and tells you to wait for it.
4. `npm run release:windows` builds the NSIS installer on the PC (not code-signed, so Windows
   shows an "unknown publisher" warning), uploads the `-setup.exe` to the draft (the `.sig` isn't
   uploaded; its text goes into `latest.json`), and adds the `windows-x86_64` entry to
   `latest.json`.
5. Check the draft has the .dmg, `Saga_universal.app.tar.gz`, the Windows setup .exe and a
   `latest.json` listing `darwin-aarch64`, `darwin-x86_64` and `windows-x86_64`, then publish it.
   That's the moment installed copies see the update.

Both scripts merge into the draft's existing `latest.json`, so the order doesn't matter and they
can run on different days: whichever goes second keeps the first one's entries. Neither creates a
release; if the workflow hasn't opened the draft yet, they stop and say so.

If `gh` fails partway (signed out, network, rate limit), the script still finishes the build, keeps
the files in `release-mac/` or `release-windows/` and ends by listing what's left to do by hand on
the draft: upload the files, and add its entries to `latest.json`.

Both scripts insist on a clean working tree and a pushed commit, so the builds always match
what's tagged.

They also check, before building, that `gh`'s active account can push to the repository. GitHub hides
drafts from accounts that can't, so with the wrong one active the draft looks missing. If you're
signed in to several accounts, pick the right one with `gh auth switch`.

### One-time setup

CI needs no secrets. The updater's private key (`~/.tauri/saga_updater.key`) lives only on the
machines that build; keep a backup, because losing it means installed copies can't update.

On the PC that makes Windows releases: Node, Rust, git, and the updater key copied from the Mac
to `%USERPROFILE%\.tauri\saga_updater.key` (or `TAURI_SIGNING_PRIVATE_KEY` set to its path or
contents). `gh` is optional there.

On the Mac that makes releases:

- The updater key at `~/.tauri/saga_updater.key`.
- A **Developer ID Application** certificate in the login keychain (developer.apple.com ›
  Certificates). If there's more than one, choose with `APPLE_SIGNING_IDENTITY`.
- Notarization credentials. Either save your Apple ID and an app-specific password (from
  account.apple.com) in the keychain once:

  ```bash
  security add-generic-password -s saga-notarize -a you@example.com -w
  ```

  or set `APPLE_API_KEY` and `APPLE_API_ISSUER` for an App Store Connect API key (with its .p8
  in `~/.appstoreconnect/private_keys`). The team ID is read from the certificate.
- Xcode 26 (for the Icon Composer icon), and `gh` signed in with an account that can write to
  the repository.

The repository must stay public, since the app downloads `latest.json` and the bundles without
credentials. Local `npm run tauri:build` doesn't need any of this; the updater bundles are only
made with `--config src-tauri/tauri.release.conf.json`. Signed Mac builds use the hardened
runtime; `src-tauri/Entitlements.plist` keeps the microphone working for Find by recording.

## Gumroad page

The Gumroad product page is a custom landing page. Edit `gumroad/landing.src.html`; its `{{name}}`
placeholders are filled with `gumroad/assets/<name>.webp` as data: URIs, since the page can't load
anything from elsewhere.

```bash
npm run gumroad:build     # writes gumroad/landing.html
npm run gumroad:preview   # runs Gumroad's sanitizer without publishing
npm run gumroad:publish   # publishes only if the sanitizer stripped nothing
```

These need the Gumroad CLI signed in (`gumroad auth login`). Gumroad caps the page at 500,000
characters, so the assets are 1280px copies of `docs/screenshots`. Re-encode them smaller if the
build says it's over. Elements marked `data-gumroad-field` are filled with the product's live name
and price, and `data-gumroad-action="buy"` opens checkout. Keep at least one, or the product can't
be bought. `gumroad products page clear qihzlk --yes` restores Gumroad's default page.

## Manual

`docs/manual/Saga Manual.pdf` is the user's manual. Its text is in `docs/manual/pages*.mjs`, and its pictures come from the mock
backend. With `npm run dev` running:

```sh
node docs/manual/shots.mjs          # every picture again, or name groups: shots.mjs slicer map
node docs/manual/build.mjs          # writes the PDF, and fails on a dead link or a page that's too full
```

Both use the Edge or Chrome that's installed. Page numbers, the contents and the index are worked out from the order of the pages, and the
callouts find their buttons again with every new picture.
