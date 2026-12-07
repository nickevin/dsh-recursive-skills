/** Skill provider adding recursive nested discovery and native fs.watch invalidation. */
import { existsSync, statSync, watch, type FSWatcher } from 'node:fs'
import { access } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { DEFAULT_PRUNE_DIRS, discoverRoot, type NestedCandidate, type SkillRoot } from './discover.ts'
import { isAbsentPathError, isPrunedSegment, parseSkillFile, toSkillSummary } from './frontmatter.ts'

export interface Config {
  providerName?: string; includeDefaultRoots?: boolean; dshHome?: string; agentsHome?: string
  customSkillDirs?: string[]; bundledSkillDir?: string; maxDepth?: number; pruneDirs?: string[]
  includeFlatFiles?: boolean; watch?: boolean; watchStabilityThresholdMs?: number; watchPollIntervalMs?: number
}
export type ResolvedConfig = Required<Omit<Config, 'bundledSkillDir'>> & { bundledSkillDir: string | undefined }
export type NestedDefinition = Omit<NestedCandidate, 'rank' | 'locator' | 'depth'> & { content: string }
type Logger = { warn(message: string): void }

const assertInt = (name: string, v: number, min: number): number => {
  if (!Number.isInteger(v) || v < min) throw new TypeError(`nested-skills: ${name} must be an integer >= ${min}`)
  return v
}

export const resolveConfig = (input: Config = {}): ResolvedConfig => ({
  providerName: input.providerName ?? 'nested-filesystem',
  includeDefaultRoots: input.includeDefaultRoots ?? true,
  dshHome: resolve(input.dshHome ?? join(process.env.HOME ?? '', '.dsh')),
  agentsHome: resolve(input.agentsHome ?? join(process.env.HOME ?? '', '.agents')),
  customSkillDirs: (input.customSkillDirs ?? []).map(p => resolve(p)),
  bundledSkillDir: input.bundledSkillDir === undefined ? undefined : resolve(input.bundledSkillDir),
  maxDepth: assertInt('maxDepth', input.maxDepth ?? 8, 2),
  pruneDirs: input.pruneDirs ?? [...DEFAULT_PRUNE_DIRS],
  includeFlatFiles: input.includeFlatFiles ?? false,
  watch: input.watch ?? true,
  watchStabilityThresholdMs: assertInt('watchStabilityThresholdMs', input.watchStabilityThresholdMs ?? 200, 1),
  watchPollIntervalMs: assertInt('watchPollIntervalMs', input.watchPollIntervalMs ?? 100, 1),
})

async function findProjectRoot(cwd: string): Promise<string> {
  for (let start = resolve(cwd), cur = start; ; cur = dirname(cur)) {
    try { await access(join(cur, '.git')); return cur } catch { if (dirname(cur) === cur) return start }
  }
}

function isRelevantChange(root: SkillRoot, type: string, file: string | null, cfg: ResolvedConfig): boolean {
  if (file === null) return true
  const segs = file.split(sep).filter(Boolean), last = segs.at(-1)
  if (last === undefined || segs.length > cfg.maxDepth + 1 || (root.skipSystem && segs[0] === '.system') || segs.some(s => isPrunedSegment(s, cfg.pruneDirs))) return false
  if (segs.length === 2 && last === 'SKILL.md') return false
  return !((!cfg.includeFlatFiles && last !== 'SKILL.md' && (type === 'change' || last.endsWith('.md'))) || (cfg.includeFlatFiles && type === 'change' && !last.endsWith('.md')))
}

function resolveAnchor(rootPath: string): [dir: string, next: string] {
  for (let cur = rootPath, child = ''; ; child = basename(cur), cur = dirname(cur)) {
    try { if (statSync(cur).isDirectory()) return [cur, cur === rootPath ? '' : child] } catch { /* absent */ }
    if (dirname(cur) === cur) return [cur, child]
  }
}

interface WatchSlot { root: SkillRoot; watcher?: FSWatcher; healthy: boolean; gen: number; key?: string; cached?: NestedCandidate[] }
const slotKey = (r: SkillRoot): string => `${r.source}\0${r.rank}\0${r.skipSystem ? 1 : 0}`

export class NestedSkillProvider {
  readonly name: string
  private readonly config: ResolvedConfig
  private readonly ctx: { logger?: Logger }
  private readonly invalidate: () => void
  private readonly slots = new Map<string, WatchSlot>()
  private closing = false
  private queued = false

  constructor(ctx: { logger?: Logger }, invalidate: () => void, input: Config = {}) {
    this.ctx = ctx; this.invalidate = invalidate; this.config = resolveConfig(input); this.name = this.config.providerName
  }
  dispose(): Promise<void> { this.closing = true; for (const s of this.slots.values()) s.watcher?.close(); this.slots.clear(); return Promise.resolve() }
  private warn(msg: string): void { this.ctx.logger?.warn(`nested-skills: ${msg}`) }

  private reanchor(slot: WatchSlot, dir: string, next: string): void {
    const [nd, nc] = resolveAnchor(slot.root.path)
    if (nd === dir && nc === next) return
    this.attachWatch(slot)
    if (nc === '') this.markDirty(slot)
  }

