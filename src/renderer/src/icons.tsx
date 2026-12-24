// One set of line icons for the buttons: inline SVG on a 16 px grid, drawn with the text colour, hidden from screen
// readers (the button carries the name).
import type { ReactNode } from 'react'
import type { EntryKind, FileKind } from '../../shared/fileKinds'

export type IconName =
  | 'back'
  | 'forward'
  | 'up'
  | 'home'
  | 'upload'
  | 'newFolder'
  | 'download'
  | 'move'
  | 'rename'
  | 'delete'
  | 'refresh'
  | 'list'
  | 'grid'
  | 'sort'
  | 'trash'
  | 'search'
  | 'close'
  | 'reveal'
  | 'received'
  | 'star'
  | 'starOff'
  | 'origin'
  | 'toFront'
  | 'archive'
  | 'group'
  | 'folder'
  | 'history'
  | 'settings'
  | 'link'
  | 'check'
  | 'help'
  | 'user'
  | 'log'
  | 'hide'
  | 'show'
  | 'lock'

const FOLDER = 'M1.75 4.5a1 1 0 0 1 1-1h3.3l1.5 1.75h5.7a1 1 0 0 1 1 1v5.75a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z'
const TRAY = 'M2.5 10.25v2.25a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2.25'

const SHAPES: Record<IconName, ReactNode> = {
  back: <path d="M13 8H3.25M7.25 4 3.25 8l4 4" />,
  forward: <path d="M3 8h9.75M8.75 4l4 4-4 4" />,
  up: <path d="M8 13V3.25M4 7.25l4-4 4 4" />,
  // v13.11: a house (the vault's top folder).
  home: <path d="M2.5 7.5 8 2.75l5.5 4.75M4 6.25v6.5a.75.75 0 0 0 .75.75h2v-3.5h2.5v3.5h2a.75.75 0 0 0 .75-.75v-6.5" />,
  upload: (
    <>
      <path d="M8 10.25v-8M5 5.25l3-3 3 3" />
      <path d={TRAY} />
    </>
  ),
  download: (
    <>
      <path d="M8 2.25v8M5 7.25l3 3 3-3" />
      <path d={TRAY} />
    </>
  ),
  newFolder: (
    <>
      <path d={FOLDER} />
      <path d="M8 7.25v3.5M6.25 9h3.5" />
    </>
  ),
  move: (
    <>
      <path d={FOLDER} />
      <path d="M5.75 9h4.25M8.5 7.25 10.25 9 8.5 10.75" />
    </>
  ),
  rename: (
    <>
      <path d="M10.75 2.85a1.3 1.3 0 0 1 1.85 0l.55.55a1.3 1.3 0 0 1 0 1.85L5.9 12.5l-3.15.75.75-3.15z" />
      <path d="M9.5 4.1l2.4 2.4" />
    </>
  ),
  delete: (
    <>
      <path d="M2.75 4.25h10.5M6.25 4.25v-1a.75.75 0 0 1 .75-.75h2a.75.75 0 0 1 .75.75v1" />
      <path d="M4 4.25l.55 8.3a1 1 0 0 0 1 .95h4.9a1 1 0 0 0 1-.95l.55-8.3M6.75 6.75v4M9.25 6.75v4" />
    </>
  ),
  refresh: <path d="M13.25 8a5.25 5.25 0 1 1-1.55-3.72M13.25 2.5v2.75H10.5" />,
  list: <path d="M5.75 4h7.5M5.75 8h7.5M5.75 12h7.5M2.75 4h.01M2.75 8h.01M2.75 12h.01" />,
  grid: (
    <>
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
    </>
  ),
  // One arrow up, one down: the order of the list.
  sort: <path d="M4.75 12.75V3.25M2.25 5.75l2.5-2.5 2.5 2.5M11.25 3.25v9.5M8.75 10.25l2.5 2.5 2.5-2.5" />,
  // An open basket (the view of what was deleted), told apart from the lidded can of `delete`.
  trash: (
    <>
      <path d="M2.5 4h11M3.6 4l.9 8.6a1 1 0 0 0 1 .9h5a1 1 0 0 0 1-.9l.9-8.6" />
      <path d="M6.1 9.6 8 7.5l1.9 2.1M8 7.6v3.4" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.25" />
      <path d="M10.2 10.2l3.3 3.3" />
    </>
  ),
  close: <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />,
  // A window with an arrow out of it: the item shown in Explorer.
  reveal: (
    <>
      <path d="M7 3.25H3.75a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V9" />
      <path d="M9.5 2.75h3.75V6.5M13.25 2.75 7.75 8.25" />
    </>
  ),
  // A folder with an arrow into it: the folder on this PC a download went to.
  received: (
    <>
      <path d={FOLDER} />
      <path d="M8 6.5v4M6.25 8.9 8 10.6l1.75-1.7" />
    </>
  ),
  star: <path d="M8 2.2l1.75 3.6 3.95.55-2.86 2.77.68 3.93L8 11.2l-3.52 1.85.68-3.93L2.3 6.35l3.95-.55z" />,
  // The star struck through: taken out of the favourites.
  starOff: (
    <>
      <path d="M8 2.2l1.75 3.6 3.95.55-2.86 2.77.68 3.93L8 11.2l-3.52 1.85.68-3.93L2.3 6.35l3.95-.55z" />
      <path d="M2.5 2.5l11 11" />
    </>
  ),
  // A pin on a folder line: go to where the item really is.
  origin: (
    <>
      <path d={FOLDER} />
      <path d="M6 9h4M8.4 7.4 10 9l-1.6 1.6" />
    </>
  ),
  // An arrow up to a bar: the batch goes to the head of its queue.
  toFront: <path d="M3.5 2.75h9M8 13.25V6M4.75 9.25 8 6l3.25 3.25" />,
  // v13.10 B: two headed blocks of lines: the list in groups (분류).
  group: <path d="M2.25 3h5.5M4.5 5.75h9.25M4.5 8h9.25M2.25 10.75h5.5M4.5 13.5h9.25" />,
  // v13.10 A: a plain folder outline (the search's folder chip).
  folder: <path d={FOLDER} />,
  // v13.10 C: a clock with an arrow round it: a recent search.
  history: (
    <>
      <path d="M2.9 8a5.1 5.1 0 1 0 1.5-3.6M2.75 2.5v2.4h2.4" />
      <path d="M8 5.5V8l1.75 1.25" />
    </>
  ),
  // v13.16: the side menu's icons. Two sliders: the settings.
  settings: (
    <>
      <path d="M2.5 4.75h5.25M11.25 4.75h2.25M2.5 11.25h2.25M8.25 11.25h5.25" />
      <circle cx="9.5" cy="4.75" r="1.75" />
      <circle cx="6.5" cy="11.25" r="1.75" />
    </>
  ),
  // Two links of a chain: the connection setup.
  link: <path d="M6.75 9.25l2.5-2.5M7.3 4.8l1.1-1.1a2.6 2.6 0 0 1 3.7 3.7l-1.1 1.1M8.7 11.2l-1.1 1.1a2.6 2.6 0 0 1-3.7-3.7l1.1-1.1" />,
  check: (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M5.4 8.2l1.8 1.8 3.4-3.7" />
    </>
  ),
  help: (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M6.4 6.4a1.65 1.65 0 1 1 2.4 1.5c-.5.3-.8.6-.8 1.2M8 11.3h.01" />
    </>
  ),
  user: (
    <>
      <circle cx="8" cy="5.5" r="2.5" />
      <path d="M3 13.25c.6-2.2 2.6-3.4 5-3.4s4.4 1.2 5 3.4" />
    </>
  ),
  // A page with lines: the log.
  log: <path d="M4 2.25h8a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9.5a1 1 0 0 1 1-1zM5.75 5.5h4.5M5.75 8h4.5M5.75 10.5h2.5" />,
  // An eye struck through: hidden; the open eye: shown again.
  hide: (
    <>
      <path d="M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8z" />
      <path d="M2.75 2.75l10.5 10.5" />
    </>
  ),
  show: (
    <>
      <path d="M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8z" />
      <circle cx="8" cy="8" r="1.75" />
    </>
  ),
  lock: (
    <>
      <rect x="3.25" y="7" width="9.5" height="6.5" rx="1" />
      <path d="M5.25 7V5a2.75 2.75 0 0 1 5.5 0v2M8 9.75v1.25" />
    </>
  ),
  // A box with a lid: an archive.
  archive: (
    <>
      <path d="M1.75 3h12.5v2.5H1.75z" />
      <path d="M2.75 5.5v6.75a1 1 0 0 0 1 1h8.5a1 1 0 0 0 1-1V5.5M6.5 8.25h3" />
    </>
  )
}

