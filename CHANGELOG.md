<!--
What's new in each version of Saga. The app bundles this file and shows it after an update and in
Settings › Updates, and scripts/release-notes.mjs copies a version's section into its GitHub release.

Write for producers, not developers: say what changed for them, not which file changed.

- Add changes under "## Unreleased" as they land. `npm run set-version` turns that heading into the
  version and today's date.
- Under a version: one sentence on the headline change, then any of these sections, in this order:
  "### Good to know" (something that needs the user's attention: a re-listen, a changed shortcut),
  "### New", "### Improved", "### Fixed". Leave out the ones with nothing in them.
- An entry is "- **Name**: what it does." The name is optional, and fixes usually don't need one.
- Keys go in backticks, separated by spaces: `G`, `Mod ⇧ F`, `Alt click`. "Mod" shows as ⌘ or Ctrl
  and "Alt" as ⌥ or Alt, so one line is right on both systems.
-->

# Changelog

## 1.1.1 — 2026-12-31
Steps in the Slicer get envelopes, so they can pluck, swell, pump or open up a filter as they play. Saga also tells you when a slow drive is holding it up, and lets you move a library folder without losing favorites or tags.

### New
- **Step envelopes**: in the Slicer, switch the selected step from Sound to Envelope to shape it over time. An envelope moves the volume, a low-pass or high-pass filter, or how much Ambient the step gets. Start from Pluck, Fade out, Swell, Pump, Breathe, Staccato, Gate or Echo, then drag the points, bend the lines, and double-click to add or remove a point. Shape every step at once or one at a time, and save your own shapes as presets. Patterns you already made sound the same.
- **Slow drives**: when a scan takes long because your samples are on a slow drive, Saga says which drive it is and explains how to move them to a faster one. It only suggests: your files stay where they are until you move them.
- **Change location…**: moved or copied a library folder? Right-click it, or use Settings › Library folders, and choose where it is now. Favorites, tags, collections, and any tempo or key you set come along, and nothing is analyzed again. If some samples aren't in the new place, Saga asks first.

### Improved
- **Scroll to turn a knob**: in the Slicer, scroll over a knob to turn it in even steps: 5% at a time, a semitone for Tune, 2 dB for Output, and one note value for Grains. Drag it for anything in between.
- **Play from the start**: the preview has a button next to Play that starts the sample over. It shows while a sample plays or is paused partway through. `Enter` does the same.
- **Saga says when it's busy**: Duplicates, the Sound Map, searches, waveforms and folders on a slow drive used to look empty or stuck while they loaded. Now each says what it's doing, and so do saving, exporting, removing copies and dragging several samples at once.
- **Wider search**: the search box now starts right next to the Saga name, so more of what you type fits.
- **Remove from library asks first**: before a folder leaves Saga, in the sidebar or in Settings, it says what goes with it: favorites, tags, places in collections, and any tempo or key you set. Your files stay where they are.

### Fixed
- Moving a whole library folder away while Saga was open could take its samples out of the library, with their favorites and tags. They now stay, shown as not connected, until the folder is back or you choose its new place.
- The marks around the Slicer's knobs came and went, and were unevenly spaced. They're now always there, and show where scrolling stops.
- With a sample paused, `←` or a click on the waveform moved where it would play from, but the playhead and clock stayed put until you pressed play.
- The playhead was half cut off at the very start of a sample, and hard to see.
- Removing the folder you were looking at, from Settings, left you with an empty list. You now go back to all your samples.
- When your samples or duplicates couldn't be loaded, the view just stayed empty, and the Sound Map kept its old arrangement without saying so. Now each says why, with a button to try again.

## 1.1.0 — 2026-12-24
The Slicer turns a loop you already have into a new one: cut it into cells, rearrange them, break them into grains, and drag the result into your DAW. You can also cut out or silence any part of a sample in the editor.

### Good to know
- **Each sound is listed once**: when several samples have exactly the same audio, the list now shows one row for them, marked `2 copies`. So a search can show fewer results than before. Your files stay where they are, and you can turn this off in Settings › Library folders › Show copies as one.

### New
- **The Slicer**: press `C` to cut the selected sample into 4 to 64 cells and play them as a pattern, in time with your project. Drag a step's thread to give it another cell, drag the lines to cut by hand, and right-click a pad to mute, reverse or take out a step.
- **Knobs for every step**: choose which part of a cell plays and how often it repeats, from two bars to 1/32T, then tune it, spread it across the stereo field or send it into a reverb and flanger. Turn one step or all of them together, and double-click a knob to reset it.
- **One pattern, any sample**: `↑ ↓` changes the sample while the pattern plays on, so you can try the same chop on every loop in your list. The pattern can follow the project's tempo, the sample's or its own.
- **Make a sample of it**: Render writes the pattern to a new loop, and `R` records you turning the knobs. Drag a take into your DAW, or save it to Variations in your library.
- **Cut out or silence a part**: in the editor, drag across the waveform, then press `⌫` to cut that part out and join up the rest, or `⇧ ⌫` to silence it and keep the length. It works anywhere in a sample, start, middle or end. Your file is never changed: what you removed stays on the waveform, dimmed, so you can click it to adjust it, switch between the two, or restore it.
- **Trim silence**: one click in the editor cuts the quiet before and after the sound.
- **Undo for cuts**: `Mod Z` takes back a cut, a silence or a change to one, and `Mod ⇧ Z` does it again.
- **Exclude single samples**: right-click a sample you never want to hear again › Exclude from library. Its file stays where it is. Bring it back from its library folder's right-click menu, with its favorite, tags and collections.
- **Move samples to another folder**: right-click › Move to folder, press `Mod ⇧ M`, or drop samples on a folder in the sidebar. Type to find the folder, or make a new one, and Saga moves the files on your drive. Favorites, tags, collections, and the tempo and key you set stay with them. Nothing is written over, and you can undo it. It works within one drive for now.
- **Move samples to the Trash**: right-click › Move to Trash, or press `Mod ⌫`. Saga asks first, and you have ten seconds to undo it before the file goes. It works on everything you've picked too, from the ⋯ button on the bar.
- **See your duplicates**: Saga finds samples with exactly the same audio, even under another name or as an AIFF instead of a WAV. Click the mark on a row to see where the copies are and show any of them in its folder. Open a folder or a collection and you see its own copy. When you move, exclude or trash a sample, Saga tells you if a copy of it stays. `Mod A` picks the copies too, so renaming a whole folder misses no file, and Move to Trash says how many of the files are copies.
- **Clean up duplicates**: Duplicates, in the sidebar, shows which folders have the same sounds. Play each copy to compare them, choose the folder or the copies to keep, then exclude the others or move them to the Trash. The copy you keep takes over their favorites, tags, collections, and any tempo or key you set, and you can undo it all. Nothing is chosen for you.
- **Move to another collection**: in a collection, right-click › Move to collection takes samples out of it and puts them in another in one go.

### Improved
- **Pick as you listen**: press `X` to pick the sample you're hearing (`Mod Enter` works while you're typing a search), then carry on with `↑ ↓`. Your picks used to be dropped as soon as you played something else. Now they stay, with a check beside each one, until you press `Esc` or start a new search, so you can go through a folder by ear and drag all the good ones into your DAW at once. You can edit one along the way too, and the rest are still picked when you come back.
- **Volume in every view**: the volume control is now at the top of the window, so you can reach it in the Sound Map, the Lab, the Slicer, the editor and the mini player too.