  private attachWatch(slot: WatchSlot): void {
    slot.watcher?.close(); slot.watcher = undefined; slot.healthy = false
    const [dir, next] = resolveAnchor(slot.root.path)
    try {
      const watcher = watch(dir, { recursive: next === '', persistent: true }, (type, file) => {
        if (this.closing || slot.watcher !== watcher) return
        if (next !== '') { if (file === null || file === next) this.reanchor(slot, dir, next); return }
        const rootBase = basename(slot.root.path)
        if (file === rootBase && !existsSync(slot.root.path)) { this.attachWatch(slot); this.markDirty(slot); return }
        if (file === rootBase && !existsSync(join(slot.root.path, rootBase))) return
        if (isRelevantChange(slot.root, type, file, this.config)) this.markDirty(slot)
      })
      watcher.on('error', (err) => {
        if (this.closing || slot.watcher !== watcher) return
        slot.healthy = false; slot.watcher = undefined; watcher.close()
        this.warn(`watcher for ${slot.root.path} failed: ${String(err)}`)
        this.markDirty(slot)
      })
      slot.watcher = watcher; slot.healthy = true
      if (next !== '') this.reanchor(slot, dir, next)
    } catch (err) { this.warn(`failed to watch ${slot.root.path}: ${String(err)}`) }
  }

  private markDirty(slot: WatchSlot): void {
    slot.gen += 1; slot.cached = undefined
    if (!this.closing && !this.queued) { this.queued = true; queueMicrotask(() => { this.queued = false; if (!this.closing) this.invalidate() }) }
  }

  private async roots(cwd: string | undefined): Promise<SkillRoot[]> {
    const proj = this.config.includeDefaultRoots && cwd !== undefined ? await findProjectRoot(cwd) : undefined
    const raw: SkillRoot[] = [
      ...(proj !== undefined ? [{ path: join(proj, '.dsh/skills'), source: 'project-dsh', rank: 100 }, { path: join(proj, '.agents/skills'), source: 'project-agents', rank: 200 }] : []),
      ...this.config.customSkillDirs.map(path => ({ path, source: 'custom', rank: 300 })),
      ...(this.config.includeDefaultRoots ? [{ path: join(this.config.dshHome, 'skills'), source: 'user-dsh', rank: 400, skipSystem: true }, { path: join(this.config.agentsHome, 'skills'), source: 'user-agents', rank: 500 }] : []),
      ...(this.config.bundledSkillDir !== undefined ? [{ path: this.config.bundledSkillDir, source: 'bundled', rank: 600 }] : []),
    ]
    const seen = new Set<string>()
    return raw.filter(r => !seen.has(r.path) && Boolean(seen.add(r.path)))
  }

  async list(options: { cwd?: string; signal?: AbortSignal }): Promise<NestedCandidate[] | { candidates: NestedCandidate[]; complete: boolean }> {
    options.signal?.throwIfAborted()
    const roots = await this.roots(options.cwd)
    options.signal?.throwIfAborted()
    if (this.config.watch && !this.closing) {
      const wanted = new Set(roots.map(r => r.path))
      for (const [path, slot] of this.slots) if (!wanted.has(path)) { slot.watcher?.close(); this.slots.delete(path) }
    }
    let complete = true; const candidates: NestedCandidate[] = []
    for (const root of roots) {
      options.signal?.throwIfAborted()
      let slot: WatchSlot | undefined
      if (this.config.watch && !this.closing) {
        slot = this.slots.get(root.path) ?? { root, healthy: false, gen: 0 }
        slot.root = root
        this.slots.set(root.path, slot)
        if (!slot.healthy) this.attachWatch(slot)
        if (!slot.healthy) complete = false
      }
      const key = slotKey(root), gen = slot?.gen ?? -1
      if (slot?.healthy && slot.key === key && slot.cached !== undefined) { candidates.push(...slot.cached); continue }
      try {
        const discovered = await discoverRoot(root, this.name, this.config, options.signal, (p, e) => this.warn(`file "${p}" skipped: ${String(e)}`))
        options.signal?.throwIfAborted()
        if (slot?.healthy && slot.gen === gen) { slot.key = key; slot.cached = discovered }
        candidates.push(...discovered)
      } catch (error) {
        options.signal?.throwIfAborted()
        if (!isAbsentPathError(error)) { complete = false; this.warn(`root "${root.path}" skipped: ${String(error)}`) }
      }
    }
    return complete ? candidates : { candidates, complete }
  }

  async get(candidate: NestedCandidate, options: { signal?: AbortSignal }): Promise<NestedDefinition | undefined> {
    try {
      const parsed = await parseSkillFile(candidate.locator.path, options.signal)
      return parsed === undefined ? undefined : { ...toSkillSummary(parsed, candidate.source, this.name, candidate.locator.directory), content: parsed.content }
    } catch (error) {
      if (options.signal?.aborted) throw error
      this.warn(`skill "${candidate.locator.path}" skipped: ${String(error)}`)
      return undefined
    }
  }
}
