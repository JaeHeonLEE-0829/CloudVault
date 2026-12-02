// Renders icon SVGs at exact pixel sizes with headless Edge into one transparent sheet; crop.ps1 then cuts each
// image out to its own PNG. Usage: node render.mjs <icon dir> <jobs json>   jobs: [{ name, svg, size }]
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'

const [dir, jobsFile] = process.argv.slice(2)
const jobs = JSON.parse(readFileSync(jobsFile, 'utf8'))
let x = 0
const placed = jobs.map((j) => {
  const p = { ...j, x, y: 0 }
  x += j.size + 8
  return p
})
const width = x
const height = Math.max(...jobs.map((j) => j.size))
const imgs = placed
  .map((p) => `<img src="src/${p.svg}" style="position:absolute;left:${p.x}px;top:0;width:${p.size}px;height:${p.size}px">`)
  .join('\n')
writeFileSync(
  path.join(dir, 'sheet.html'),
  `<!doctype html><html><head><style>html,body{margin:0;background:transparent;overflow:hidden}</style></head><body>${imgs}</body></html>`
)
mkdirSync(path.join(dir, 'out'), { recursive: true })
const shot = path.join(dir, 'out', 'sheet.png')
const url = 'file:///' + path.join(dir, 'sheet.html').split(path.sep).join('/')
execFileSync(
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--default-background-color=00000000',
    `--user-data-dir=${path.join(dir, 'edge-profile')}`,
    `--window-size=${width},${height}`,
    `--screenshot=${shot}`,
    url
  ],
  { stdio: 'ignore' }
)
writeFileSync(path.join(dir, 'out', 'regions.json'), JSON.stringify(placed))
console.log(`sheet ${width}x${height}, ${placed.length} images`)