### Fixed
- Switching between the list, the Sound Map and the Lab now stops what was playing, so a loop no longer carries on over your chords.
- A variation of a sample with a tempo in its name, like `Break 174 BPM`, now gets the tempo you saved it at instead of the original's.
- The Loop button in the list view now lights up or dims as soon as you click it or press `L`.
- The metronome button in the list view is now greyed out for samples without a tempo, which have no beat to click on.
- Doing the same thing twice in a row, like removing two samples from a collection, now gives you an Undo for each. The second one had none.
- Shortcuts no longer reach the list behind a question like "Reset settings?".
- After removing samples from a collection, `↑ ↓` carry on from where you were instead of skipping one.
- Messages at the bottom of the window now sit at the foot of the view you're in, centered beside the sidebar, instead of floating partway up the Sound Map, the Lab and the editor.

## 1.0.6 — 2026-10-17
MIDI files join your library: find them, hear them in your project's tempo and key, even on the instruments in your DAW, and drag them in as you heard them.

### New
- **MIDI files in your library**: a new MIDI tab lists the `.mid` files in your folders with their tempo, key, length in bars and what they play (chords, melody, bass, drums or an arp), with a small piano roll for each. They stay out of All, so a search for a kick never turns up a drum pattern.
- **Hear MIDI on real sounds**: notes play on Keys, Pad or Pluck, and drum parts play kicks, snares and hats from your own library. Kit shows which; right-click any one-shot › Use for MIDI drums to pick it.
- **Hear MIDI on your own instruments**: click DAW under Sound and a MIDI file's notes go to your DAW's selected track, so chords and melodies play on the patch you picked there. On a Mac your DAW sees Saga as a MIDI input; on Windows, send through a loopMIDI port. Settings › MIDI out has the port, the channel and a test chord.
- **MIDI that fits your track**: Sync plays a MIDI file at the project tempo and Match key transposes it. Drag it out and you get a new `.mid` of exactly what you heard; your file is never touched.
- **Search MIDI**: `is:midi`, and `cat:chords` for chord progressions.
- **Follow your DAW's tempo**: turn it on in Settings › MIDI out and the project tempo follows the MIDI clock your DAW sends while it plays, so Sync and MIDI files keep to its tempo without you typing it in. On a Mac, send clock to Saga; on Windows, to a loopMIDI port. Settings shows the steps for Logic, Ableton, Cubase and FL Studio and says whether clock is coming in, and a DAW mark by the project tempo lights up while it does. It's MIDI on your computer, so nothing goes over the network.

