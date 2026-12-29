// What the manual says. Each page is one sheet: an id for links, a title, an introduction, a body made with layout.mjs, and the
// words it's listed under in the index. The first half of the chapters is here, the rest in pages-tools.mjs and pages-reference.mjs.

import { bullets, careful, cols, fig, h, link, note, p, steps, table, tip, tour } from './layout.mjs'
import { reference } from './pages-reference.mjs'
import { tools } from './pages-tools.mjs'

const LOGO =
  '<svg viewBox="174 174.5 731 731" fill="#9d91f1"><path d="M843 431.47C843 414.228 856.879 400.25 874 400.25C891.121 400.25 905 414.228 905 431.47L905 735.03C905 752.272 891.121 766.25 874 766.25C856.879 766.25 843 752.272 843 735.03L843 431.47Z"/><path d="M731 320.523C731 303.251 745.103 289.25 762.5 289.25C779.897 289.25 794 303.251 794 320.523L794 843.977C794 861.249 779.897 875.25 762.5 875.25C745.103 875.25 731 861.249 731 843.977L731 320.523Z"/><path d="M619 520.646C619 507.173 633.103 496.25 650.5 496.25C667.897 496.25 682 507.173 682 520.646L682 757.854C682 771.327 667.897 782.25 650.5 782.25C633.103 782.25 619 771.327 619 757.854L619 520.646Z"/><path d="M509 548.218C509 540.332 513.98 518.25 539.5 518.25C565.02 518.25 570 540.332 570 548.218L570 861.047C570 873.444 561.908 887.25 539.5 887.25C517.092 887.25 509 874.071 509 861.047L509 548.218Z"/><path d="M397 519.646C397 506.173 411.103 495.25 428.5 495.25C445.897 495.25 460 506.173 460 519.646L460 756.854C460 770.327 445.897 781.25 428.5 781.25C411.103 781.25 397 770.327 397 756.854L397 519.646Z"/><path d="M285 321.523C285 304.251 299.103 290.25 316.5 290.25C333.897 290.25 348 304.251 348 321.523L348 844.977C348 862.249 333.897 876.25 316.5 876.25C299.103 876.25 285 862.249 285 844.977L285 321.523Z"/><path d="M174 432.385C174 415.19 187.879 401.25 205 401.25C222.121 401.25 236 415.19 236 432.385L236 735.115C236 752.31 222.121 766.25 205 766.25C187.879 766.25 174 752.31 174 735.115L174 432.385Z"/><path d="M632 335C632 284.19 590.81 243 540 243C489.19 243 448 284.19 448 335C448 385.81 489.19 427 540 427V477C461.576 477 398 413.424 398 335C398 256.576 461.576 193 540 193C618.424 193 682 256.576 682 335C682 413.424 618.424 477 540 477V427C590.81 427 632 385.81 632 335Z"/></svg>'

export const cover = () => `<section class="page cover">
  <div class="mark">${LOGO}</div>
  <p class="title">Saga manual</p>
  <p>Find samples, hear them in your track’s tempo and key, and drag them into your DAW.</p>
  <img src="shots/window.png" alt="Saga’s main window">
  <small>For macOS and Windows. Written for version 1.1.0 and the update after it, December 2026.</small>
</section>`

const goal = (words, id) =>
  `<a href="#${id}">${words}${link(id)
    .replace(/<a[^>]*>/, '<span>')
    .replace('</a>', '</span>')}</a>`

export const about = {
  id: 'about',
  title: 'How to use this manual',
  lead: 'Every page covers one thing, and stands on its own. Read the first chapter, then jump to what you need.',
  index: ['Bookmarks', '≈, estimated values'],
  body: () =>
    cols(
      [118, null],
      h('Find your way') +
        bullets(
          'The **numbers on the right edge** of every page are the chapters. Click one to go there.',
          'The **links at the foot** go to the contents, the shortcuts, the button guide and the index.',
          'Every “page 12” is a **link**, and your PDF reader’s bookmarks list every page.',
          'Not sure what a button is called? Look it up in the <<buttons|button guide>>.'
        ) +
        h('What the pictures show') +
        p(
          'Numbers on a picture match the numbered notes beside it. The pictures were taken on Windows with the dark theme and a made-up library. On a Mac, the window buttons are at the top left and everything else is in the same place.'
        ) +
        h('Versions') +
        p(
          'This manual describes Saga 1.1.0 and the update that follows it. In 1.1.0 you won’t see these yet: step envelopes and scrolling to turn a knob in the Slicer, the Play from the start button, the slow drive note, **Change location…** for library folders, and the question before you remove one.'
        ),
      h('Keys and signs') +
        table(
          ['You see', 'It means'],
          [
            ['[[Mod K]]', 'Hold Ctrl on Windows, or ⌘ on a Mac, and press K.'],
            ['[[Alt ←]]', 'Hold Alt on Windows, or ⌥ on a Mac.'],
            ['[[⇧ R]]', 'Hold Shift and press R. In Saga, Shift is written ⇧.'],
            ['[[⌫]]', 'Backspace on Windows, delete on a Mac. The Del key does the same.'],
            ['Settings › Playback', 'Open Settings, then find Playback.'],
            ['**Rename…**', 'The dots mean Saga asks you something before it does anything.'],
            ['≈', 'Saga worked this value out by listening. Check it by ear.']
          ],
          [36]
        ) +
        tip('Point at any button in Saga and wait a moment. It tells you its name and its shortcut.')
    )
}

