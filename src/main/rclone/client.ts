// Thin wrapper over the rclone remote-control HTTP API.
import http from 'node:http'

export type RcCaller = <T = any>(path: string, params?: Record<string, unknown>) => Promise<T>

export class RcError extends Error {
  constructor(
    message: string,
    public status: number,
    public path: string
  ) {
    super(message)
  }
}

export function createClient(conn: { url: string; user: string; pass: string }): RcCaller {
  const auth = 'Basic ' + Buffer.from(`${conn.user}:${conn.pass}`).toString('base64')
  return async (path, params = {}) => {
    let res: { status: number; text: string }
    for (let attempt = 0; ; attempt++) {
      try {
        res = await post(`${conn.url}/${path}`, auth, JSON.stringify(params))
        break
      } catch (e: any) {
        // A burst of requests can overflow the listen queue on Windows. A refused
        // connection never reached rclone, so repeating it can not run a command twice.
        if (e?.code !== 'ECONNREFUSED' || attempt >= 4) throw e
        await sleep(100 * (attempt + 1))
      }
    }
    let body: any = {}
    try {
      body = res.text ? JSON.parse(res.text) : {}
    } catch {
      body = { error: res.text }
    }
    if (res.status < 200 || res.status >= 300) {
      throw new RcError(String(body.error ?? `HTTP ${res.status}`), res.status, path)
    }
    return body
  }
}

/**
 * One request per connection and no client-side timeout: some rc calls
 * legitimately take many minutes (logging in to a large MEGA account), and
 * fetch() gives up after 5 minutes without a response.
 */
function post(url: string, auth: string, body: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method: 'POST',
        agent: false,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Authorization: auth
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('error', reject)
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
      }
    )
    req.on('error', reject)
    req.end(body)
  })
}

/** `executeId` names the rclone process that runs the job: job numbers start again from 1 in each process. */
export type JobStatus = {
  finished: boolean
  success: boolean
  error: string
  output?: any
  duration?: number
  executeId?: string
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * Waits for `work`, but `ms` at most, and never rejects: an rc call has no time limit of its own, and a step of
 * quitting must not wait on one for ever. True when the work ended in time (well or not), false when the time ran out
 * (the work is then left to itself). No timer stays behind once the work has ended.
 */
export function atMost(work: PromiseLike<unknown> | undefined, ms: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), ms)
    const done = (): void => {
      clearTimeout(timer)
      resolve(true)
    }
    Promise.resolve(work).then(done, done)
  })
}

/** Consecutive failed status reads after which a job is not followed any longer. */
const MAX_FAILED_READS = 5

/**
 * Polls an async job until it finishes. `shouldStop` lets the caller cancel the job. A status read that fails is read
 * again: the job may go on for hours, and one missed answer does not end it.
 */
export async function waitJob(
  rc: RcCaller,
  jobid: number,
  opts: { pollMs?: number; shouldStop?: () => boolean; onTick?: () => Promise<void> | void } = {}
): Promise<JobStatus & { stopped: boolean }> {
  const pollMs = opts.pollMs ?? 2000
  let failures = 0
  for (;;) {
    if (opts.shouldStop?.()) {
      await rc('job/stop', { jobid }).catch(() => undefined)
      return { finished: true, success: false, error: 'stopped', stopped: true }
    }
    let st: JobStatus
    try {
      st = await rc<JobStatus>('job/status', { jobid })
      failures = 0
    } catch (e) {
      // rclone does not have the job (it was started again): reading again would not bring it back.
      if (/job not found/i.test(String((e as Error)?.message ?? e)) || ++failures >= MAX_FAILED_READS) throw e
      await sleep(pollMs)
      continue
    }
    if (opts.onTick) await opts.onTick()
    if (st.finished) return { ...st, stopped: false }
    await sleep(pollMs)
  }
}
