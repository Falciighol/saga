---
name: Saga
description: A calm, dense instrument for finding the right sound. Warm paper and graphite grounds, one accent you choose, color only where it means something, values in mono.
lineage: Built on the Freyja design system (role ramps, one themeable accent, tinted status pills, flat surfaces with hairlines), retuned for Saga.
default-accent: violet
colors:
  # Role names as the code uses them (Tailwind: bg-panel, text-text3, border-line2…). Violet accent.
  # Dark first, light in parentheses. src/lib/theme.ts computes every value.
  bg: surface-950            # the window (light: surface-100)
  chrome: surface-950        # title bar, sidebar, side panels (light: surface-50)
  panel: surface-900         # cards, menus, dialogs (light: surface-50)
  line: 'white 6%'           # dividers (light: surface-200)
  line2: 'white 10%'         # control borders (light: surface-300)
  text: surface-100          # (light: surface-900)
  text2: surface-300         # (light: surface-800)
  text3: surface-400         # (light: surface-700)
  text4: surface-500         # (light: surface-600)
  accent: brand-400          # fill, with on-accent ink (light: brand-600 with white)
  accent-ink: brand-300      # accent-colored text (light: brand-700)
  rec: '#f0444f'             # (light: #d42536) — recording only
typography:
  sans: 'Instrument Sans (variable, 400–700); user can switch in Settings › Font'
  mono: 'Geist Mono — values only'
  display: { size: 20px, line: 26px, weight: 600 }
  title: { size: 15px, line: 20px, weight: 600 }
  body: { size: 13px, line: 18px, weight: '400 / 500' }
  small: { size: 12px, line: 16px, weight: '400 / 500' }
  micro: { size: 11px, line: 14px, weight: 600, case: upper, tracking: 0.06em }
rounded: { xs: 4px, sm: 6px, md: 8px, lg: 12px, full: 9999px }
sizes: { control: 32px, control-sm: 26px, row: 44px, toolbar: 48px, sidebar: 232px }
---

# Saga design system

Saga's visual language, for designing new screens and redesigning existing ones. It starts from Freyja's system, which
supplies the structure, and is tuned to Saga: its grounds, its six accents, its density and its typeface.

- **The app is the source of truth.** Values come from `src/lib/theme.ts` (built on the ramps in `src/lib/color.ts`),
  and every component is in `src/components/ui/`. This page describes them; when it and the code disagree, the code wins.
- **`tokens.css`**: the same system as CSS variables, plus reference CSS for each component (`.sg-*`), for design tools.
  Its variable names are older than the code's; section 2 maps them.
- **`components.html`**: the main window in dark and light, the ramps, and every component in both themes. Open it in a
  browser; the chips at the top switch the accent.
- **`screenshots/`**: the main window (`saga-window-dark.png`, `saga-window-light.png`), the full specimen
  (`components.png`), and Saga as it looks today (`saga-current-*.png`).

## 1. What Saga should feel like

The user is in the middle of making a track, with their DAW open beside Saga. They're scanning hundreds of sounds by ear
and by eye, deciding in a second or two whether each one fits. Saga's job is to keep that loop fast and quiet. It shows
what the sound is (its tempo, key and length), shows what's happening (playing, selected, analyzing, recording), and
otherwise stays out of the way.

- **Color is signal.** The ground is nearly colorless. Hue appears only for what's playing, what's selected, focus, a
  value that fits the project, recording, and errors. Categories, tags and folders stay neutral.
- **Calm and dense.** It's a 13px UI with 44px two-line rows. Hairlines separate things and shadows almost never do.
  When two treatments would both work, use the quieter one.
- **Values are literal.** BPM, key, Camelot codes, lengths, sample rates, dates and shortcuts are set in mono with
  tabular figures, so columns line up and a glance reads the number.
- **Saga's guesses look different from the user's facts.** A value Saga detected carries `≈` in faint ink. A value the
  user set reads plain. Nothing hides that difference.
- **Keyboard first, mouse friendly.** Every list and menu works from the keyboard, focus is always visible, and every
  row can be dragged into a DAW.
- **Every state is designed:** hover, focus, pressed, disabled, loading, empty, offline and error.

It is **not** a SaaS dashboard (no gradient metric cards, no icon-heading-text grids) and **not** a toy (no oversized
rounding, mascots or emoji). It also isn't a skeuomorphic hardware imitation: there are no fake knobs, LEDs or brushed
metal. The Slicer's `Knob` is the one exception, because producers know how to turn one by ear. It stays flat: an arc, a
pointer and a value, with no metal, shine or shadow.