const start = {
  title: 'Get started',
  pages: [
    {
      id: 'what',
      title: 'What Saga does',
      lead: 'Saga works out the tempo, key and type of every sound in your sample folders. You search them, hear them in time with your track, and drag them into your DAW.',
      index: ['Privacy'],
      body: () =>
        cols(
          [152, null],
          h('What do you want to do?') +
            `<div class="goals">${[
              goal('Add my sample folders', 'add'),
              goal('Search for a sound', 'search'),
              goal('Filter by tempo, key or length', 'filters'),
              goal('Hear loops at my track’s tempo', 'tempo'),
              goal('Hear samples in my track’s key', 'key'),
              goal('Drag samples into my DAW', 'drag'),
              goal('Fix a wrong tempo or key', 'detect'),
              goal('Collect sounds for a project', 'favorites'),
              goal('Rename a messy folder', 'rename'),
              goal('Clean up duplicates', 'duplicates'),
              goal('Trim, cut or fade a sample', 'editor'),
              goal('Chop a loop into a new one', 'slicer'),
              goal('Find sounds like this one', 'similar'),
              goal('Sketch a chord progression', 'progressions'),
              goal('Tune an 808 to my key', 'tuning'),
              goal('Play MIDI files on my synths', 'midi-out'),
              goal('Record a browser tab or a synth', 'record'),
              goal('Keep Saga on top of my DAW', 'mini')
            ].join('')}</div>`,
          h('What you can count on') +
            bullets(
              '**Your files stay as they are.** Edits never touch the original. Saga renames, moves or trashes a file only when you ask, and shows an Undo each time.',
              '**Nothing is deleted for good.** What you remove goes to your computer’s Trash or Recycle Bin.',
              '**It’s private.** Saga listens to your samples on your computer. The only thing it fetches from the internet is the update check, and you can turn that off.',
              '**It stays out of your DAW’s way.** Analysis runs in the background at low priority, and Saga lets go of your audio device when it’s quiet.'
            ) +
            note(
              'The first scan listens to every sample once, which takes a few minutes for a big library. You can search and play while it works.'
            )
        )
    },
    {
      id: 'install',
      title: 'Install Saga',
      lead: 'Get the latest version from <a href="https://github.com/Falciighol/saga/releases/latest"><b>github.com/Falciighol/saga/releases/latest</b></a>. It’s free, also for music you release or sell.',
      index: ['Installing', 'Updates', 'What’s new'],
      body: () =>
        cols(
          [80, 80, null],
          h('On a Mac') +
            steps(
              'Download the file that ends in ~.dmg~. It runs on Apple Silicon and Intel.',
              'Open it and drag **Saga** into Applications.',
              'Open Saga from Applications.'
            ) +
            note(
              'Recording one app, or everything you hear, needs macOS 14.2 or later. macOS asks for permission once, the first time you use it.'
            ),
          h('On Windows') +
            steps(
              'Download the file that ends in ~-setup.exe~.',
              'Run it. Windows may warn about an unknown publisher: choose **More info**, then **Run anyway**.',
              'Open Saga from the Start menu.'
            ) +
            note('Recording one app, or everything you hear, needs Windows 10 version 2004 or later.'),
          h('Updates') +
            p(
              'Saga looks for a new version when it starts and twice a day. It downloads in the background and installs when you restart Saga. Afterwards, a small note says what changed.'
            ) +
            bullets(
              '**Settings › Updates › Check for updates** looks right away.',
              '**Open**, next to What’s new, lists what changed in every version.',
              'Turn off **Check automatically** to keep Saga off the internet.'
            )
        )
    },
    {
      id: 'add',
      title: 'Add your samples',
      lead: 'Saga reads your samples where they are. Nothing is copied or moved.',
      index: ['Adding folders', 'Formats Saga reads', 'Welcome screen', 'Scanning'],
      body: () =>
        cols(
          [98, null],
          steps(
            'Open Saga. With an empty library you see the welcome screen.',
            'Click **Choose folders…**, or drop folders or whole drives on the window. Saga also lists sample folders it found on your computer, so you can add them with a click.',
            'Untick any folders inside that you’d rather leave out, then click **Add folder**.',
            'Start browsing. The foot of the sidebar shows how far Saga has listened.'
          ) +
            p('To add more later, use **Add folder…** in the sidebar, or drop a folder on the window.') +
            h('After that, it keeps itself up to date') +
            p(
              'Saga watches your folders, so new packs appear on their own. When you unplug a drive, its samples keep their favorites and tags and wait until it’s back.'
            ) +
            note('Saga reads WAV, AIFF, FLAC, MP3, OGG, M4A and CAF audio, and MIDI files.') +
            tip(
              'Leaving out the same kind of folder in every pack? Add its name under Settings › Library folders › **Leave out folders named**. ~Vocal*~ leaves out Vocals and Vocal Stems too.'
            ),
          fig('welcome', { w: 128, cap: 'The welcome screen.' }) +
            fig('add-folder', { w: 100, cap: 'Untick the folders inside that you don’t want.' })
        )
    },
    {
      id: 'quick',
      title: 'Your first five minutes',
      lead: 'From an open project in your DAW to a loop on its timeline.',
      index: ['Quick start'],
      body: () =>
        cols(
          [122, null],
          steps(
            '**Set your tempo.** Type your project’s tempo in the title bar, or click **Tap** in time with your track. The tempo shows from the third tap.',
            '**Set your key.** Open the key button next to it and click your key on the wheel. Skip this if you don’t know it yet.',
            '**Turn on Sync.** Loops now play at your tempo.',
            '**Look for something.** Press [[Mod K]] and type a word or two, like ~dusty kick~. Or click a type, such as **Loops**, and a category, such as **Bass**.',
            '**Listen.** Press [[↓]] to go down the list. Each sample plays as you reach it. [[Space]] pauses and [[F]] marks a favorite.',
            '**Match the key.** In the preview, turn on **Match**, or press [[K]]. Samples with a key now play in yours.',
            '**Drag it over.** Drag the row, or the **Drag to DAW** tile, onto a track. You get exactly what you heard.'
          ) + tip('Keep Saga beside your DAW: the mini player is a narrow window that stays on top. See <<mini>>.'),
          fig('project-controls', { w: 106, cap: 'Steps 1 to 3: tempo, Tap, key and Sync, in the title bar.' }) +
            fig('playbar', { w: 122, cap: 'Step 6: Match sits at the end of this row in the preview.' }) +
            fig('drag-tile', { w: 48, cap: 'Step 7: it says what you’ll get.' }) +
            h('Next') +
            bullets(
              'More ways to search: <<syntax>>.',
              'What “fits” and “+2 st” mean in the Key column: <<key>>.',
              'Every shortcut: <<keys>>.'
            )
        )
    },
    {
      id: 'window',
      title: 'The main window',
      lead: 'This is the list view, where you’ll spend most of your time.',
      index: ['Main window'],
      body: () => {
        const x = tour(
          'window',
          {
            w: 185,
            boxed: ['sidebar', 'list', 'preview'],
            at: {
              search: 't',
              project: 't',
              record: 't',
              mini: 't',
              settings: 't',
              sidebar: 'lt',
              types: 'l',
              filters: 'l',
              views: 't',
              list: 'lt',
              preview: 'lt',
              drag: 't',
              status: 'l'
            }
          },
          [
            ['search', 'Search.', 'By name, folder, category or tag. <<search>>'],
            ['project', 'Project tempo, key and Sync', 'make samples fit your track. <<project>>'],
            ['record', 'Record', 'a mic, an app or the whole computer. <<record>>'],
            ['mini', 'Mini player.', 'A small window beside your DAW. <<mini>>'],
            ['settings', 'Settings.', '<<settings>>'],
            ['sidebar', 'Sidebar.', 'Your library, collections and folders. <<sidebar>>'],
            ['types', 'Types and categories', 'narrow the list with a click. <<types>>'],
            ['filters', 'Filters.', 'Tempo, key, length and more. <<filters>>'],
            ['views', 'Views.', 'List, sound map, Lab and Slicer. <<titlebar>>'],
            ['list', 'Sample list.', 'Click a row to hear it. <<list>>'],
            ['preview', 'Preview.', 'The sample you’re hearing. <<preview>>'],
            ['drag', 'Drag to DAW.', 'Drag this onto a track. <<drag>>'],
            ['status', 'Status.', 'What Saga is listening to or watching.']
          ]
        )
        return cols([64, null], x.legend, x.fig)
      }
    },
    {
      id: 'titlebar',
      title: 'The title bar and the four views',
      lead: 'The title bar stays the same wherever you are. The view buttons change what’s below it.',
      index: ['Volume', 'Views', 'Title bar'],
      body: () => {
        const x = tour(
          'titlebar',
          { w: 252, at: { search: 'b', tempo: 'b', tap: 'b', key: 'b', sync: 'b', volume: 'b', record: 'b', mini: 'b', settings: 'b' } },
          [
            ['search', 'Search samples.', '[[Mod K]] or [[/]] puts the cursor here.'],
            ['tempo', 'Project tempo,', '30 to 300 BPM. With the cursor in it, [[↑]] [[↓]] change it by 1, with [[⇧]] by 10.'],
            ['tap', 'Tap', 'in time to set the tempo, or press [[T]]. The dots count the beats.'],
            ['key', 'Project key.', 'Opens the key wheel.'],
            ['sync', 'Sync', 'plays loops at the project tempo. [[S]]'],
            ['volume', 'Volume', 'of everything Saga plays.'],
            ['record', 'Record', 'opens the Record panel. [[R]]'],
            ['mini', 'Mini player', 'shrinks Saga to a small window.'],
            ['settings', 'Settings.', '[[Mod ,]]']
          ],
          { n: 3 }
        )
        return (
          x.fig +
          `<div style="margin-top:7mm">${x.legend}</div>` +
          cols(
            [46, null],
            fig('views', { w: 46, cap: 'The view buttons.' }),
            table(
              ['View', 'Key', 'What it’s for', 'More'],
              [
                ['::list:: List', '[[M]] from the map', 'Search, filter and hear your samples.', '<<list>>'],
                ['::map:: Sound map', '[[M]]', 'See your library as a map, with similar sounds close together.', '<<map>>'],
                ['::lab:: Lab', '[[H]]', 'Scales, chords, key finding and tempo sums.', '<<scales>>'],
                ['::slicer:: Slicer', '[[C]]', 'Cut a sample into cells and play them as a new pattern.', '<<slicer>>']
              ],
              [32, 34, 96]
            ) +
              p(
                'Press the same key again to go back to the list. The editor isn’t a view of its own: [[E]] opens the selected sample in it, over the list. <<editor>>'
              )
          )
        )
      }
    }
  ]
}

