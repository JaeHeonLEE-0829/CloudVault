// v13.7: the settings section `압축 파일 암호` (saved passwords: label and date only, never a value) and the card that
// names the tool extraction uses. Words and rules: extractView.ts.
import { useState } from 'react'
import type { ArchivePassword, ArchivePasswords } from '../../../shared/types'
import { call } from '../api'
import { useAction } from '../useAction'
import { useLive } from '../useLive'
import { Button, Empty, ErrorText, Loading, Modal, Notice } from '../ui'
import {
  PASSWORD_FIELD,
  PASSWORD_LABEL,
  SAVED_ADD,
  SAVED_LEAD,
  SAVED_NONE,
  SAVED_OFF,
  SAVED_REMOVE,
  SAVED_TITLE,
  SEVENZIP_CREDIT,
  TOOLS_TITLE,
  addReady,
  removeQuestion,
  savedLine
} from './extractView'

const getPasswords = (): Promise<ArchivePasswords> => call('archive:passwords')

export function ArchivePasswordsCard({ active }: { active: boolean }) {
  const live = useLive('archive:passwords', getPasswords)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<ArchivePassword | null>(null)
  const s = live.state
  const remove = useAction(async (id: string) => {
    live.set(await call('archive:passwordRemove', { id }))
    setRemoving(null)
  })

  return (
    <section className="card">
      <div className="card-head">
        <h2>{SAVED_TITLE}</h2>
        <Button disabled={s === null || !s.canSave} onClick={() => setAdding(true)}>
          {SAVED_ADD}
        </Button>
      </div>
      <p className="muted">{SAVED_LEAD}</p>
      {live.error && <ErrorText>{live.error}</ErrorText>}
      {s === null && !live.error && <Loading />}
      {s !== null && !s.canSave && (
        <Notice tone="warn">
          <p>{SAVED_OFF}</p>
        </Notice>
      )}
      {s !== null && s.items.length === 0 && <Empty>{SAVED_NONE}</Empty>}
      {s !== null && s.items.length > 0 && (
        <ul className="saved-passwords">
          {s.items.map((p) => (
            <li key={p.id} className="row saved-password">
              <span className="saved-password-text">{savedLine(p)}</span>
              <Button small aria-label={`‘${p.label}’ ${SAVED_REMOVE}`} onClick={() => (remove.clearError(), setRemoving(p))}>
                {SAVED_REMOVE}
              </Button>
            </li>
          ))}
        </ul>
      )}

      {active && adding && <AddPasswordDialog onDone={(list) => (live.set(list), setAdding(false))} onClose={() => setAdding(false)} />}
      {active && removing && (
        <Modal title={SAVED_TITLE} onClose={() => !remove.busy && setRemoving(null)}>
          <p>{removeQuestion(removing.label)}</p>
          <ErrorText>{remove.error}</ErrorText>
          <div className="row">
            <Button variant="primary" data-autofocus busy={remove.busy} onClick={() => void remove.run(removing.id)}>
              {SAVED_REMOVE}
            </Button>
            <Button disabled={remove.busy} onClick={() => setRemoving(null)}>
              취소
            </Button>
          </div>
        </Modal>
      )}
    </section>
  )
}

/** [암호 추가]: a label and the password; the password is in this field only and is cleared when the call returns. */
function AddPasswordDialog(p: { onDone: (list: ArchivePasswords) => void; onClose: () => void }) {
  const [label, setLabel] = useState('')
  const [password, setPassword] = useState('')
  const add = useAction(async () => {
    const sent = password
    try {
      p.onDone(await call('archive:passwordAdd', { label: label.trim(), password: sent }))
    } finally {
      setPassword('')
    }
  })
  return (
    <Modal title={SAVED_ADD} onClose={() => !add.busy && p.onClose()}>
      <form
        className="form"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          if (addReady(password)) void add.run()
        }}
      >
        <label className="field">
          <span className="field-label">{PASSWORD_LABEL}</span>
          <input type="text" data-autofocus autoComplete="off" spellCheck={false} value={label} readOnly={add.busy} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">{PASSWORD_FIELD}</span>
          <input type="password" autoComplete="off" spellCheck={false} value={password} readOnly={add.busy} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <ErrorText>{add.error}</ErrorText>
        <div className="row">
          <Button type="submit" variant="primary" busy={add.busy} disabled={!addReady(password)}>
            {SAVED_ADD}
          </Button>
          <Button disabled={add.busy} onClick={p.onClose}>
            취소
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/** The names of what the app ships for extraction (7-Zip and its licence). */
export function ToolsCard() {
  return (
    <section className="card">
      <h2>{TOOLS_TITLE}</h2>
      <p className="muted">{SEVENZIP_CREDIT}</p>
    </section>
  )
}
