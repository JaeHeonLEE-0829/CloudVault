// v13.6 U: the one compact block every row of the transfers screen is drawn with: a batch, a job (the move of T2) and a
// file of X:. Line 1 the mark, the name and '→ where', the buttons; line 2 one thin bar with its percentage; line 3 one
// muted line of pieces ('status · files · bytes · speed · time left') with an optional button at its right end; below,
// whatever else the row has to say (the table of its files, failed names, errors). It only draws: the texts and numbers
// come from transferView.ts / xdriveView.ts.
import { Fragment, type ReactNode } from 'react'
import { fileKind } from '../../../shared/fileKinds'
import { KindIcon } from '../icons'
import { Button, ProgressBar, cx, type Tone } from '../ui'
import { fileRowTitle, type FileTable, type LinePiece } from './transferView'

export type BlockBar = {
  /** 0..100; absent with `indeterminate` (moving stripes: a count that is not known). */
  value?: number
  indeterminate?: boolean
  tone: Tone
  /** The progress bar's accessible name. */
  label: string
  /** '62%' at the bar's right; none with `indeterminate`. */
  percent?: string
}

export type TransferBlockProps = {
  /** The mark in front of the name: '↑' '↓' '⇄' '✓' ... or an icon. */
  mark: ReactNode
  /** Its tone class: 'is-up' 'is-down' or 'tone-…'. */
  markClass: string
  /** Its accessible name (the mark is an image then); without it the mark is decoration. */
  markLabel?: string
  name: string
  /** The tooltip of the name and the place; the name alone when absent. */
  title?: string
  /** '→ ' is put in front of it. */
  where?: string
  /** The buttons at the right of line 1 (IconButtons, a primary text [선택하기], a small text [멈추기]). */
  actions?: ReactNode
  /** Line 2; none when null or absent. */
  bar?: BlockBar | null
  /** Line 3. */
  pieces: readonly LinePiece[]
  /** The right end of line 3 (the button that hides the table). */
  trailing?: ReactNode
  /** The row waits for the user's answer: the accent frame. */
  asking?: boolean
  /** v13.11: more classes of the <li> (a batch joined to its extract job: 'is-joined'). */
  className?: string
  /** Attributes of the <li>: data-batch, data-job ... */
  rowProps?: Record<`data-${string}`, string>
  /** Below line 3, under the same indent as the block. */
  children?: ReactNode
}

export function TransferBlock(p: TransferBlockProps) {
  return (
    // Focusable by script only: the focus lands here when the row's conflict dialog was answered (see afterDialog).
    <li className={cx('tr-row', p.asking && 'is-asking', p.className)} tabIndex={-1} {...p.rowProps}>
      <span
        className={cx('tr-mark', p.markClass)}
        {...(p.markLabel ? { role: 'img', 'aria-label': p.markLabel } : { 'aria-hidden': true })}
      >
        {p.mark}
      </span>
      <div className="tr-title" title={p.title ?? p.name}>
        <span className="tr-name">{p.name}</span>
        {p.where !== undefined && <span className="tr-where">→ {p.where}</span>}
      </div>
      <div className="tr-actions">{p.actions}</div>

      {p.bar && (
        <div className="tr-barline">
          <span className="tr-bar">
            <ProgressBar value={p.bar.value} indeterminate={p.bar.indeterminate} tone={p.bar.tone} label={p.bar.label} />
          </span>
          {p.bar.percent !== undefined && <span className="tr-num tr-percent">{p.bar.percent}</span>}
        </div>
      )}

      <div className="tr-line">
        <span className="tr-pieces">
          {p.pieces.map((piece, i) => (
            <Fragment key={piece.key}>
              {i > 0 && (
                <span className="tr-sep" aria-hidden="true">
                  ·
                </span>
              )}
              <span className={cx('tr-piece', piece.key === 'status' ? cx('tr-status', `tone-${piece.tone ?? 'neutral'}`) : 'tr-num')}>
                {piece.text}
              </span>
            </Fragment>
          ))}
        </span>
        {p.trailing && <span className="tr-trailing">{p.trailing}</span>}
      </div>

      {p.children && <div className="tr-extra">{p.children}</div>}
    </li>
  )
}

/**
 * The table of the files a running batch has on their way (U2): kind icon, name, thin bar, percent, 'sent / size',
 * speed, in one grid, so the columns line up across the rows. `onLink` toggles the '모두 보기' / '접기' link.
 */
export function FileRows({ batchName, table, onLink }: { batchName: string; table: FileTable; onLink: () => void }) {
  return (
    <div className="tr-table">
      <ul className={cx('tr-files', table.scrolls && 'is-scrolling')} aria-label={`‘${batchName}’ 지금 옮기는 파일`}>
        {table.rows.map((f) => (
          <li key={f.key} className="tr-file" title={fileRowTitle(f)}>
            <span className="tr-file-kind">
              <KindIcon kind={fileKind(f.name)} />
            </span>
            <span className="tr-file-name">{f.name}</span>
            <span className="tr-bar tr-file-bar">
              <ProgressBar value={f.percent} tone="info" label={`‘${f.name}’ 진행률`} />
            </span>
            <span className="tr-num tr-file-percent">{Math.floor(f.percent)}%</span>
            <span className="tr-num tr-file-amount">{f.amount ?? ''}</span>
            <span className="tr-num tr-file-speed">{f.speed}</span>
          </li>
        ))}
      </ul>
      {(table.link || table.note) && (
        <div className="tr-files-foot">
          {table.link && (
            <Button variant="link" small className="tr-link" aria-expanded={table.link.mode === 'fold'} onClick={onLink}>
              {table.link.text}
            </Button>
          )}
          {table.note && <span className="tr-detail">{table.note}</span>}
        </div>
      )}
    </div>
  )
}