const browse = {
  title: 'Browse your library',
  pages: [
    {
      id: 'sidebar',
      title: 'The sidebar',
      lead: 'Click anything in the sidebar to list what’s in it. Your search and filters then work inside it.',
      index: ['Sidebar', 'Recently added', 'Recently played', 'Folders'],
      body: () => {
        const x = tour('sidebar', { w: 44, at: { library: 'rt', collections: 'rt', folders: 'rt', add: 'r', status: 'rt', edge: 'r' } }, [
          [
            'library',
            'Library.',
            'Everything, your favorites, what you played or added lately, and **Duplicates**, once Saga has found some.'
          ],
          ['collections', 'Collections', 'you made. Drop samples on one to add them. **New collection…** starts another.'],
          ['folders', 'Folders', 'in your library. Click the arrow to open one, or the name to list everything in it.'],
          ['add', 'Add folder…', 'adds a folder or a drive.'],
          ['status', 'Status.', 'How many samples Saga has listened to, and what it’s doing.'],
          ['edge', 'Edge.', 'Drag it to make the sidebar wider. Double-click to put it back.']
        ])
        return cols(
          [50, 82, null],
          x.fig,
          x.legend,
          h('Right-click for more') +
            table(
              ['Right-click', 'You can'],
              [
                [
                  'A library folder',
                  'rescan it, show it on your computer, change its location, bring back what you left out of it, or remove it from Saga'
                ],
                ['A folder inside it', 'show it on your computer, close its subfolders, or **Exclude from library**'],
                ['A collection', 'rename it, give it another color, or delete it']
              ],
              [32]
            ) +
            h('Handy') +
            bullets(
              '[[Alt click]] a folder’s arrow to open or close it with every folder inside closed. The button next to **Folders** closes them all.',
              'Drop samples from the list on a folder to move the files there. Saga asks first. <<move>>'
            )
        )
      }
    },
    {
      id: 'list',
      title: 'The sample list',
      lead: 'Each row is one sound. Click it to hear it, or use [[↑]] [[↓]].'.replace(/\[\[(.)\]\]/g, '<kbd>$1</kbd>'),
      index: ['Copies mark', 'Sample list'],
      body: () => {
        const x = tour(
          'list',
          {
            w: 258,
            at: {
              play: 'l',
              star: 't',
              name: 't',
              copies: 'r',
              wave: 't',
              bpm: 't',
              key: 'r',
              created: 't',
              tags: 'r',
              columns: 't',
              drag: 'r'
            }
          },
          [
            ['play', 'Play', 'or pause this sample.'],
            ['star', 'Favorite.', 'Point at a row to see its star.'],
            ['name', 'Name,', 'with the pack and folder it’s in below.'],
            ['copies', 'Copies.', 'You have this sound more than once. Click to see where. <<duplicates>>'],
            ['wave', 'Waveform.', 'It fills as the sample plays. MIDI files show their notes.'],
            ['bpm', 'Column titles.', 'Click one to sort, and again to turn the order around.'],
            ['key', 'Key fit.', 'How the sample’s key goes with your project key. <<key>>'],
            ['created', 'Created:', 'when the file was made. Newest first when you sort.'],
            ['tags', 'Tags', 'from folder names, and your own.'],
            ['columns', 'Choose columns.', '<<columns>>'],
            ['drag', 'Grip.', 'You can drag the row from anywhere, into your DAW, a collection or a folder.']
          ],
          { n: 4 }
        )
        return (
          x.fig +
          `<div style="margin-top:5mm">${x.legend}</div>` +
          cols(
            [null, null],
            tip('Right-click a row for everything you can do with it. <<sample-menu>>'),
            note('A tempo or key with ≈ was worked out from the sound. Without it, it came from the file’s name, its loop data, or you.')
          )
        )
      }
    },
    {
      id: 'columns',
      title: 'Sort and choose columns',
      lead: 'Put the list in the order you need, and show only what you look at.',
      index: ['Columns', 'Sorting', 'Shuffle', 'Loudness'],
      body: () =>
        cols(
          [104, 58, null],
          h('Sort') +
            bullets(
              'Click a **column title** to sort by it. Click again to turn the order around.',
              'The **Sort** menu has a few more, such as Recently played. **Best match** puts what fits your search best on top.',
              '**Key (Camelot)** puts keys that mix well next to each other.',
              '**Fit to the key** works once you’ve filtered by a key. The closest fits come first.',
              '::shuffle:: shuffles the results. Click again for another order. Good for finding things you’d forgotten.'
            ) +
            h('Columns') +
            bullets(
              'Click ::columns:: at the end of the titles, or right-click them, to show or hide columns.',
              'Drag a title to move its column.',
              '**Reset columns** puts them back as they were.',
              'When they don’t all fit, the list scrolls sideways, so names always keep their room.'
            ) +
            h('Listen through a folder') +
            p('Sort by **Length** and turn on **Play next** ::next:: in the preview. Saga plays the whole list, one sample after another.'),
          fig('sort-menu', { w: 58, flat: true, cap: 'The Sort menu.' }),
          fig('columns-menu', { w: 46, flat: true, cap: 'The columns menu. A tick means it’s showing.' })
        )
    },
    {
      id: 'search',
      title: 'Search',
      lead: 'Type any words. Saga looks in file names, folders, categories and tags as you type.',
      index: ['Search'],
      body: () =>
        fig('search', { w: 238, cap: 'A search for two words. The types and categories only count what matches.' }) +
        cols(
          [null, null, null],
          h('Start') +
            bullets(
              '[[Mod K]], [[Mod F]] or [[/]] from anywhere.',
              'Words can be in any order: ~reese nightdrive~ finds the same.',
              'A search works inside the folder or collection you’re in. Click **All samples** to search everything.'
            ),
          h('Listen without leaving the box') +
            bullets(
              '[[↑]] [[↓]] go through the results.',
              '[[Enter]] plays from the start.',
              '[[Mod Enter]] picks the sample you’re hearing.',
              '[[Esc]] clears the search.'
            ),
          h('Be exact') +
            p('Fields such as ~bpm:120-128~ narrow a search down. They’re on the next page.') +
            tip('Set up filters with the mouse, and Saga writes the same thing as a search you can copy. <<filters>>')
        )
    },
    {
      id: 'syntax',
      title: 'Search with fields',
      lead: 'Mix fields and words in any order. Put a minus in front of a word or a tag to leave it out.',
      index: ['Search fields', 'Excluding words', 'Camelot'],
      body: () =>
        cols(
          [162, null],
          table(
            ['Type', 'To find', 'Also'],
            [
              ['~dusty kick~', 'both words, in the name, folder or tags', ''],
              ['~-dirty~', 'everything without that word', ''],
              ['~bpm:120-128~', 'a range of tempos', '~bpm:124~ ~bpm:>140~'],
              ['~key:Am~', 'exactly A minor', '~key:8A~ (Camelot)'],
              ['~key:Am+~', 'A minor and the keys that go with it', ''],
              ['~is:loop~', 'only loops', '~is:oneshot~ ~is:midi~ ~is:fav~ ~is:mono~'],
              ['~cat:kick~', 'a category', '~cat:chords~ for MIDI chords'],
              ['~tag:warm~', 'a tag', '~-tag:808~ to leave it out'],
              ['~len:<2s~', 'a length', '~len:1-4s~ ~len:>500ms~'],
              ['~ext:wav~', 'a file format', '']
            ],
            [34, 66]
          ),
          fig('search-syntax', { w: 76 }) +
            h('Put together') +
            table(
              ['Search', 'What you get'],
              [
                ['~kick -909 len:<1s~', 'short kicks that aren’t from a 909'],
                ['~is:loop bpm:120-128 key:Am+~', 'loops for a house track in A minor'],
                ['~is:fav cat:vocal~', 'your favorite vocals'],
                ['~rain is:mono ext:wav~', 'mono WAV recordings of rain']
              ],
              [40]
            )
        )
    },
    {
      id: 'types',
      title: 'Types and categories',
      lead: 'Two rows above the list narrow it down with a click.',
      index: ['Categories', 'One-shots', 'Loops', 'Clear filters'],
      body: () => {
        const x = tour(
          'types',
          { w: 258, at: { types: 't', categories: 't', filters: 'b', sort: 'b', views: 'b' } },
          [
            [
              'types',
              'Types.',
              '**One-shots** play once, **Loops** repeat. **MIDI** files have a list of their own, so they never mix with your samples.'
            ],
            [
              'categories',
              'Categories.',
              'What each sound is. Click one, or [[Mod click]] several to see them together, as here. Only the ones in this list show.'
            ],
            ['filters', 'Filters.', 'Tempo, key, length and more. [[Mod ⇧ F]]'],
            ['sort', 'Results, Sort and Shuffle.', 'How many samples match, and in what order. <<columns>>'],
            ['views', 'Views.', 'List, sound map, Lab and Slicer. <<titlebar>>']
          ],
          { n: 3 }
        )
        return (
          x.fig +
          `<div style="margin-top:5mm">${x.legend}</div>` +
          h('Filters you’ve set') +
          fig('filter-chips', {
            w: 226,
            cap: 'Each filter becomes a chip. Click a chip to change it, its × to remove it, or **Clear filters** to start over.'
          }) +
          note(
            'Categories come from names and folders first, then from the sound. A sample in the wrong one still turns up in a search for its name.'
          )
        )
      }
    },
    {
      id: 'filters',
      title: 'Filters',
      lead: 'Click <b>Filters</b> to open the panel. The list behind it updates as you go.',
      index: ['Filters', 'Half and double time', 'Key wheel', 'Date created', 'Length'],
      body: () => {
        const x = tour(
          'filters',
          {
            w: 150,
            at: { tempo: 'l', presets: 'l', length: 'l', audio: 'l', key: 'l', compatible: 'l', tags: 'l', date: 'l', search: 'l' }
          },
          [
            ['tempo', 'Tempo.', 'The bars show where your samples are. Drag the ends to pick a range.'],
            ['presets', 'Presets', 'for common styles. Below them, **half and double time** also finds 64 BPM loops for a 128 BPM track.'],
            ['length', 'Length,', 'from short hits to long loops.'],
            ['audio', 'Audio.', 'Mono or stereo, file format and sample rate.'],
            ['key', 'Key wheel.', 'Click a key: major keys are outside, minor keys inside. Green keys go well with it.'],
            [
              'compatible',
              'Which keys count.',
              'Include compatible keys, keep sounds without a key such as drums, and take one-shots whose note is in the scale.'
            ],
            ['tags', 'Tags.', 'Type one or click a common one. Type a minus in front, or [[Alt click]] a tag, to leave it out.'],
            ['date', 'Date created.', 'New packs from this week, or any range of days.'],
            ['search', 'As a search.', 'The same filters as text. **Copy** it to use again.']
          ]
        )
        return cols([96, null], x.legend, x.fig)
      }
    }
  ]
}

