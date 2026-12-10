import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluateReleaseEligibility } from './release-utils.mjs'

const currentDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(currentDir, '..')

const pkgPath = path.join(repoRoot, 'package.json')
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))

const rawTags = execFileSync('git', ['tag', '--list'], {
  cwd: repoRoot,
  encoding: 'utf8'
})
const existingTags = rawTags
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean)

const result = evaluateReleaseEligibility(pkg.version, existingTags)

console.log(`[release-gate] package.json version : ${result.version || '(empty)'}`)
console.log(`[release-gate] target tag           : ${result.tag || '(none)'}`)
console.log(`[release-gate] latest existing tag  : ${result.latestTag || '(none)'}`)
console.log(`[release-gate] prerelease           : ${result.isPrerelease}`)
console.log(`[release-gate] should_release       : ${result.shouldRelease}`)
console.log(`[release-gate] reason               : ${result.reason}`)

const singleLine = (value) => String(value ?? '').replace(/\r?\n/g, ' ')

if (process.env.GITHUB_OUTPUT) {
  const outputs = [
    `should_release=${result.shouldRelease ? 'true' : 'false'}`,
    `version=${singleLine(result.version)}`,
    `tag=${singleLine(result.tag)}`,
    `is_prerelease=${result.isPrerelease ? 'true' : 'false'}`,
    `latest_tag=${singleLine(result.latestTag)}`,
    `reason=${singleLine(result.reason)}`
  ].join('\n')
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `${outputs}\n`, 'utf8')
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const statusBadge = result.shouldRelease ? '触发自动打包与发布' : '跳过自动打包'
  const summary = [
    '### 自动发布版本检查',
    '',
    `- **结论**: ${statusBadge}`,
    `- **当前 \`package.json\` 版本**: \`${result.version || 'N/A'}\``,
    `- **目标 Tag**: \`${result.tag || 'N/A'}\``,
    `- **仓库最新已有 Tag**: \`${result.latestTag || '无'}\``,
    `- **说明**: ${result.reason}`,
    ''
  ].join('\n')
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`, 'utf8')
}