### Improved
- **A fresh look**: Saga has a new design, calmer and easier to read. The light theme is warm paper and the dark theme is true black, every accent was retuned, and all text is easy to read in both themes. Buttons, menus, dialogs and panels now look and behave the same everywhere, from the list to the Lab.
- Saga opens straight into your theme and accent, without a flash of the default colors.
- **Clearer project controls**: Sync is now one toggle with its name on it, the project key shows an arrow because it opens a picker, and the Tap button counts the beats of a bar as you tap (with `T` too).
- Text fields like search and the tempo show the same focus ring as every other control, and the category chips have room to show theirs.

### Fixed
- A take you saved or dragged into your DAW right after recording now gets its tempo, key and sound described. Before, it could be left without them for good. A sample renamed while Saga was still listening to it is fixed the same way.
- Dragging a sound out now shows the Saga logo under the pointer instead of the old waveform picture.

## 1.0.5 — 2026-10-10
### Good to know
- **Reverse moved to `⇧ R`**: `R` now opens the new Record panel.

### New
- **Record from anything**: press `R` to record an input, one app or everything you hear. A take starts on the first sound, ends on silence, and gets its tempo and key straight away, so Sync and Match key work on it. Drag it into your DAW, save it to Recordings (or every take at once with Save all), or move it to the Trash.
- **Keep going**: every sound becomes its own take, so a run of drum hits turns into separate one-shots.
- **Record while your DAW has focus**: set a shortcut in Settings › Recording to arm, record and stop from anywhere. The Dock or taskbar icon shows a red dot while a take records.
- **Record in the mini player**: the same controls, with the newest take ready to drag.
- **Hide apps you never record**: point at an app in the list of what to record and click its eye. It moves under Hidden, so the apps you do record from stay in reach. Settings › Recording brings them all back.

### Improved
- **Filters stay in reach**: the Filter button and Reset no longer scroll out of view when you set a lot of filters. Filters that don't fit beside them move to a line of their own, and a row with more to see fades at its edge.
- **Filters from the keyboard**: `Mod ⇧ F` puts you straight into the filters, and `Esc` takes you back where you were. Removing a filter from the keyboard moves on to the next one, and screen readers name each tag you remove.
- **Clear filters, with Undo**: the filter bar's "Reset" and the panel's "Clear" are now both "Clear filters" and do the same thing: they clear the filters, the one-shot/loop switch and the categories, but not your search. Changed your mind? Undo puts them back.
- **Clearer sorting**: the Sort menu is grouped, says which way each order runs ("Fastest first", "A to Z"), and the arrow next to Sort shows the direction.
- **Straight to the filter you clicked**: clicking a filter in the bar opens the panel at that filter.
- **Filters fit the window**: the filter panel stays inside a small window or a large interface size, so Done and the search line are always visible, and the list's toolbar shortens its labels instead of pushing buttons off the edge.
- **Project key picker stays open**: picking a key no longer closes the pop-up, so you can set Scale lock or grab the scale as MIDI right after.

### Fixed
- Folders with nothing inside them no longer get an expand arrow, so clicking one in the sidebar no longer shows "Collapse all folders".

## 1.0.4 - 2026-10-05

Apple Loops play and get analyzed, the sample you're playing is analyzed first, and the list shows the columns you choose.

### Good to know
- Samples Saga couldn't read before, like most Apple Loops, get listened to once more. Only those files, not your whole library.

### New
- **Choose your columns**: right-click the list's header to show, hide and reorder columns, including when a file was created. Sort by it, or filter by date in the filters.
- **What's new**: after an update, a small note says what changed. Open it any time from Settings › Updates.
- **Remove from a collection**: in an open collection, `⌫` takes the selected samples out of it, with Undo.
- **Fold folders away**: close a folder in the sidebar to hide what's inside. `Alt click` on a folder's arrow closes every folder inside it too.
- **Save rename patterns**: keep a rename pattern under a name of your own, next to the built-in presets.
- **Choose where an export goes**: exporting from the editor asks where to save the file.