const listen = {
  title: 'Listen, pick and drag',
  pages: [
    {
      id: 'preview',
      title: 'The preview',
      lead: 'The panel under the list shows the sample you’re hearing, with everything you can do to it.',
      index: ['Preview', 'Waveform', 'Seeking'],
      body: () => {
        const x = tour(
          'preview',
          {
            w: 256,
            at: {
              name: 'l',
              tag: 't',
              similar: 't',
              edit: 't',
              collect: 't',
              folder: 't',
              drag: 't',
              ruler: 'l',
              wave: 'l',
              play: 'b',
              loop: 'b',
              next: 'b',
              reverse: 'b',
              tempo: 'b',
              pitch: 'b',
              key: 'b',
              click: 'b'
            }
          },
          [
            ['name', 'Name and details.', 'Folder, format, length, loudness and quality.'],
            ['tag', 'Tags.', 'Click **+ Tag** to add your own.'],
            ['similar', 'Find similar.', '[[G]] <<similar>>'],
            ['edit', 'Edit.', '[[E]] <<editor>>'],
            ['collect', 'Collect', 'puts it in a collection.'],
            ['folder', 'Show in folder.', '[[Mod ⇧ R]]'],
            ['drag', 'Drag to DAW.', 'Says what you’ll get. <<drag>>'],
            ['ruler', 'Ruler', 'in bars, when Saga knows the tempo.'],
            ['wave', 'Waveform.', 'Click to play from there, or drag it into your DAW.'],
            ['play', 'Play or pause.', '[[Space]] Next to it, play from the start. [[Enter]]'],
            ['loop', 'Loop.', '[[L]]'],
            ['next', 'Play next', 'goes on down the list.'],
            ['reverse', 'Reverse.', '[[⇧ R]]'],
            ['tempo', 'Tempo.', 'From the sample’s to yours. Click for options. <<tempo>>'],
            ['pitch', 'Pitch', 'in semitones. [[Lb]] [[Rb]] <<key>>'],
            ['key', 'Key and Match.', 'Plays it in your project key. [[K]]'],
            ['click', 'Click.', 'A metronome over the sample.']
          ],
          { n: 4 }
        )
        return x.fig + `<div style="margin-top:7mm">${x.legend}</div>`
      }
    },
    {
      id: 'playback',
      title: 'Play samples your way',
      lead: 'Saga plays a sample as soon as you select it. Change that, and the rest, to suit how you listen.',
      index: ['Play next', 'Play on select', 'Looping', 'Metronome', 'Output device'],
      body: () =>
        cols(
          [150, null],
          table(
            ['Button', 'Key', 'What it does'],
            [
              ['::play:: Play or pause', '[[Space]]', 'Pauses where it is, and goes on from there.'],
              ['Play from the start', '[[Enter]]', 'Starts the sample over. The button shows while a sample is partway through.'],
              ['Back to the start', '[[←]]', 'Moves the playhead back without changing whether it plays.'],
              [
                '::loop:: Loop',
                '[[L]]',
                'Repeats the sample. Loops do this by themselves, one-shots don’t. Saga remembers your choice for each.'
              ],
              ['::next:: Play next', '', 'When a sample ends, the next one in the list plays. Loops play once while it’s on.'],
              ['::reverse:: Reverse', '[[⇧ R]]', 'Plays it backwards.'],
              ['::click:: Metronome', '', 'Clicks along at the tempo you hear, with the first beat of each bar louder.'],
              ['Stop', '[[Esc]]', 'Stops, when there’s nothing else to clear or close first.']
            ],
            [40, 22]
          ) +
            tip(
              'Click the waveform to jump to a spot. With the waveform focused, [[←]] [[→]] move a beat at a time, and a whole bar with [[⇧]].'
            ),
          fig('settings-playback', {
            w: 100,
            cap: 'Settings › Playback. **Output** picks where you hear Saga, such as your headphones, while your DAW keeps its own.'
          })
        )
    },
    {
      id: 'drag',
      title: 'Drag into your DAW',
      lead: 'What you hear is what you drag. If a loop plays at 120 BPM in A minor, that’s the file your DAW gets.',
      index: ['Dragging', 'Renders', 'Drag to DAW'],
      body: () =>
        cols(
          [118, null],
          h('Drag from anywhere') +
            bullets(
              'any **row** in the list',
              'the **waveform** or the **Drag to DAW** tile in the preview',
              '**Drag 4** on the bar that shows when you’ve picked several',
              'the editor’s **Drag processed clip**, a take, or a MIDI tile in the Lab'
            ) +
            p('Drop it on a track, a sampler, or a folder on your computer.') +
            h('What your DAW gets') +
            table(
              ['The sample', 'What you drag'],
              [
                ['plays as it is', 'the original file'],
                [
                  'is changed in any way, such as Sync, Match, Reverse or an edit',
                  'a new WAV, called a **render**, with the changes in it'
                ],
                ['is a MIDI file', 'the original, or a new ~.mid~ in your tempo and key']
              ],
              [62]
            ),
          fig('drag-tile', { w: 62, cap: 'This loop will arrive at 120 BPM, in A minor.' }) +
            h('Where renders are kept') +
            p(
              'In the **Renders** folder of your saved sounds, which is ~Music/Saga~ unless you change it. Your DAW project uses that file, so Saga never clears the folder by itself. To make room, see <<files>>.'
            ) +
            careful(
              'If you clear a render that a project still uses, your DAW shows it as missing. Collect or save your project’s files first.'
            ) +
            note('Saga makes the render ahead of time, so the drag is instant. The tile says **Rendering…** if it needs a moment longer.')
        )
    },
    {
      id: 'pick',
      title: 'Pick several samples',
      lead: 'Pick samples as you listen, then do something to all of them at once.',
      index: ['Picking samples', 'Selecting several samples'],
      body: () => {
        const x = tour(
          'picked-bar',
          {
            w: 138,
            flat: true,
            at: { count: 'b', key: 'b', tempo: 'b', rename: 'b', star: 'b', collect: 'b', more: 'b', drag: 'b', clear: 'b' }
          },
          [
            ['count', 'How many', 'you’ve picked.'],
            ['key', 'Key.', 'Set it for every one.'],
            ['tempo', 'Tempo.', 'The same.'],
            ['rename', 'Rename…', '<<rename>>'],
            ['star', 'Favorite', 'them all.'],
            ['collect', 'Collect', 'them all.'],
            ['more', 'More:', 'exclude, move or trash. <<move>>'],
            ['drag', 'Drag', 'them into your DAW together.'],
            ['clear', 'Clear', 'the picks. [[Esc]]']
          ],
          { n: 3 }
        )
        return cols(
          [92, null],
          h('Ways to pick') +
            table(
              ['Do this', 'To'],
              [
                ['[[X]]', 'pick or unpick the sample you’re hearing'],
                ['[[Mod Enter]]', 'do the same from the search box'],
                ['[[Mod click]]', 'pick a row without playing it. The first time, the sample you’re on is picked too.'],
                ['[[⇧ click]]', 'pick everything up to that row'],
                ['[[Mod A]]', 'pick every result']
              ],
              [32]
            ) +
            p(
              'A tick marks each pick. They stay while you carry on listening, until you press [[Esc]], click another row or start a new search.'
            ) +
            tip('[[↓]] to listen and [[X]] to keep: go through a pack once, then drag your picks over together.') +
            note('[[Mod A]] takes copies along too, so renaming a folder misses none. Dragging still takes each sound once.'),
          fig('picked', { w: 158 }) + `<div style="margin-top:7mm">${x.fig}</div><div style="margin-top:6mm">${x.legend}</div>`
        )
      }
    }
  ]
}

