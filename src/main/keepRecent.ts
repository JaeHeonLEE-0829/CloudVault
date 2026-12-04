// Holds on to the last few objects that must stay alive until something happens to them: the notifications on show.
// A Notification that nothing refers to can be collected, and a click on it a while later then does nothing.

export class KeptRecent<T> {
  private held: { item: T }[] = []

  constructor(private max: number) {}

  /** Holds `item`; the oldest goes once there are more than the limit. Returns what lets this one go. */
  keep(item: T): () => void {
    const slot = { item }
    this.held.push(slot)
    if (this.held.length > this.max) this.held.shift()
    return () => {
      const i = this.held.indexOf(slot)
      if (i >= 0) this.held.splice(i, 1)
    }
  }

  /** What is held now, oldest first. */
  get items(): T[] {
    return this.held.map((s) => s.item)
  }
}
