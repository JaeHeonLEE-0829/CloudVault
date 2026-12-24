// Types for trialBuild.mjs (the tests import it).
export function lastOfficial(tags: string[]): string | null
export function trialVersion(input: { headTags: string[]; last: string; commits: number }): string | null
export function oldTrials(releases: { tagName: string; isPrerelease: boolean }[], keep?: number): string[]
