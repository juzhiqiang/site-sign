import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractChangelogSection } from './release-utils.mjs'

const currentDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(currentDir, '..')

const args = process.argv.slice(2)
let version = ''
let outputPath = ''

for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--output' && args[i + 1]) {
    outputPath = args[i + 1]
    i += 1
  } else if (!version) {
    version = args[i]
  }
}

if (!version) {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  version = pkg.version
}

const changelogPath = path.join(repoRoot, 'CHANGELOG.md')
const changelog = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, 'utf8') : ''
const section = extractChangelogSection(changelog, version)

if (outputPath) {
  fs.writeFileSync(outputPath, section ? `${section}\n` : '', 'utf8')
} else if (section) {
  process.stdout.write(`${section}\n`)
}