const fit = {
  title: 'Fit your track',
  pages: [
    {
      id: 'project',
      title: 'Set the project tempo and key',
      lead: 'Tell Saga about your track once. Everything you play and drag can then follow it.',
      index: ['Project tempo', 'Project key', 'Tap tempo', 'Scale lock', 'Scale as MIDI'],
      body: () => {
        const x = tour(
          'key-popover',
          { w: 72, flat: true, at: { wheel: 'tr', lock: 'l', midi: [0, 0.5, -10.6, 0], related: 'l', none: 'l' } },
          [
            [
              'wheel',
              'Key wheel.',
              'Major keys outside, minor inside. The keys in green go well with yours. The number in the middle is its Camelot code.'
            ],
            ['lock', 'Scale lock.', 'The pitch buttons then move a sample through the notes of your key instead of by semitones.'],
            ['midi', 'Drag scale as MIDI.', 'A clip that runs up your key’s scale, to write a melody from.'],
            ['related', 'Include related keys', 'adds a bar for each key that goes with yours.'],
            ['none', 'No project key', 'clears it. **Open the Lab** explores the scale. <<scales>>']
          ]
        )
        return cols(
          [84, 78, null],
          h('Tempo') +
            fig('project-controls', { w: 84 }) +
            bullets(
              '**Type it** in the title bar, from 30 to 300 BPM.',
              '**Nudge it** with [[↑]] [[↓]] while the cursor is in the field. [[⇧]] goes in tens.',
              '**Tap it** with the Tap button or [[T]]. The tempo shows from the third tap. Wait two seconds to start again.',
              '**Let your DAW set it**, so you never type it. <<clock>>'
            ) +
            h('Key') +
            p(
              'Click the key button and choose yours on the wheel. If you don’t know your track’s key, the Lab can help you find it. <<finder>>'
            ) +
            tip('Turning on **Match** without a project key opens the wheel for you.'),
          x.fig,
          x.legend
        )
      }
    },
    {
      id: 'tempo',
      title: 'Match the tempo',
      lead: 'Turn on <b>Sync</b> in the title bar, and every loop plays at your project tempo. One-shots stay as they are.',
      index: ['Sync', 'Stretch', 'Repitch', 'Half and double time'],
      body: () =>
        cols(
          [112, null],
          h('Read the tempo in the preview') +
            p(
              '~118 → 120 ×1.017~ means the loop is at 118 BPM, plays at 120, and is 1.7% faster than the file. Click it for these options:'
            ) +
            table(
              ['Option', 'What it does'],
              [
                [
                  'Half or double time, whichever fits the project',
                  'The usual setting. In a 174 BPM track, a 90 BPM loop is counted as 180, so it barely has to stretch.'
                ],
                ['Half time, as tagged, double time', 'Decide yourself how the loop is counted.'],
                ['Stretch', 'Changes the tempo and keeps the pitch. Best for most loops.'],
                ['Repitch', 'Speeds up like tape, so the pitch moves with it. Best for drums and that sped-up sound.'],
                ['Change the sample’s tempo', 'When Saga has it wrong. <<detect>>']
              ],
              [48]
            ) +
            tip(
              'Big changes sound best with Repitch, or with a loop that’s closer to your tempo. Filter by tempo to find one: <<filters>>.'
            ),
          fig('playbar', { w: 137, cap: 'Tempo, pitch and key in the preview.' }) +
            fig('tempo-menu', { w: 82, flat: true, cap: 'Click the tempo to open this menu.' })
        )
    },
    {
      id: 'key',
      title: 'Match the key',
      lead: 'With a project key set, the Key column shows how every sample goes with it, before you play a note.',
      index: ['Match key', 'Key fit', 'Pitch', 'Formants', 'Semitones'],
      body: () =>
        cols(
          [118, null],
          h('What the Key column says') +
            table(
              ['It says', 'It means'],
              [
                ['Am ~in key~', 'It’s in your key. For a one-shot, its note is.'],
                ['C ~relative~', 'The relative major or minor: other name, same notes.'],
                ['Dm ~fits~', 'A close neighbor on the wheel. Works as it is.'],
                ['Gm ~+2 st~', 'Not a natural fit. Match would move it up 2 semitones.'],
                ['~–~', 'No clear key, as with drums and effects.']
              ],
              [32]
            ) +
            h('Match') +
            p(
              'Turn on **Match** in the preview, or press [[K]]. Every sample with a key moves to your project key by the smallest step. Drums and effects stay as they are.'
            ) +
            h('Pitch') +
            p(
              'The − and + buttons, or [[Lb]] [[Rb]], move the pitch a semitone at a time, on top of Match. Click the number to see where it comes from and to reset it.'
            ) +
            tip('Voices can sound odd when you move them far. Turn on **Preserve formants** in the editor to keep them natural. <<cards>>'),
          fig('key-column', { w: 132, cap: 'With A minor as the project key.' }) +
            fig('pitch-menu', { w: 62, flat: true, cap: 'Click the pitch: how much is Match, and how much is you.' })
        )
    },
    {
      id: 'detect',
      title: 'When a tempo or key is wrong',
      lead: 'Saga works most of them out by itself. When it gets one wrong, your value wins, everywhere and for good.',
      index: ['Tempo, wrong', 'Key, wrong', 'Detection', 'Use what Saga found', '≈, estimated values'],
      body: () =>
        cols(
          [122, null],
          h('How Saga finds them') +
            steps(
              'From the **file name**: ~Loop_124_Am~, ~128bpm~, ~F# minor~.',
              'From **loop data** in the file, such as ACID loops and Apple Loops.',
              'From the **sound itself**. These are marked with ≈, as in ~≈123.8~ or ~≈Am~.'
            ) +
            p(
              'Listening gets the tempo right for about 7 or 8 loops in 10. A key only shows when the fit is strong. It’s then right, or its relative, about 7 times in 10. So trust your ears where you see ≈.'
            ) +
            h('Set it yourself') +
            bullets(
              '**In the preview**, click the key, or the tempo › Change the sample’s tempo.',
              '**In the list**, right-click the sample › Key or Tempo.',
              '**For several at once**, pick them and use Key or Tempo on the bar. <<pick>>',
              '**In the Lab**, compare keys by ear, then click **Use as its key**. <<finder>>'
            ) +
            p(
              'Your values are used for filters, sorting, Sync and Match, and they stay when Saga scans again. **Use what Saga found** in the same menu goes back.'
            ),
          fig('key-menu', { w: 116, flat: true, cap: 'Right-click › Key. **Root note** is for one-shots, such as an 808.' })
        )
    }
  ]
}