## 2. Color

### Ramps

The UI is built from **six ramps of eleven stops** (50–950), generated in OKLCH on a fixed lightness spine. A given stop
has the same lightness in every accent, so contrast never needs to be re-checked when the accent changes.

| Ramp | Carries |
| --- | --- |
| `surface` | the ground, cards, borders and every piece of text. **Shared by all accents.** |
| `brand` | the accent: playing, selection, focus, the primary action |
| `success` | fits the project key or tempo, saved, added, renamed |
| `danger` | errors, destructive actions, removed text |
| `warning` | needs a look: an unsaved take, a low-confidence value |
| `info` | analyzing, scanning, live |

Saga has two roles that aren't ramps:

- **`rec`** is recording, and only recording: the record button while armed or recording, the REC dot, a take being
  written. It is Saga's own fixed red (`#f0444f` dark, `#d42536` light) in every accent.
- **`wave`, `wave2` and `accent-wave`** are the waveform colors: unplayed, hovered, and played or playing. The canvas
  code reads them through `usePalette()`, so waveforms follow the theme like everything else. `accent-wave` is for
  waveforms only, never for a border or a control.

### The ground

The `surface` ramp is **warm paper at its light end** (hue 92°, matching Saga's current `#F2F1ED`) and **cool graphite
at its dark end** (hue 262°, matching `#0F1012`). Chroma fades to nearly zero through the middle stops, so the change of
hue never shows.

### Accents

The accent is the user's choice, from the same six Saga offers today: **Violet** (default), Blue, Mint, Lime, Amber and
Coral. Each one is a whole pack. The status hues move with it so that **no status color sits within 26° of hue of the
accent**, which keeps a selected row from reading as a status:

| Accent | Hue | What moves |
| --- | --- | --- |
| Violet | 288° | (nothing; this is the base) |
| Blue | 260° | info moves to cyan (205°) |
| Mint | 167° | success moves yellower (136°) |
| Lime | 125° | success moves bluer (158°) |
| Amber | 79° | warning moves to yellow (106°) |
| Coral | 34° | danger moves to crimson (6°) |

Base status hues: success 152°, danger 30°, warning 78°, info 232°.

### Role tokens (what components use)

| Token (Tailwind name) | Light | Dark | For | `tokens.css` name |
| --- | --- | --- | --- | --- |
| `bg` | surface-100 | surface-950 | the window behind the list | `--app-bg` |
| `chrome` | surface-50 | surface-950 | title bar, sidebar, side panels | `--chrome-bg` |
| `panel` | surface-50 | surface-900 | the list, preview, menus, dialogs, toasts | `--card-bg`, `--popover-bg` |
| `raised` / `raised2` | warm black 5% / 8% | white 4% / 8% | hover / stronger hover, wells, segment tracks | `--hover-bg`, `--hover-bg-strong` |
| `seg` | surface-50 | white 12% | the chosen segment | |
| `line` / `line2` / `line3` | surface 200 / 300 / 400 | white 6% / 10% / 16% | dividers / controls / a hovered control | `--border`, `--border-control` |
| `text` … `text4` | surface 900 · 800 · 700 · 600 | surface 100 · 300 · 400 · 500 | four ink levels | `--text` … `--text-4` |
| `accent` + `on-accent` | brand-600, white ink | brand-400, dark ink | primary button, the playing play button, switch on | `--accent-fill` |
| `accent-hover` | brand-700 | brand-300 | a hovered accent fill | |
| `accent-ink` | brand-700 | brand-300 | active nav, links, selected tab count | `--accent-text` |
| `accent-soft` | brand-500 at 12% | brand-400 at 14% | selected row, active nav, active chip, menu focus | `--accent-tint` |
| `success`, `danger`, `warning`, `info` | the role's 700 stop | the role's 300 stop | text on a tinted pill, a value that fits | `--success-fg`… |
| `success-soft` … | the role's 500 at 12% | the role's 500 at 12% | a status pill's fill | |
| `danger-fill` | danger-600 | danger-400 | a destructive button (with `on-accent` ink) | |
| `rec`, `rec-soft`, `on-rec` | `#d42536` | `#f0444f` | recording only | `--rec` |
| `key-black`, `overlay`, `shadow-pop` | | | the Lab's black keys, the modal backdrop, floating things | |

In dark mode the accent is **a luminous fill with dark ink**, as Saga has always drawn it. In light mode it's a deeper
fill with white ink. **Every text and fill pairing above passes WCAG AA (4.5:1) in all six accents, in both themes,
including faint text (`text-4`) on hovered rows.** The recording red with a white stop square is a graphic, and passes
the 3:1 rule for graphics.

**Depth is one tonal step plus hairlines.** In dark mode, the window and sidebar are surface-950 and the list and
preview cards are surface-900. Dark-mode borders and fills are white at a fixed ladder of
`0.04 · 0.06 · 0.08 · 0.10 · 0.12 · 0.16`. Don't invent another alpha: use the role.

## 3. Type

**Instrument Sans** carries everything, and Settings › Font can swap it for another bundled face. **Geist Mono** is for
values only. Hierarchy comes from weight and size, never a second display face. Fonts are bundled, and nothing loads
from the network.

| Role | Size / line | Weight | Use |
| --- | --- | --- | --- |
| Display | 20 / 26 | 600 | the Welcome screen, dialog hero titles. At most one per view. |
| Title | 15 / 20 | 600 | panel titles, the sample name in the preview, Lab and Settings sections |
| Body | 13 / 18 | 400 / 500 | the default: list rows (names at 500), controls, menus, prose |
| Small | 12 / 16 | 400 / 500 | folder paths, metadata, pills, small controls, hints, column headers |
| Micro | 11 / 14 | 600, UPPERCASE, +0.06em | sidebar group labels, kind badges (MIDI, LOOP), menu group headings. **Never a page eyebrow.** |
| Value | 12 / 16 mono, tabular | 400 / 500 | BPM, key, Camelot, length, kHz and bits, dates, counts, shortcuts |

Column headers are Small in sentence case ("Name", "BPM"), not uppercase. File extensions are in `text-4` after the name,
and folder paths are in `text-3` below it.

Interface size (`⌘+` / `⌘−`) scales everything through the root font size, so lay out in rem.

## 4. Shape, size, elevation

- **Radius:** 4px for kbd, tags and inline code; 6px for chips, segments and tooltips; **8px for every control**; **12px
  for every container** (the list, the preview, menus, dialogs, toasts, popovers); round for pills, switches and the
  play button.
- **Sizes:** controls are **32px** (small ones 26px). Inputs, selects and buttons share the height and line up in the
  toolbar and filter bar. A list row is **44px** (name plus path). The title bar is 48px. The sidebar defaults to 232px
  and can be resized.
- **Spacing:** a 4px grid. 16px gutters around the list and preview, 12px inside rows, 16px inside cards.
- **Elevation:** flat at rest. Cards (`card`: 12px radius, `line` border, `panel`) have no shadow in either theme.
  Shadows appear only on things that float (`floating`: `line2` border and `shadow-pop`): menus, popovers, toasts,
  the selection bar and dialogs. A modal backdrop is a 32% warm black (light) or 60% black (dark) with
  a 4px blur, **the only blur in the UI**.

## 5. Components

Each one is a component in `src/components/ui/` (import from `./ui`). Screens are built from these and never draw
their own button, field, toggle or dialog. A component's `className` is for layout only; a missing look becomes a prop
or a variant. The reference CSS is in `tokens.css`, and each is rendered in `components.html`.

**Buttons** (`Button`, 13/500, 8px radius, 16px icons, 6px gap; `md` 32px, `sm` 26px):
- *primary*: accent fill. **At most one per region**, usually "Drag to DAW", "Render" or "Save".
- *ghost*: `line2` border. The default for everything else.
- *subtle*: toolbar buttons with no border until hovered. When toggled on (`aria-pressed`: Loop, Reverse) they take the
  accent tint and accent ink.
- *soft*: an accent tint, for a secondary action that relates to the accent ("Use as its key").
- *danger*: the `danger-fill`, for the confirm button of a destructive dialog. Never the primary button in a region.
  Destructive menu items use danger ink instead.
- *link*: accent text that underlines on hover ("Use what Saga found", "Undo").
- `IconButton` (subtle or ghost; 32, 26 or 22px) for icon-only buttons, with the label as its tooltip. `PlayButton`
  (round; `transport` keeps it filled), `FavoriteButton` and `ValueButton` (a mono value that opens an editor: tempo,
  key, pitch) cover the rest.
- **Record**: a round button with a `line2` ring and a red dot. Armed, it gets a `rec-soft` fill and red ring.
  Recording, a solid red dot that pulses: **the only pulse in Saga.**

**Fields** (`TextInput`, `SearchField`, `Select`, or `fieldClass` for a wrapper such as the tempo box): a transparent
fill and a `line2` border that brightens on hover. On focus, the whole field wears the same 2px accent ring, 2px out,
that every button and chip gets (a wrapper wears it while its input has focus). Errors turn the border danger and show a Small message below. Search has a 14px icon at
the left and a `⌘K` kbd at the right. Rename patterns and search syntax are set in mono.

**Checkbox** (16px, accent when checked), **switch** (`Switch`: 26×16, or 22×14 small; accent track and on-accent knob
when on. `lg` is a 32px toolbar toggle with its label inside the track, beside the knob: Sync), and **segmented** (`Segmented`: two to four choices in a `raised2` track, the chosen one on `seg`. For settings
such as System / Dark / Light and for views such as list / map / Lab; parts of one list use tabs instead).
`segmentClass` gives the same look to a control that mixes segments with a field (the Record panel's threshold).

**Knob** (`Knob`): 72px, only for a row of values that are turned by ear while listening (the Slicer). The arc is accent on
`raised2`, from the bottom left or, for values that go both ways, from the top. A `line-3` arc is a part that can't be
reached, and small `text-4` marks, always there, show the stops that
scrolling goes between. Dragging also reaches what's between them. The value under it is mono and can be typed, and a link button (`LinkToggle`,
which a step's envelope has too) beside the name says whether it turns everything. The mouse never leaves the arrow keys on a knob; `Tab` does. Settings and the editor keep their sliders and fields.

**Chips** (`Chip`): 26px, 6px radius, Small. When on, they get an accent border, accent tint and accent ink. Mono chips are for
values (keys, Camelot codes, pitch steps). Active filters show as removable pills (`FilterPill`: `BPM 120–128 ×`). Tags are `Tag` (neutral, removable,
or struck through when excluded); `Badge` and `Pill` carry kinds and statuses. A `Badge` with an `onClick` opens more about what it
says, and gets a `line-3` ring on hover. It's for the mouse only, so the same thing has to be in a menu or on a button too. The
copies mark (`CopiesMark`: "2 copies", or "×2" where the list is narrow) is the one that does. It's neutral: a copy isn't a problem.

**Choice** (`Choice`): things to choose between side by side, when each needs more than a word (the folders and copies in
Duplicates). 8px radius, `line-2` border. The chosen one gets the accent border, tint and ink and a 16px check; the others then step back
to `text-3`. `md` has a name with facts under it, `sm` is a 32px line. Pressing the chosen one again takes the choice back. `lead`
puts a button of its own at the start (play this copy). For a word or two, use segmented.

**Tabs** (`Tabs`; the type bar: All, One-shots, Loops, MIDI): text with a mono count. The active tab gets a 2px accent
underline, full ink, and an accent count.

**Sidebar:** Micro group labels (`SectionLabel`: LIBRARY, COLLECTIONS, FOLDERS). Items are `NavItem`s: 30px rows with
16px icons and mono counts at the right. The active item gets the accent tint and accent ink. Folders open with an
`ExpandArrow` (a 12px chevron that turns) and indent 14px per level. The same rows make the Lab's tool rail, scale list
and presets. Collection dots keep the user's chosen color, because they're data. The footer shows scan progress: a
Small line, a 2px accent bar and a Small "Watching 3 folders" line, above a hairline.

**Sample list:** one 12px card with hairline row dividers.
- Rows show a play button, a favorite star, the name and path, a waveform, category, BPM, key, length and tags.
- *Selected* rows get the accent tint plus an inset 1px accent ring. *Keyboard-focused* rows get only a lighter ring.
- *Picked* rows get the accent tint and a 12px accent-ink check in the left margin. While anything is picked, the tint means
  "picked" and the selected row (the one you're hearing) keeps only its ring. The selection bar floats at the foot of the list
  from the first pick, and the list leaves room under its last row. Actions that take samples out of the list sit behind its
  ⋯ button, never beside Drag.
- The *playing* row's play button fills with the accent, and its waveform's played part draws in `accent-wave`.
- Favorite stars are accent when on and faint when off.
- Tags are neutral and normal case. Kind badges (MIDI) are Micro.
- A sample on an offline drive dims to `text-3` and shows a neutral "Drive offline" pill in place of its waveform.

**Preview panel:** a card with the name, the path and format (Small, text-3), and actions on the right (Find similar,
Edit and Collect as ghost, then the drag tile). Below them sits the waveform with a 1px playhead in `text`, then the
transport: a filled play button, Play from the start (hidden at the start, with its place kept), Loop, Play next and
Reverse as subtle toggles, the pitch stepper, the key and tempo as values, Match key as a switch, and the clock in mono.

**Volume** sits in the title bar, since it sets how loud every view plays: an 80px slider beside its icon, or an icon button
that opens the slider below it in a window under 1200px and in the mini player.

**Status** is a tinted pill: the role's 500 stop at 12%, the role's ink, a 12px icon, and Small text.

| Saga state | Treatment |
| --- | --- |
| Analyzing, scanning | `info` pill with a spinning loader, or the accent progress bar in the sidebar |
| Fits the project key or tempo | the value itself in `success` ink (no pill in the list), or a "Fits Am" pill in the preview |
| Detected, not confirmed | `≈` before the value, in `text-4` |
| Drive offline | a `neutral` pill |
| Needs a look (unsaved take, low confidence) | `warning` pill |
| Couldn't read or render | `danger` pill, semibold |
| Recording | `rec` pill with a pulsing dot |

**Menus:** 12px radius, 4px inset, 30px items with 16px icons. The focused item gets the accent tint. Shortcuts sit at
the right in mono `text-4`. Destructive items come last in danger ink, below a divider. Group headings are Micro.

**Tooltips:** the system's own (`title`), with the shortcut in the label: "Loop (L)". Cut-off text gets one
automatically.

**Toasts:** floating at the bottom center of the view beside the sidebar, above whatever sits at its foot (the preview, the
selection bar, the editor's transport), with a 16px status icon (an error also gets a danger
ring), a short message ("Updated 12 samples", "Couldn't render: the file
moved") and an optional Undo link.

**Dialogs** (`Modal`, `ModalHeader`, `ModalFooter`): a 12px `panel` over the backdrop, a Title heading, a `text-3`
body, and actions at the bottom right: subtle to cancel, then primary or danger. Escape and a click outside close it. Destructive copy names the outcome ("Move to Trash") and the way back ("You can put them back
from the Trash"). File names in a heading break anywhere, since they're one long word. A dialog that picks one thing out of many (Move to
folder) is a `SearchField` over a list of `NavItem`s: the keyboard stays in the field, typing chooses the closest match, and what can't be
chosen stays listed, dimmed, with the reason beside it.

**Mini player:** the window shrunk to about 400px: the same search, kind toggle, filter pills, list rows and transport,
with a small drag tile. It uses the same components with no extra chrome.

**Empty states** (`EmptyState`): a 32px faint icon, a Title, one `text-3` line, and keyboard hints in `Kbd`. A dashed
well is only for a drop target (Welcome, the Lab's sample slot).

**Loading** (`Loading`): a 14px spinner in accent ink beside what's being waited for ("Loading samples…"). It fades in after 250ms,
so quick loads don't flash. `panel` fills an empty list, `line` sits where a short list or a dialog starts, and `floating` goes over
old results that stay until the new ones are in (the Sound map, Similar sounds). A button names its work instead ("Saving…") and is
disabled meanwhile; `Spinner` takes the place of its icon if it has one. Never leave a view blank while it waits, and never leave a
spinner turning after a failure: say what went wrong in an `EmptyState`, with Try again.

## 6. Other Saga screens

- **Filters panel:** a floating card. Histogram bars are neutral, with the selected range in accent. Slider thumbs are
  `panel` with an accent ring. In the Camelot key wheel, the selected key is accent,
  compatible keys get a success tint, and the rest are neutral.
- **Sound map:** points are colored by category, the one place hue shows data; the legend can isolate one. The hovered
  point grows, the selected point gets a ring, and the playing point pops once. The map's controls are floating cards.
- **Lab:** two side panels around a stage. Keys are white and `--key-black`, in-scale notes are accent-tinted, and the
  root is solid accent. Chords and progression steps are chips. Section heads are Title, never uppercase.
- **Record panel:** a side panel on `chrome`. The live waveform is `accent-wave` while armed and `rec` while recording.
  Takes are a list with their own play buttons; moving one to the Trash is a danger menu item with Undo.
- **Editor:** region handles are accent and fades are `text-3` lines. Render is primary. A part that's cut out is a faint
  waveform under hatching, and a silenced one a faint waveform with a `text-3` line through it, each with its icon; the
  selected one takes the accent tint and handles. `WaveRanges` draws them, over any waveform.
- **Slicer:** accent is the selected step everywhere at once: its cell on the waveform, its thread, its pad and its knobs. The
  parts other steps play are `wave-2`, and what nobody plays is `wave`. A thread to another cell is `text-3`, to the step's own
  `line-3`, and dashed when the step is muted or taken out. A muted pad has the editor's line through it, and one taken out
  has its hatching. The step that's playing has its thread and number in accent, a 3px accent line along the bottom of its pad, a
  `text` ring on the strip and a 2px `text` playhead. The step display is the cell's own spectrum: `accent-wave` lows to lighter
  `accent-ink` highs, `wave-2` where it isn't heard. Under it a 6px `raised-2` strip is the step in time, with an accent block
  for each grain (`wave-2` when the step is silent). It moves only when a knob does or while its step plays, and has no tint
  behind it. Switched to Envelope, the display is the step in time: a 2px accent line over an `accent-soft` fill, with 10px accent
  points that are ringed in `bg` and can be pressed 24px wide. Behind it the waveform is `accent-wave`, turned down by a Volume envelope in front of what
  it would be in `wave`. The line and points are `text-3` while they do nothing or the step is silent. `ShapeIcon` draws a shape on pads,
  in the preset menu and on its button. Play is the Lab's: one primary button that becomes Stop, with the Record panel's round button beside it. Render is
  `soft`, so the footer has one primary. Takes open in a `passive` popover above their button, by themselves when one lands.
- **Rename:** token chips, then a before and after list. Added text gets a success tint. Removed text gets a danger tint
  and a strikethrough.
- **Settings:** one scrolling dialog. Sections have Micro heads (`SectionLabel`), and each setting is a `Row`: its name
  and a `text-3` hint, with the control at the right. Shortcuts are listed with `Kbd`.
- **What's new:** a `Notice` (a floating card at the top right) with a sparkle icon in accent, a Small summary, and
  "Later" (subtle) next to "See what's new" (primary). The dialog lists releases that open with a turning chevron.
- **Slow drive:** a `Notice` with a drive icon, once for each drive, after the restart and What's new cards (they share the spot).
  It names the drive and the library folders on it. From then on each slow drive is a `link` button under the scan's progress in the
  sidebar, until nothing on it is waiting. Its dialog is three numbered steps; the second one holds the folders, each with
  "Change location…", which turns into a check and "New place set".

## 7. Motion

- Hover and press: 150ms on `cubic-bezier(0.4, 0, 0.2, 1)`. Popovers and toggles: 200ms.
- Content in: fade and rise 8px over 200ms, with lists staggering by 40ms. Dialogs scale in from 0.95 on a gentle
  spring (300/25), and controls use a snap spring (500/30).
- A status change pops (scale 0.8 to 1).
- **Things that move while nothing is happening:** only a spinner while Saga works, the playhead, and the recording pulse.
- `prefers-reduced-motion` turns it all off.

## 8. Icons

**Lucide**, with a 2px stroke. Sizes are 12px in pills and chips, 14px in fields and small buttons, 16px in buttons, nav
and menus, and 32px in empty states. Icons take their context's ink. The only accent-colored icons are the active nav
item's, the logo, and a favorite star that's on. No emoji.

## 9. Do and don't

**Do**
- Keep the ground nearly colorless, and treat dark and light as equals.
- Route every accent color through the `brand` ramp, so all six accents work.
- Put values in mono, and mark detected values with `≈`.
- Line up controls at 32px in the toolbar and filter bar.
- Design every state, including offline and analyzing.

**Don't**
- Color categories, tags or folders (collection dots are the user's own color, so they're the exception).
- Use `rec` for anything but recording, or pulse anything but recording.
- Put shadows on cards, or blur anything but a modal backdrop.
- Add a second display face, or use mono for words.
- Invent a new alpha, radius or font size, or round anything beyond 12px.
- Build a control inside a screen. Add it to `src/components/ui/` and use it there.
- Put two primary buttons in one region, or make a destructive action the primary one.
