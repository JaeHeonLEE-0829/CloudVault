// What stands for an entry in a list: the icon of its kind, its thumbnail with a small kind badge, or (a folder's
// tile) the first pictures inside it (v13 A4, A5). They only draw.
import { useState } from 'react'
import { entryKind, fileKind } from '../../../shared/fileKinds'
import { KindIcon } from '../icons'
import { cx } from '../ui'
import { badgeInset } from './browserView'

/** The icon of an entry by its kind (a folder, or a file by its extension). */
export function EntryIcon({ entry }: { entry: { name: string; isDir: boolean } }) {
  return <KindIcon kind={entryKind(entry)} />
}

/**
 * A thumbnail with the badge of the file's kind in the bottom-left corner of the picture. The box around it is a
 * square and has `position: relative`; the badge is placed once the picture's own shape is known.
 */
export function ThumbArt({ src, name, className }: { src: string; name: string; className: string }) {
  const [inset, setInset] = useState<{ left: number; bottom: number } | null>(null)
  const kind = fileKind(name)
  return (
    <>
      <img
        className={className}
        src={src}
        alt=""
        draggable={false}
        onLoad={(e) => setInset(badgeInset(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight))}
      />
      {inset !== null && (
        <span className={cx('thumb-badge', `kind-${kind}`)} style={{ left: `${inset.left}%`, bottom: `${inset.bottom}%` }} aria-hidden="true">
          <KindIcon kind={kind} />
        </span>
      )}
    </>
  )
}

/** A folder's tile with up to four pictures of what is in it, two by two inside a folder outline. */
export function FolderMosaic({ urls }: { urls: readonly string[] }) {
  return (
    <span className="folder-mosaic" aria-hidden="true">
      <span className="folder-mosaic-tab" />
      <span className={cx('folder-mosaic-body', `has-${Math.min(4, urls.length)}`)}>
        {urls.slice(0, 4).map((url, i) => (
          <img key={i} src={url} alt="" draggable={false} />
        ))}
      </span>
    </span>
  )
}