const organize = {
  title: 'Keep it organized',
  pages: [
    {
      id: 'favorites',
      title: 'Favorites, collections and tags',
      lead: 'Three ways to find a sound again. None of them moves or changes your files.',
      index: ['Favorites', 'Collections', 'Tags'],
      body: () =>
        cols(
          [null, null, null],
          h('::favorites:: Favorites') +
            p('For sounds you keep going back to.') +
            bullets(
              'Press [[F]], or click the star on a row.',
              'See them all under **Favorites** in the sidebar.',
              'Search among them with ~is:fav~.'
            ),
          h('::collect:: Collections') +
            p('For a project, a mood or a kit. A sample can be in as many as you like.') +
            bullets(
              'Make one with **New collection…** in the sidebar.',
              'Drop samples on it, click **Collect** in the preview, or right-click › **Add to collection**.',
              'With a collection open, [[⌫]] takes the selected sample out of it. The file stays.',
              '**Move to collection** in the right-click menu takes it from this one to another.',
              'Right-click a collection to rename it, color it or delete it. Deleting it leaves the samples alone.'
            ),
          h('Tags') +
            p('For words you’d search by: warm, wet, intro.') +
            bullets(
              'Click **+ Tag** in the preview, type, and press [[Enter]].',
              'Saga adds some by itself, from the names of folders.',
              'Find them with ~tag:warm~ or in Filters.'
            )
        ) +
        `<div style="margin-top:8mm">${cols([118, null], fig('collection-menu', { w: 112, flat: true, cap: 'Right-click a collection.' }), note('Favorites, collections and tags live in Saga, not in your files. They stay with a sample when you rename or move it **in Saga**. If you rename or move it yourself, Saga sees a new sample. When you’ve moved a whole library folder, tell Saga where it is now. <<folders>>') + tip('Pick several samples first to favorite or collect them all at once. <<pick>>'))}</div>`
    },
    {
      id: 'sample-menu',
      title: 'The right-click menu',
      lead: 'Right-click a sample for everything you can do with it. If you’ve picked several and click one of them, it works on them all.',
      index: ['Right-click menu', 'Copy path', 'Show in folder'],
      body: () =>
        cols(
          [66, null],
          fig('sample-menu', { w: 62, flat: true }),
          table(
            ['Choose', 'To', 'More'],
            [
              ['Play', 'hear it', '<<playback>>'],
              ['Add to favorites', 'mark it with a star', '<<favorites>>'],
              ['Find similar sounds', 'list samples that sound like it', '<<similar>>'],
              ['Find its key', 'open it in the Lab’s key finder', '<<finder>>'],
              ['Add to collection', 'put it in a collection, or a new one', '<<favorites>>'],
              ['Key, Tempo', 'set the right value yourself', '<<detect>>'],
              ['Rename…', 'write its key and tempo into the name, and more', '<<rename>>'],
              ['Show in folder', 'see the file on your computer. On a Mac, it’s **Reveal in Finder**.', ''],
              ['Copy path', 'copy where the file is', ''],
              ['Exclude from library', 'hide it in Saga and leave the file alone', '<<move>>'],
              ['Move to folder…', 'move the file to another library folder', '<<move>>'],
              ['Move to Trash…', 'move the file to the Trash', '<<move>>']
            ],
            [44, 92]
          ) +
            h('You only see these when they apply') +
            bullets(
              '**Tune it to the key** for a one-shot with a note. <<tuning>>',
              '**Use for MIDI drums** for a one-shot. <<midi>>',
              '**Remove from** and **Move to collection** when a collection is open.',
              '**Show 2 copies** when you have the sound more than once. <<duplicates>>'
            )
        )
    },
    {
      id: 'rename',
      title: 'Rename files',
      lead: 'Write what Saga knows into the file names, one file or a thousand. Press <kbd>Ctrl/⌘</kbd> <kbd>R</kbd>, or right-click › Rename…',
      index: ['Renaming files'],
      body: () => {
        const x = tour('rename', { w: 122, flat: true, at: { name: 'l', presets: 'r', insert: 'l', formats: 'l', preview: 'l' } }, [
          ['name', 'New name.', 'Type any text. Words in braces are filled in for each file.'],
          ['presets', 'Presets.', 'Ready-made patterns. **Save as preset…** keeps yours, with all its choices.'],
          ['insert', 'Insert', 'the name, folder, collection, a number, key, tempo, date or category. Click again to take one out.'],
          ['formats', 'How they’re written.', 'Keys as ~F#m~ or ~11A~, whole or exact tempos, date order, and where numbers start.'],
          ['preview', 'Preview.', 'Every new name, and any that clash, before anything changes.']
        ])
        return cols(
          [118, null],
          x.legend +
            h('Two patterns worth knowing') +
            table(
              ['Pattern', 'What you get'],
              [
                ['~{name}_{bpm}_{key}~', '~Dusty Loop_124_Am~'],
                ['~{folder} {n}~', '~Hip Hop Drums 1~, ~Hip Hop Drums 2~, in the order of the list']
              ],
              [48]
            ) +
            note(
              '**Leave out a tempo or key the name already has** stops ~Loop_124_Am~ from becoming ~Loop_124_Am_124_Am~. Turn it off when your pattern doesn’t have ~{name}~ in it, as in the picture. If it’s on, a tempo or key from the old name is left out of the new one.'
            ) +
            careful(
              'This renames the files on your drive. A DAW project that already uses them looks for the old names. **Undo** in the note that follows puts them back.'
            ),
          x.fig
        )
      }
    },
    {
      id: 'move',
      title: 'Exclude, move or trash samples',
      lead: 'Three ways to deal with a sample that’s in the wrong place, or that you never want to hear again.',
      index: ['Excluding samples', 'Moving files', 'Trash', 'Undo'],
      body: () =>
        cols(
          [148, null],
          table(
            ['', 'Exclude from library', 'Move to folder…', 'Move to Trash…'],
            [
              [
                '**What happens**',
                'Saga hides it. The file stays where it is.',
                'The file moves to another folder of your library, or a new one.',
                'The file goes to your computer’s Trash. Saga asks first.'
              ],
              ['**Shortcut**', '', '[[Mod ⇧ M]]', '[[Mod ⌫]]'],
              ['**Undo**', 'In the note that follows.', 'In the note that follows.', 'For ten seconds. The file only goes after that.'],
              [
                '**Later**',
                'Right-click its library folder › **Include excluded samples…**',
                'Move it again.',
                'Put it back from the Trash. Saga then sees it as a new sample.'
              ],
              ['**Favorites, tags, collections**', 'Wait for it, and come back with it.', 'Stay with it.', 'Come back only with Undo.']
            ],
            [30, 38, 39]
          ) +
            bullets(
              'In the **Move** dialog, type to find a folder, choose it with [[↑]] [[↓]] and press [[Enter]]. You can also drop samples on a folder in the sidebar.',
              'Nothing is written over. If a name is taken, the file stays where it is, unless you let Saga add a number.',
              'Files move within one drive, not from one drive to another.',
              'Ableton’s ~.asd~ file moves along with its sample.'
            ) +
            careful('DAW projects look for a sample where it was. Move or trash samples a project uses, and it shows them as missing.'),
          fig('move', { w: 88, flat: true }) + fig('trash', { w: 88, flat: true })
        )
    },
    {
      id: 'duplicates',
      title: 'Clean up duplicates',
      lead: 'Saga finds samples with exactly the same audio, even under another name, or as a WAV and an AIFF. The list shows them as one row.',
      index: ['Duplicates', 'Copies'],
      body: () =>
        cols(
          [94, null],
          steps(
            'Click **Duplicates** in the sidebar. It’s there once Saga has found some. Copies are grouped by the folders they’re in.',
            '**Listen.** Play the copies to compare them. Here they play exactly as the files are, without Sync or Match. Click the arrow of a group to see its sounds one by one.',
            '**Click what you want to keep**: a whole folder, or a single copy. Until you do, Saga keeps everything.',
            'In the bar at the bottom, choose **Exclude** to hide the others in Saga, or **Move to Trash…** to move the files.'
          ) +
            p(
              'The copy you keep takes over the others’ favorites, tags and collections, and any tempo or key you set. **Undo** puts it all back.'
            ) +
            h('In the list') +
            p(
              'Click **2 copies** on a row to see where each one is. What you do to the row happens to that copy only, and Saga tells you when another one stays.'
            ) +
            note('Want to see every copy as its own row? Turn off Settings › Library folders › **Show copies as one**.'),
          fig('duplicates', { w: 156, cap: 'One group decided: the Kicks folder stays, and six copies in One Shots can go.' })
        )
    },
    {
      id: 'folders',
      title: 'Look after your library folders',
      lead: 'Leave folders out, move them to another drive, or take them out of Saga.',
      index: ['Change location', 'Slow drives', 'Excluding folders', 'Removing a folder', 'Rescan', 'Drives'],
      body: () =>
        cols(
          [98, null],
          h('Leave a folder out') +
            p(
              'Right-click it in the sidebar › **Exclude from library**. To bring it back, right-click its library folder › **Include excluded folder**.'
            ) +
            h('Move a library folder to another drive') +
            steps(
              '**Copy** the folder to its new place, in Finder or File Explorer.',
              'In Saga, right-click it › **Change location…** and choose the copy. Favorites, tags, collections and everything Saga learned come along.',
              'Open your DAW projects to check them. Then delete the old folder yourself.'
            ) +
            note('When a scan takes long because of a slow drive, Saga says which drive it is, and shows you these steps.') +
            careful(
              '**Remove from library…** leaves your files alone, but Saga forgets the favorites, tags, collections, tempos and keys you gave them. It asks first, because adding the folder again doesn’t bring them back. If you only moved the folder, use **Change location…** instead.'
            ),
          cols(
            [44, null],
            fig('folder-menu', { w: 44, flat: true, cap: 'Right-click a library folder.' }),
            fig('settings-library', { w: 92, cap: 'Settings › Library folders has the same buttons.' })
          ) +
            `<div style="margin-top:4mm;padding-left:52mm">${fig('slow-drive-steps', { w: 74, flat: true, cap: 'What Saga shows when a drive is slow.' })}</div>`
        )
    }
  ]
}

export const chapters = [start, browse, listen, fit, organize, ...tools, ...reference]
