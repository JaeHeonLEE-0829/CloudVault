// Test builds (시험판): every push to main becomes a GitHub prerelease (.github/workflows/test-build.yml).
//   node scripts/trialBuild.mjs plan           tag=… and version=… of this commit; nothing when it has a version tag
//   node scripts/trialBuild.mjs notes <file>   the release text: the commit titles since the last version tag
//   node scripts/trialBuild.mjs old            from `gh release list --json tagName,isPrerelease` on stdin, the test
//                                              tags to remove
// The choosing is pure and tested (tests/trial-build.test.ts).
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { semverOf } from './releasePlan.mjs'

const KEEP = 15

const numbers = (text) => text.split('.').map(Number)
const newestFirst = (a, b) => {
  const [x, y] = [numbers(a), numbers(b)]
  return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]
}
const isOfficial = (tag) => tag.startsWith('v') && semverOf(tag) !== null

/** The newest version tag (`v13.30`), or null. */
export function lastOfficial(tags) {
  return tags.filter(isOfficial).sort((a, b) => newestFirst(semverOf(a), semverOf(b)))[0] ?? null
}

/** v13.30 and 5 commits after it → 13.30.5; null when the commit itself has a version tag (that is a release). */
export function trialVersion({ headTags, last, commits }) {
  if (headTags.some(isOfficial)) return null
  const [major, minor, patch] = numbers(semverOf(last))
  return `${major}.${minor}.${patch + commits}`
}

/** The test tags beyond the newest `keep`. Only a prerelease named test-X.Y.Z is ever picked. */
export function oldTrials(releases, keep = KEEP) {
  return releases
    .filter((r) => r.isPrerelease === true && /^test-\d+\.\d+\.\d+$/.test(r.tagName))
    .map((r) => r.tagName.slice('test-'.length))
    .sort(newestFirst)
    .slice(keep)
    .map((v) => `test-${v}`)
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).split('\n').filter(Boolean)

function main([command, file]) {
  if (command === 'old') {
    for (const tag of oldTrials(JSON.parse(fs.readFileSync(0, 'utf8')))) console.log(tag)
    return
  }
  const last = lastOfficial(git('tag', '--merged', 'HEAD'))
  if (!last) throw new Error('no version tag in the history')
  if (command === 'plan') {
    const commits = Number(git('rev-list', '--count', `${last}..HEAD`)[0])
    const version = trialVersion({ headTags: git('tag', '--points-at', 'HEAD'), last, commits })
    if (version) console.log(`tag=test-${version}\nversion=${version}`)
  } else if (command === 'notes' && file) {
    const titles = git('log', '--no-merges', '--format=- %s', `${last}..HEAD`)
    fs.writeFileSync(file, `${last} 뒤에 바뀐 내용\n\n${titles.join('\n')}\n`)
  } else throw new Error('usage: node scripts/trialBuild.mjs plan | notes <file> | old')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