### Improved
- **Apple Loops**: AAC loops in `.caf` files, which most Apple Loops are, now play, show waveforms and get a tempo and key.
- **The playing sample goes first**: while Saga is still listening to your library, the sample you're playing is analyzed next, so its tempo and key show up right away.
- **Numbers sort the way you'd count**: `Kick 2` comes before `Kick 10`, in sample names and folders.
- **Menus work from the keyboard**: arrow keys, Enter and Esc move through menus and submenus, and focus goes back where it was when a menu closes.
- **Filters from anywhere**: `Mod ⇧ F` opens the filters from the Lab, the editor or the mini player too.
- **Every shortcut in Settings**: the list in Settings is grouped like the README and now includes all of them.

### Fixed
- Dropping samples on a collection works on macOS, and dropping a sample you've changed adds the original to the collection.
- Clicking a lit token button in Rename takes that token back out of the name instead of adding it twice. A new Clear button empties the name.
- Saga's window no longer runs scripts that could arrive through file names or tags.

## 1.0.3 — 2026-10-04

You can now drag the sidebar to the width you want, and menus no longer run off the edge of the window.

### New
- **Resizable sidebar**: drag the sidebar's right edge to make it wider or narrower. You can also focus the edge and nudge it with `← →` (hold `⇧` for bigger steps), or double-click it to go back to the default width. Saga remembers your width.
- **Full names on hover**: when a name is cut off with "…", hover over it to see the full text.

### Improved
- **Menus fit the window**: menus and submenus stay inside the window, however small. If a submenu has no room beside its menu, it opens in its place, with a back button at the top.
- **Long menu labels**: they're trimmed with "…" instead of stretching the menu.

## 1.0.2 — 2026-10-04

Select several samples at once, fix a wrong key or tempo yourself, and rename files with their key and tempo.

### Good to know
- Renaming changes the file on disk. DAW projects that already use a renamed file will look for it under its old name, so use Undo if you rename by mistake.
- Setting a key or tempo yourself never changes the audio file.

### New
- **Select several samples**: `Mod click`, `⇧ click` or `Mod A` picks many samples. A bar appears so you can set their key or tempo, rename them, favorite them, add them to a collection, or drag them all into your DAW at once, each as you hear it.
- **Set key and tempo yourself**: when Saga gets one wrong, click the key or tempo in the preview, right-click a sample, or use the selection bar. Your values win over detection and survive rescans. "Use what Saga found" puts the detected value back.
- **Rename files**: Rename… (`Mod R`) writes a sample's key, tempo, date or category into its file name. Build a name from tokens or pick a preset, and choose how keys are written (`F#m`, `F# minor`, Camelot `11A`). A preview shows every new name and any clash before anything changes, and Ableton's `.asd` file is renamed along with each sample.
- **Undo renames**: the "Renamed 12 files" message has an Undo button that puts the old names back.
- **Use as its key**: in the Lab's key finder, one click saves the key you settled on to the sample.
- **Leave out folders**: pick which folders inside a library folder Saga skips, when adding folders or from Settings. You can also leave out a kind of folder everywhere by name, like `Vocals` or `Stem*`.
- **Tempos with two decimals**: a Settings option shows every tempo as `124.00`. Off by default.

### Improved
- **Clearer Settings**: Settings is grouped into appearance, playback, library folders, renders and saved sounds.
- **Renders take less space**: previews prepared ahead of time wait in a temporary cache, and a render is saved to your Renders folder only when you drag it out. Settings shows how much space renders use and can move old ones to the Trash.
- **Choose where saved sounds go**: pick the folder for renders, Lab clips and saved variations. Files you've already saved stay where they are, so your DAW projects keep working.
- **More exact tempos**: tempos show up to two decimals (`123.45`) instead of rounding to one.

## 1.0.1 — 2026-10-02

Leave subfolders out of your library, and drag the project key's scale into your DAW as MIDI.

### New
- **Exclude subfolders**: when you add a folder, untick the subfolders you don't want. Later, right-click any folder in the sidebar and choose Exclude from library. Bring one back from Settings › Library folders.
- **Drag the scale as MIDI**: the project key popup has a Drag scale as MIDI tile. Drop it into your DAW for a clip that runs up the key's scale. Include related keys adds a bar for each related key.
- **Support Saga**: Settings has Gumroad and PayPal donation links. Saga stays free, and donations are optional.

### Improved
- **Sound map**: drag across the map to hear each sound you pass. `⇧` drag or the lasso selects a group for a collection.
- **Similar sounds**: the panel shows the details of the sound under the pointer.

## 1.0.0 — 2026-09-28

The first release of Saga.
