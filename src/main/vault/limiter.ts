// Runs at most `max` jobs at a time; the others wait their turn, in the order they were asked for.

export function limiter(max: number): <T>(job: () => Promise<T>) => Promise<T> {
  let running = 0
  const waiting: (() => void)[] = []
  const next = (): void => {
    const start = waiting.shift()
    if (start) start()
    else running--
  }
  return <T>(job: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = (): void => {
        // A job that throws at once (not a rejected promise) must not leave its place taken.
        Promise.resolve()
          .then(job)
          .then(resolve, reject)
          .finally(next)
      }
      if (running < max) {
        running++
        run()
      } else waiting.push(run)
    })
}
