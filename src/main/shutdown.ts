// v13.25: 종료(shutdown) 정리 단계를 하나씩 격리해 실행하는 도우미.
//
// v13.23 에서 [지금 다시 시작해 업데이트] 를 누르면 app.log 에 `update:install 시작` → 3.3~6.2초 뒤
// `update:install 실패` 만 남기고 끝났다. 설치 도우미가 남기는 `install.log` 는 아예 만들어지지 않았다 —
// shutdown() 이 spawnInstaller() 에 이르기 전에 어느 정리 단계가 던진 예외가 shutdown() 전체를 끝내 버린 것이다.
// 여기서는 그런 정리 단계 하나가 동기로 던지든, 비동기로 거부하든, 답 없이 멈춰 있든, 그 실패를 한 줄 기록하고
// 다음 단계로 넘어간다. 그래서 shutdown() 은 언제나 spawnInstaller() 와 app.exit(0) 까지 도달한다.
//
// 비밀이 섞일 수 있는 값(토큰)은 기록 전에 지운다. 이 모듈은 Electron 을 쓰지 않는다(단위 시험에서 그대로 쓴다).

export type ShutdownLog = (line: string) => void

/** 실패 설명에 남기는 최대 글자 수. app.log 한 줄이 길어지지 않게 자른다. */
export const FAILURE_TEXT_MAX = 200

/** 오류 글에 섞여 들어올 수 있는 토큰 모양. 기록 전에 지운다. */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g
]

/**
 * 어떤 값이 실패로 던져졌든 한 줄 설명을 만든다. message 가 비어 있는 오류(또는 오류가 아닌 값)도 빈 문자열이 되지
 * 않게 code·name·문자열 표현으로 내려간다 — v13.23 의 `update:install 실패 (6289ms)` 처럼 이유가 빠진 줄이 남지
 * 않게. 줄바꿈은 접고, 토큰 모양은 지우고, 너무 길면 자른다. 어떻게 해도 던지지 않는다.
 */
export function failureText(e: unknown): string {
  let raw = ''
  if (e === null || e === undefined) {
    raw = ''
  } else if (typeof e === 'string') {
    raw = e
  } else if (typeof e === 'object') {
    const o = e as { message?: unknown; code?: unknown; name?: unknown; stack?: unknown }
    const message = typeof o.message === 'string' ? o.message : ''
    const code = typeof o.code === 'string' ? o.code : ''
    const name = typeof o.name === 'string' ? o.name : ''
    if (message.trim() !== '') raw = message
    else if (code !== '') raw = name && name !== 'Error' ? `${name} (${code})` : code
    else if (name !== '' && name !== 'Error') raw = name
    else {
      try {
        raw = String(e)
      } catch {
        raw = ''
      }
      // String(new Error('')) === 'Error': message 가 없는 오류라는 것만 남는다.
      if (raw === 'Error') raw = 'Error (메시지 없음)'
    }
  } else {
    try {
      raw = String(e)
    } catch {
      raw = ''
    }
  }
  let text = raw.replace(/\s+/g, ' ').trim()
  for (const re of SECRET_PATTERNS) text = text.replace(re, '‹지움›')
  if (text === '') return '알 수 없는 오류'
  return text.length > FAILURE_TEXT_MAX ? `${text.slice(0, FAILURE_TEXT_MAX)}…` : text
}

type Settled = { outcome: 'ok' } | { outcome: 'failed'; reason: unknown } | { outcome: 'timeout' }

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return (typeof v === 'object' || typeof v === 'function') && v !== null && typeof (v as { then?: unknown }).then === 'function'
}

/** `work` 가 끝나기를 `ms` 까지만 기다린다. 거부도 값으로 돌려준다(여기서는 아무것도 던지지 않는다). */
function settle(work: PromiseLike<unknown>, ms: number | undefined): Promise<Settled> {
  return new Promise<Settled>((resolve) => {
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (s: Settled): void => {
      if (done) return
      done = true
      if (timer !== undefined) clearTimeout(timer)
      resolve(s)
    }
    if (ms !== undefined && Number.isFinite(ms)) {
      timer = setTimeout(() => finish({ outcome: 'timeout' }), Math.max(0, ms))
    }
    try {
      Promise.resolve(work).then(
        () => finish({ outcome: 'ok' }),
        (reason: unknown) => finish({ outcome: 'failed', reason })
      )
    } catch (reason) {
      finish({ outcome: 'failed', reason })
    }
  })
}

export type StepOptions = { log: ShutdownLog; ms?: number }

/**
 * 정리 단계 하나를 격리해 실행한다. 무엇도 밖으로 던지지 않는다.
 * - 동기 예외: `종료 정리 실패 (<name>): <이유>` 기록, false
 * - 비동기 거부: `종료 정리 실패 (<name>): <이유>` 기록, false
 * - `ms` 안에 끝나지 않음: `종료 정리 시간 초과 (<name>, <ms>ms): 다음 단계로 계속` 기록, false
 * - 정상: true (기록 없음)
 */
export async function runStep(name: string, run: () => unknown, o: StepOptions): Promise<boolean> {
  let work: unknown
  try {
    work = run()
  } catch (e) {
    safeLog(o.log, `종료 정리 실패 (${name}): ${failureText(e)}`)
    return false
  }
  if (!isThenable(work)) return true
  const s = await settle(work, o.ms)
  if (s.outcome === 'ok') return true
  if (s.outcome === 'timeout') {
    safeLog(o.log, `종료 정리 시간 초과 (${name}, ${o.ms}ms): 다음 단계로 계속`)
  } else {
    safeLog(o.log, `종료 정리 실패 (${name}): ${failureText(s.reason)}`)
  }
  return false
}

/** 동기 동작 하나를 격리한다. 던지면 기록하고 false. 기록 자체가 던져도 삼킨다. */
export function attemptSync(name: string, run: () => void, log: ShutdownLog): boolean {
  try {
    run()
    return true
  } catch (e) {
    safeLog(log, `종료 정리 실패 (${name}): ${failureText(e)}`)
    return false
  }
}

function safeLog(log: ShutdownLog, line: string): void {
  try {
    log(line)
  } catch {
    /* 기록할 수 없어도 다음 단계는 간다 */
  }
}

/** 이름과 할 일 하나. `ms` 는 기다릴 최대 시간(없으면 그 단계가 스스로 끝날 때까지). */
export type QuitStep = { name: string; run: () => unknown; ms?: number }

/** 종료 정리 단계를 차례로 모두 실행한다: 하나가 실패해도 나머지를 계속 부른다. */
export async function runSteps(steps: readonly QuitStep[], log: ShutdownLog): Promise<void> {
  for (const s of steps) await runStep(s.name, s.run, s.ms === undefined ? { log } : { log, ms: s.ms })
}
