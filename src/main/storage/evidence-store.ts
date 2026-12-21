import fs from 'fs'
import fsPromises from 'fs/promises'
import path from 'path'
import type { RunRecord } from '../../shared/types'

function isValidEvidenceFileName(fileName: string): boolean {
  return Boolean(
    fileName && fileName === path.basename(fileName) && /^[a-zA-Z0-9._-]+\.png$/.test(fileName)
  )
}

export function readEvidenceImageDataUrl(evidenceDir: string, fileName: string): string | null {
  if (!isValidEvidenceFileName(fileName)) return null
  const fullPath = path.join(evidenceDir, fileName)
  try {
    if (!fs.existsSync(fullPath)) return null
    const buf = fs.readFileSync(fullPath)
    return `data:image/png;base64,${buf.toString('base64')}`
  } catch {
    return null
  }
}

export async function readEvidenceImageDataUrlAsync(
  evidenceDir: string,
  fileName: string
): Promise<string | null> {
  if (!isValidEvidenceFileName(fileName)) return null
  const fullPath = path.join(evidenceDir, fileName)
  try {
    const buf = await fsPromises.readFile(fullPath)
    return `data:image/png;base64,${buf.toString('base64')}`
  } catch {
    return null
  }
}

function collectReferencedEvidence(runs: readonly RunRecord[]): Set<string> {
  const referenced = new Set<string>()
  for (const run of runs) {
    for (const res of run.results) {
      if (res.evidence?.screenshotFile) {
        referenced.add(res.evidence.screenshotFile)
      }
    }
  }
  return referenced
}

export function pruneOrphanedEvidenceSync(evidenceDir: string, runs: readonly RunRecord[]): void {
  try {
    if (!fs.existsSync(evidenceDir)) return
    const referenced = collectReferencedEvidence(runs)
    const files = fs.readdirSync(evidenceDir)
    for (const file of files) {
      if (!file.endsWith('.png') || referenced.has(file)) continue
      try {
        fs.unlinkSync(path.join(evidenceDir, file))
      } catch {
        // ignore cleanup failure
      }
    }
  } catch {
    // ignore missing evidence directory
  }
}

export async function pruneOrphanedEvidenceAsync(
  evidenceDir: string,
  runs: readonly RunRecord[]
): Promise<void> {
  try {
    const files = await fsPromises.readdir(evidenceDir)
    const referenced = collectReferencedEvidence(runs)
    const removals: Promise<void>[] = []
    for (const file of files) {
      if (!file.endsWith('.png') || referenced.has(file)) continue
      removals.push(fsPromises.unlink(path.join(evidenceDir, file)).catch(() => {}))
    }
    if (removals.length > 0) {
      await Promise.all(removals)
    }
  } catch {
    // ignore missing evidence directory
  }
}
