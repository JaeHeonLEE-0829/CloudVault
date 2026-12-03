// Upload requests waiting for the user's confirmation in the window; only in memory.
export type UploadRequest = { id: string; paths: string[]; note?: string; createdAt: number }

export class UploadRequests {
  private readonly items = new Map<string, UploadRequest>()

  add(paths: string[], note: string | undefined, now: number, newId: () => string): UploadRequest {
    const req: UploadRequest = { id: newId(), paths, note, createdAt: now }
    this.items.set(req.id, req)
    return req
  }

  get(id: string): UploadRequest | undefined {
    return this.items.get(id)
  }

  /** get + remove (confirm). */
  take(id: string): UploadRequest | undefined {
    const req = this.items.get(id)
    this.items.delete(id)
    return req
  }

  drop(id: string): void {
    this.items.delete(id)
  }

  dropAll(): void {
    this.items.clear()
  }

  ids(): string[] {
    return [...this.items.keys()]
  }
}
