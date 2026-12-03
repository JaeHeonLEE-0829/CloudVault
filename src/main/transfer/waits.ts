// The transfer queue's waits that end early. Each one looks whether it is meant to end whenever interrupt() is called.

export class Waits {
  private looks = new Set<() => void>()

  /** Something that can end a wait changed: every waiting look checks again. */
  interrupt(): void {
    for (const look of [...this.looks]) look()
  }

  /** Sleep that ends early once `over` holds: it looks whenever interrupt() is called. */
  sleepUntil(ms: number, over: () => boolean): Promise<void> {
    if (over()) return Promise.resolve()
    return new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer)
        this.looks.delete(look)
        resolve()
      }
      const look = (): void => {
        if (over()) wake()
      }
      const timer = setTimeout(wake, ms)
      this.looks.add(look)
    })
  }

  /**
   * The work's result, or undefined as soon as `halted` holds. Work that can not be cancelled at once (a pre-check:
   * its content comparison stops only at its next look) is then abandoned: whatever it ends with is ignored,
   * including a failure because rclone went away while the app quits.
   */
  unlessHalted<T>(work: Promise<T>, halted: () => boolean): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const look = (): void => {
        if (!halted()) return
        this.looks.delete(look)
        resolve(undefined)
      }
      work.then(
        (value) => {
          this.looks.delete(look)
          resolve(value)
        },
        (e) => {
          this.looks.delete(look)
          reject(e)
        }
      )
      this.looks.add(look)
      look()
    })
  }

  /** Resolves once `over` holds; it is looked at on interrupt() (and at once when it already holds). */
  until(over: () => boolean): Promise<void> {
    if (over()) return Promise.resolve()
    return new Promise((resolve) => {
      const look = (): void => {
        if (!over()) return
        this.looks.delete(look)
        resolve()
      }
      this.looks.add(look)
    })
  }
}
