// One set of line icons for the buttons: inline SVG on a 16 px grid, drawn with the text colour, hidden from screen
// readers (the button carries the name).
import type { ReactNode } from 'react'

export type IconName =
  | 'back'
  | 'forward'
  | 'up'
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

const FOLDER = 'M1.75 4.5a1 1 0 0 1 1-1h3.3l1.5 1.75h5.7a1 1 0 0 1 1 1v5.75a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z'
const TRAY = 'M2.5 10.25v2.25a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2.25'

const SHAPES: Record<IconName, ReactNode> = {
  back: <path d="M13 8H3.25M7.25 4 3.25 8l4 4" />,
  forward: <path d="M3 8h9.75M8.75 4l4 4-4 4" />,
  up: <path d="M8 13V3.25M4 7.25l4-4 4 4" />,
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
  close: <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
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
