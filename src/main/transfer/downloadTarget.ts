// Where an asked-for download goes: straight into the folder the user chose in the settings, or after asking.

/** Direct only when a folder is chosen and still is a folder (a missing one, or one that cannot be checked, asks). */
export async function downloadChoice(
  dir: string | null,
  isDir: (p: string) => Promise<boolean>
): Promise<{ kind: 'direct'; dir: string } | { kind: 'ask' }> {
  if (!dir) return { kind: 'ask' }
  try {
    return (await isDir(dir)) ? { kind: 'direct', dir } : { kind: 'ask' }
  } catch {
    return { kind: 'ask' }
  }
}
