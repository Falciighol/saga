# Pick, tidy, fold: design plan

Status: 2026-12-24. All five steps are built: picks; collections, Exclude and Trash; Move to folder; folding copies; and the
Duplicates view. What still has to be checked in the real app is under [the order](#building-it).

## What it's for

A producer goes through a list by ear and wants to do something with the good ones, or the bad ones: drag them all into the
DAW, move them where they belong, or get rid of them. Saga could already select and drag several samples, but listening to
anything dropped the selection. It also couldn't tidy a library: nothing moved, nothing left, and copies of the same sound showed
up again and again.

**Picking is how you audition, and everything else acts on your picks.** `↓` to listen, `X` to pick, and carry on. Then drag,
move or trash the whole set once.

It stays inside Saga's design system. Nothing here needs a new color, a new control or a new layout for the list.

## Decided with you

| Question | Answer |
| --- | --- |
| What to fix about selecting | Keep picks while listening. Not picks across searches, and not the mini player, the map or Similar sounds |
| What Saga may do to files, only when asked | Move them to another library folder, move them to the Trash, remove them from Saga only, and move them between collections |
| What duplicate detection is for | Fold copies into one row in the list, with a Duplicates view to clean up when you want to |

## 1. Picks

- `↑ ↓` (and `⇧` for ten), Play, Play next, right-clicking and dragging another row leave the picks alone.
- `X` picks or unpicks the sample you're hearing. In the search box, where `X` is a letter, `⌘Enter` / `Ctrl+Enter` does it (and it works
  outside too), and `Esc` there clears the picks before the search. `⌘`/`Ctrl`-click, `⇧`-click and `⌘A` work as before.
- `Esc`, a new search, filter, sort or folder, and a plain click on a sample that isn't picked clear them. A click on one that is
  picked only plays it.
- The selection bar is there from the first pick.
- A picked row has the accent tint and a small check in its left margin. While anything is picked, the row you're hearing has
  only its ring, so the two never look alike.
- Keys about the sound (`F`, `E`, `G`, `L`, `[ ]`) and the preview's Drag to DAW act on the sample you're hearing. Keys about files
  (`⌘R`, `⌫`) and the selection bar act on the picks.
- Picks belong to the list. In the editor, the map, the Lab, the Slicer and the mini player, keys act on the sample on show, never on
  picks nobody can see. The picks are still there on the way back, so you can edit one and then drag them all.

## 2. Move and remove

One new ⋯ button on the selection bar, and the same items in the right-click menu. The destructive one comes last, in danger ink.

| Action | What happens | Safety |
| --- | --- | --- |
| Move to collection | Leaves the open collection and joins another | Undo |
| Exclude from library | Saga hides the sample and the file stays. Brought back from the library folder's menu, like an excluded folder | Undo |
| Move to folder… `⌘⇧M` | The file moves on disk to another library folder | Dialog, then Undo |
| Move to Trash… `⌘⌫` | Hidden for 10 seconds, then sent to the Trash | Dialog, then Undo |

- **The original moves,** never a render of it, and Ableton's `.asd` file goes with it. Favorites, tags, collections, and tempo and key
  set by hand stay with the sample, because its id stays the same (`Db::move_sample`).
- **Dropping samples on a sidebar folder** opens the Move dialog with that folder filled in. It never moves them straight away: the
  sidebar is on the way to a DAW.
- **Nothing is overwritten or renamed on its own.** A name that's taken is listed in the dialog with the reason, and "Add a number to
  tell them apart" is offered, as in Rename.
- **The dialogs say what's at stake:** how many files, how much space, how many are favorites or in collections, how many are on a
  drive that isn't connected and stay put, and that DAW projects will look for them where they were.
- **The folder picker** is a filter field over the library's folders, with the last few used on top and New folder…. It takes the
  keyboard: type, `↑ ↓`, `Enter`. Excluded folders aren't offered.
- **After it,** the picks are cleared. When the samples leave the list, the next one is selected; a moved file that's still in it stays
  selected, and what's playing plays on.
- **Trash works like the takes:** the files leave when the 10 seconds are up, so Undo brings back everything about them, and quitting
  before that leaves them where they were. A file put back from the Trash later is a new sample, without its favorites and tags.
- **Same drive only at first.** A move there is one rename: instant, and safe to undo. Folders on another drive are shown dimmed with the
  reason. Between drives means copying, checking the copy, then removing the original, and that comes later.

For whoever builds it:
- A destination goes over IPC as a library folder and a `dir` inside it, never as a path (see wiring.md on dialogs that write).
- Hold `Indexer::hold_rescans()` while files move, as `rename_samples` and `takes::save` do.
- Exclude is a flag on the sample's row, left out through `db::VISIBLE`, so bringing it back loses nothing. (Excluding a folder deletes
  its rows. That stays as it is.)
- After an action, call `useBrowse.settle(gone)`: it unpicks only what's gone, so other picks stay, and selects the next sample.
- Exclude and the ten seconds before the Trash share one column, `samples.excluded` (1 excluded, 2 waiting for the Trash).
- The dialogs get their facts from `removal_info`, which Move can use too.

## 3. Duplicates

Measured on a real library of 27,709 files, read-only:

| Finding | What it means |
| --- | --- |
| 555 extra copies have identical audio, in 525 groups (WAV and AIFF only) | Worth folding in the list |
| In 234 of those groups the files differ in size | Compare the audio, not the whole file |
| Extra copies that are identical files take 0.5 of 52.8 GB | It's about clutter. Don't sell it as freeing space |
| Of the 361 groups of identical files, 304 are inside one pack, and 10 sets of folders cover 173 | Decide by folder, not file by file |

- **What counts** is identical audio: the same samples, rate and channels, whatever the name and tags. Near matches are what Find similar
  is for. MIDI files are left out at first.
- **In the list,** copies among the results share one row with a neutral "2 copies" mark. It opens a popover that lists where each one is.
  The row shows the copy in the folder or collection you're in; otherwise the one with a favorite, a collection or values set by hand;
  otherwise the oldest. Similar sounds folds them too, where a copy would always be the closest match.
- **Counts:** the number of results counts sounds. The sidebar's folder counts stay counts of files, to match Finder.
- **Actions on a folded row** apply to the copy it shows. The Move and Trash dialogs say so when there's another ("2 of these have a copy
  that stays in Splice › Kicks"), because that copy then takes its place in the list. Two exceptions, from the review of 2026-12-23:
  `⌘A` picks the copies behind each row too (the bar says "+ 2 copies", and dragging still takes each row once), so renaming a whole
  folder misses no file, and the Trash dialog says how many of the files are such copies; and leaving a collection takes the copies in
  that collection along, or one would take the row's place at once.
- **A setting** turns folding off. It's on by default, with a line under Good to know in the changelog.
- **The Duplicates view** is an item under Library with the number of extra copies, there only when there are any. Each section is a set of
  folders: "Kicks and All One Shots, 41 sounds in both", with Keep in: Kicks / All One Shots / Both, and the facts that would decide it ("12
  favorites are in Kicks"). It opens to the sounds themselves, to choose one by one. Copies inside one folder get a section of their own.
- **It starts on Both.** Nothing is marked until you choose, and there's no button that cleans up everything at once.
- **Cleaning up** uses step 2's Exclude and Move to Trash. The copy that stays takes over the other's favorite, tags, collections, and
  tempo and key set by hand (its own win where both have them), and the drum sounds it was picked for in MIDI previews. Undo puts all of it back.
- **Finding them** is a pass of its own at low priority: only samples that share a length, rate and channel count need their audio read. It
  doesn't need `analysis::VERSION` to change, so nobody's library is listened to again. The test took 37 seconds over USB.

## The promise

Saga said "Nothing moves" in the README, and the same thing in the Welcome screen, PRODUCT.md, CLAUDE.md's product rules and the Gumroad
page. Step 3 made that untrue, so they all changed with it. You chose:

> **Nothing moves unless you move it.** Your folders stay exactly as they are. Saga renames, moves or trashes a file only when you ask it
> to, and you can take it back.

## Not included

Picks that carry across searches, picking in the mini player or on the map, anything automatic, near duplicates, and a "clean up
everything" button.

## Building it

Each step can ship on its own.

1. **Picks.** Built 2026-12-23. Only the interface changed.
2. **Move to collection, Exclude from library, Move to Trash.** Built 2026-12-23. The real Trash took a test file on macOS
   (external drive) the same day, and Finder offers Put Back for it. Still to check: Windows.
3. **Move to folder,** and the new promise. Built 2026-12-23 (`relocate.rs`, `MoveFiles.tsx`). Still to check: a move in the real app,
   dropping on a sidebar folder there, and Windows. The Gumroad page has the new wording in its source and isn't published yet.
4. **Finding and folding duplicates.** Built 2026-12-23 (`copies.rs`, `Db::fold_copies`, `CopiesMark.tsx`). On the same real library it
   read 1,104 files and found 527 sounds with 557 extra copies, against 525 and 555 when measured by hand. The sound map still shows
   every sample. Still to check: the folded list in the real app, and Windows.
   Steps 1 to 4 were reviewed on 2026-12-23, and the five bugs found are fixed: an Undo pushed away by newer messages, `⌘A` missing the
   copies behind a row, a copy taking a removed row's place in a collection, new folders with accents on HFS+ drives (tested on a disk
   image), and one unreadable path stopping a whole batch for the Trash on Windows (tested only with a pretend Trash).
5. **The Duplicates view.** Built 2026-12-24 (`Duplicates.tsx`, `store/duplicates.ts`, `copies::by_folder`, `copies::keep`), straight away
   instead of after a mockup, as you asked. On a copy of the real library's index, the 527 sounds with 557 extra copies come to 96 groups in
   30 ms. Three groups hold 378 of the sounds; 67 are a single sound. Folders are named from where they differ ("Pack A › Stems"), and
   matching subfolders are compared as one pair. There's no preview panel in the view: each copy has a play button, and the room goes to
   the folders. Copies play as their files are, without Sync, Match key or edits, so they can be compared by ear. Before anything goes to the Trash, Saga
   checks that the kept file is really there and unchanged. A code review the same day found seven bugs, all fixed. Still to check: cleaning
   up in the real app, and Windows.
