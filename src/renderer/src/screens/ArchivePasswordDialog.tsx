// v13.7: the password window of an archive that asks (an extract job with status 'asking'). The password lives only in
// this field's state: it goes to the main process in `archive:password`, is cleared when the call returns and when the
// window closes, and is never put in storage, a log or an error text.
import { useEffect, useRef, useState } from 'react'
import type { ExtractJob } from '../../../shared/types'
import { call } from '../api'
import { useAction } from '../useAction'
import { Button, ErrorText, Modal } from '../ui'
import {
  PASSWORD_FIELD,
  PASSWORD_LABEL,
  PASSWORD_NO_SAVE,
  PASSWORD_OK,
  PASSWORD_SAVE,
  PASSWORD_SAVE_NOTE,
  PASSWORD_SHOW,
  PASSWORD_SKIP,
  PASSWORD_TITLE,
  PASSWORD_TRYING,
  PASSWORD_WRONG,
  passwordAnswer,
  passwordLead,
  passwordOutcome,
  passwordReady,
  skipAnswer
} from './extractView'

export function ArchivePasswordDialog(p: { job: ExtractJob; returnFocus?: () => HTMLElement | null; onClose: () => void }) {
  const { job } = p
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [save, setSave] = useState(false)
  const [label, setLabel] = useState('')
  // The last answer was wrong (said by the call's answer, or by the job asking again with `wrong`).
  const [wrong, setWrong] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const canSave = job.ask?.canSave === true

  // Whatever was typed is gone when the window goes.
  useEffect(() => () => setPassword(''), [])

  const answer = useAction(async (skip: boolean) => {
    if (skip) {
      await call('archive:password', skipAnswer(job.id))
      p.onClose()
      return
    }
    const sent = password
    let result: 'fits' | 'wrong' | 'skipped' | 'gone'
    try {
      result = (await call('archive:password', passwordAnswer(job.id, sent, canSave && save, label))).result
    } finally {
      // Never kept after the call: not for a wrong one, not for a right one, not for a refusal.
      setPassword('')
    }
    const out = passwordOutcome(result)
    if (out.close) {
      setLabel('')
      p.onClose()
      return
    }
    setWrong(true)
    field.current?.focus()
  })
  const ask = wrong || job.ask?.wrong === true

  return (
    <Modal title={PASSWORD_TITLE} returnFocus={p.returnFocus} onClose={() => !answer.busy && p.onClose()}>
      <form
        className="form"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          if (passwordReady(password)) void answer.run(false)
        }}
      >
        <p>{passwordLead(job.name)}</p>
        <label className="field">
          <span className="field-label">{PASSWORD_FIELD}</span>
          <input
            ref={field}
            type={show ? 'text' : 'password'}
            data-autofocus
            autoComplete="off"
            spellCheck={false}
            value={password}
            readOnly={answer.busy}
            aria-invalid={ask || undefined}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <label className="check">
          <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
          <span>{PASSWORD_SHOW}</span>
        </label>
        {ask && (
          <p className="msg msg-error" role="alert">
            {PASSWORD_WRONG}
          </p>
        )}
        {canSave ? (
          <>
            <label className="check">
              <input type="checkbox" checked={save} disabled={answer.busy} onChange={(e) => setSave(e.target.checked)} />
              <span>{PASSWORD_SAVE}</span>
            </label>
            {save && (
              <label className="field">
                <span className="field-label">{PASSWORD_LABEL}</span>
                <input type="text" autoComplete="off" spellCheck={false} value={label} readOnly={answer.busy} onChange={(e) => setLabel(e.target.value)} />
                <span className="field-hint">{PASSWORD_SAVE_NOTE}</span>
              </label>
            )}
          </>
        ) : (
          <p className="muted small">{PASSWORD_NO_SAVE}</p>
        )}
        <ErrorText>{answer.error}</ErrorText>
        <div className="row">
          <Button type="submit" variant="primary" busy={answer.busy} disabled={!passwordReady(password)}>
            {answer.busy ? PASSWORD_TRYING : PASSWORD_OK}
          </Button>
          <Button disabled={answer.busy} onClick={() => void answer.run(true)}>
            {PASSWORD_SKIP}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
