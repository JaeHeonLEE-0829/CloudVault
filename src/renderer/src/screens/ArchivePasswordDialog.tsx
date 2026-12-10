// v13.7: the password window of an archive that asks (an extract job with status 'asking'). The password lives only in
// this field's state: it goes to the main process in `archive:password`, is cleared when the call returns and when the
// window closes, and is never put in storage, a log or an error text.
import { useEffect, useRef, useState } from 'react'
import type { ExtractJob, ExtractPasswordResult } from '../../../shared/types'
import { call } from '../api'
import { useAction } from '../useAction'
import { Button, ErrorText, Modal } from '../ui'
import {
  PASSWORD_FIELD,
  PASSWORD_LABEL,
  PASSWORD_LABEL_MAX,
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
  passwordChecking,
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
    setWrong(false)
    let res: ExtractPasswordResult
    try {
      res = await call('archive:password', passwordAnswer(job.id, sent, canSave && save, label))
    } finally {
      // Never kept after the call: not for a wrong one, not for a right one, not for a refusal.
      setPassword('')
    }
    const out = passwordOutcome(res)
    if (out.close) {
      setLabel('')
      p.onClose()
      return
    }
    // A wrong password: the window stays (the job still asks), with the save tick and the label as they were.
    if (out.error !== null) setWrong(true)
    field.current?.focus()
  })
  const ask = wrong || job.ask?.wrong === true
  // While a password is tried (this window's call, or main says so) the window stays and shows 확인 중….
  const trying = passwordChecking(answer.busy, job.ask)

  return (
    <Modal title={PASSWORD_TITLE} returnFocus={p.returnFocus} onClose={() => !trying && p.onClose()}>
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
            readOnly={trying}
            aria-invalid={(ask && !trying) || undefined}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <label className="check">
          <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
          <span>{PASSWORD_SHOW}</span>
        </label>
        {ask && !trying && (
          <p className="msg msg-error" role="alert">
            {PASSWORD_WRONG}
          </p>
        )}
        {canSave ? (
          <>
            <label className="check">
              <input type="checkbox" checked={save} disabled={trying} onChange={(e) => setSave(e.target.checked)} />
              <span>{PASSWORD_SAVE}</span>
            </label>
            {save && (
              <label className="field">
                <span className="field-label">{PASSWORD_LABEL}</span>
                <input type="text" autoComplete="off" spellCheck={false} value={label} maxLength={PASSWORD_LABEL_MAX} readOnly={trying} onChange={(e) => setLabel(e.target.value)} />
                <span className="field-hint">{PASSWORD_SAVE_NOTE}</span>
              </label>
            )}
          </>
        ) : (
          <p className="muted small">{PASSWORD_NO_SAVE}</p>
        )}
        <ErrorText>{answer.error}</ErrorText>
        <div className="row">
          <Button type="submit" variant="primary" busy={trying} disabled={trying || !passwordReady(password)}>
            {trying ? PASSWORD_TRYING : PASSWORD_OK}
          </Button>
          <Button disabled={trying} onClick={() => void answer.run(true)}>
            {PASSWORD_SKIP}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
