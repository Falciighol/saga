# Saga design system, for Claude Design

Saga's own design system. It starts from Freyja's (role ramps, one themeable accent, tinted status pills, flat
surfaces with hairlines) and is retuned for Saga: a warm-paper and graphite ground, Saga's six accents with violet as
the default, 13px density, Instrument Sans with Geist Mono for values, and the recording red.

| File | What it is |
| --- | --- |
| `DESIGN.md` | The system in words: what it should feel like, color, type, sizes, components, Saga's other screens, motion and rules. |
| `tokens.css` | Every value as CSS variables (the shared ground, one pack per accent, light and dark role tokens, type, radius, sizes, motion), plus reference CSS for each component (`.sg-*`). |
| `components.html` | The main window in dark and light, the ramps, and every component in both themes. The chips at the top switch the accent (or open it with `?accent=mint`). Needs `tokens.css` and `fonts/` next to it. |
| `fonts/` | Instrument Sans and Geist Mono (variable woff2, SIL Open Font License), the same faces Saga bundles. |
| `screenshots/saga-window-{dark,light}.png` | The main window in the new system. |
| `screenshots/components.png` | The whole specimen page. |
| `screenshots/saga-current-{dark,light}.png` | Saga today, for "before" context. |

## Using it in Claude Design

1. Set up a design system and upload this folder (at least `DESIGN.md`, `tokens.css`, `components.html` and
   `screenshots/`).
2. Start a project and paste:

> Design **Saga**, a desktop sample browser for music producers, using the **Saga design system** I've attached
> (`DESIGN.md`, `tokens.css`, `components.html`, and the screenshots). `saga-window-dark.png` and
> `saga-window-light.png` show the main window in this system. `saga-current-*.png` show the app before it.
>
> Use only the tokens and recipes in `tokens.css` (the `.sg-*` classes and role variables). Don't invent colors,
> radii, alphas or font sizes. Violet is the default accent, and the design must hold up in all six. Keep `rec` for
> recording only.
>
> Keep every feature and piece of information Saga shows today. Start with the **[screen you want]** in dark mode, then
> light, then the mini player if the screen appears there.

Good next screens to ask for: the Filters panel, the Lab, the Record panel, the Editor, Settings, the Rename dialog and
the Sound map. Each has notes in `DESIGN.md` §6.

## How the colors were checked

The ramps come from a small OKLCH generator: Freyja's method, with Saga's own lightness spine and ground. Every text
and fill pairing in the role tokens was checked against WCAG AA in all six accents and both themes: 142 pairs, none
below 4.5:1. The one exception is the white stop square on the dark recording red, which is a graphic and passes 3:1.
