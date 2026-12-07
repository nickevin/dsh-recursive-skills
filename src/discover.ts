/** Recursive nested SKILL.md discovery (depth >= 2). */
import { readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isAbsentPathError, isPrunedSegment, parseSkillFile, toSkillSummary, type InvocationPolicy } from './frontmatter.ts'

export interface SkillRoot { path: string; source: string; rank: number; skipSystem?: boolean }
export interface LocalLocator { path: string; directory: string }
export interface DiscoveryConfig { maxDepth: number; pruneDirs: readonly string[]; includeFlatFiles: boolean }
export interface NestedCandidate {
  name: string; description: string; whenToUse?: string; invocation: InvocationPolicy; metadata?: Record<string, unknown>
  provider: string; source: string; rank: number; locator: LocalLocator; resourceBase: { kind: 'directory'; path: string }; path: string; depth: number
}
export const DEFAULT_PRUNE_DIRS = ['.git', 'node_modules', '.system', 'vendor', '.cache', 'dist', 'build', 'coverage']
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

export async function discoverRoot(
  root: SkillRoot, provider: string, config: DiscoveryConfig, signal?: AbortSignal, onInvalid?: (path: string, error: unknown) => void,
): Promise<NestedCandidate[]> {
  signal?.throwIfAborted()
  if (!(config.maxDepth >= 2)) return []
  let rootReal: string
  try { rootReal = await realpath(root.path) } catch (error) {
    if (isAbsentPathError(error)) return []
    throw error
  }
  const candidates: NestedCandidate[] = [], visitedDirs = new Set<string>([rootReal]), seenFiles = new Set<string>(), pruneSet = new Set(config.pruneDirs)

  async function addSkill(filePath: string, realFile: string, dir: string, depth: number): Promise<void> {
    if (seenFiles.has(realFile)) return
    seenFiles.add(realFile)
    try {
      const parsed = await parseSkillFile(filePath, signal, true)
      if (parsed !== undefined) candidates.push({ ...toSkillSummary(parsed, root.source, provider, dir), rank: root.rank, locator: { path: filePath, directory: dir }, depth })
    } catch (error) {
      if (signal?.aborted) throw error
      onInvalid?.(filePath, error)
    }
  }

  async function walk(dir: string, canonDir: string, depth: number): Promise<void> {
    signal?.throwIfAborted()
    if (!(depth <= config.maxDepth)) return
    let entries
    try { entries = await readdir(dir, { withFileTypes: true, encoding: 'utf8' }) } catch (error) {
      if (isAbsentPathError(error)) return
      throw error
    }
    const symlinks = entries.filter(e => e.isSymbolicLink())
    if (symlinks.length > 0) entries.sort((a, b) => cmp(a.name, b.name))
    const resolved = symlinks.length > 0 ? new Map(await Promise.all(symlinks.map(async (e) => {
      try {
        const p = join(dir, e.name), [info, real] = await Promise.all([stat(p), realpath(p)])
        return [e.name, info.isDirectory() ? { t: 'd', r: real } : info.isFile() ? { t: 'f', r: real } : undefined] as const
      } catch { return [e.name, undefined] as const }
    }))) : undefined

    const tasks: Promise<void>[] = []
    for (const entry of entries) {
      const child = join(dir, entry.name), sym = resolved?.get(entry.name)
      const type = entry.isDirectory() ? 'd' : entry.isFile() ? 'f' : sym?.t, canon = sym?.r ?? join(canonDir, entry.name)
      if (type === 'f' && depth >= 2 && (entry.name === 'SKILL.md' || (config.includeFlatFiles && entry.name.endsWith('.md') && !isPrunedSegment(entry.name, pruneSet)))) {
        tasks.push(addSkill(child, canon, dir, depth))
      } else if (type === 'd' && depth < config.maxDepth && !(root.skipSystem && entry.name === '.system') && !isPrunedSegment(entry.name, pruneSet) && !visitedDirs.has(canon)) {
        visitedDirs.add(canon)
        tasks.push(walk(child, canon, depth + 1))
      }
    }
    if (tasks.length > 0) await Promise.all(tasks)
  }

  await walk(root.path, rootReal, 0)
  return candidates.sort((a, b) => cmp(a.locator.path, b.locator.path))
}