export function Icon(props: { name: IconName; size?: number }) {
  const size = props.size ?? 16
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      // The `icon` class is 16 px; another size is set here.
      style={size === 16 ? undefined : { width: size, height: size }}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {SHAPES[props.name]}
    </svg>
  )
}

const PAGE = 'M4.25 1.75h5l3 3v8.5a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1V2.75a1 1 0 0 1 1-1z'
const PAGE_FOLD = 'M9.25 1.75v3h3'

/** One line icon per kind of file (v13 A4); each has a tint of its own (`kind-…` in styles.css, both themes). */
const KIND_SHAPES: Record<FileKind, ReactNode> = {
  image: (
    <>
      <rect x="2.25" y="3" width="11.5" height="10" rx="1.5" />
      <circle cx="5.75" cy="6.4" r="1" />
      <path d="M2.6 11.4l3.1-3 2.3 2.2 2-1.9 3.3 3.1" />
    </>
  ),
  video: (
    <>
      <rect x="2.25" y="3.25" width="11.5" height="9.5" rx="1.5" />
      <path d="M6.75 6v4l3.5-2z" />
    </>
  ),
  audio: (
    <>
      <path d="M6 11.4V3.9l6-1.3v7.6" />
      <circle cx="4.5" cy="11.4" r="1.5" />
      <circle cx="10.5" cy="10.2" r="1.5" />
    </>
  ),
  text: (
    <>
      <path d={PAGE} />
      <path d={PAGE_FOLD} />
      <path d="M5.75 8h4.5M5.75 10.5h4.5" />
    </>
  ),
  document: (
    <>
      <path d={PAGE} />
      <path d={PAGE_FOLD} />
      <path d="M5.6 7.4h2.2v2.2H5.6zM9.4 8.5h1M5.6 11.6h4.8" />
    </>
  ),
  archive: (
    <>
      <path d="M1.75 3h12.5v2.5H1.75z" />
      <path d="M2.75 5.5v6.75a1 1 0 0 0 1 1h8.5a1 1 0 0 0 1-1V5.5M6.5 8.25h3" />
    </>
  ),
  app: (
    <>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.5" />
      <path d="M2.25 5.75h11.5M4.25 4.25h.01M6 4.25h.01" />
    </>
  ),
  unknown: (
    <>
      <path d={PAGE} />
      <path d={PAGE_FOLD} />
    </>
  )
}

/** The icon of a list entry: a folder (filled, as everywhere in the app) or the line icon of the file's kind. */
export function KindIcon({ kind }: { kind: EntryKind }) {
  if (kind === 'folder') {
    return (
      <svg className="icon icon-folder" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        {/* v13.16: two tones and a line of light along the front's top edge, so that a large one is not a flat patch. */}
        <path className="folder-back" d="M1.5 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.5h6.2c.7 0 1.2.5 1.2 1.2V8H1.5z" fill="currentColor" />
        <path d="M1.5 6.7c0-.5.4-.9.9-.9h11.2c.5 0 .9.4.9.9v4.6c0 .7-.5 1.2-1.2 1.2H2.7c-.7 0-1.2-.5-1.2-1.2z" fill="currentColor" />
        <path className="folder-light" d="M2.3 6.25h11.4" fill="none" />
      </svg>
    )
  }
  return (
    <svg
      className={`icon kind-icon kind-${kind}`}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {KIND_SHAPES[kind]}
    </svg>
  )
}
