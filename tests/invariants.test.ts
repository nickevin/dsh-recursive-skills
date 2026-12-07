/**
 * Property tests for all discovery & provider invariants documented in INVARIANTS.md.
 * Every fixed bug has a regression property trying to falsify its contract.
 */

import { afterEach, describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { discoverRoot, type DiscoveryConfig, type SkillRoot } from '../src/discover.ts'
import { isSkillName, parseSkillFile } from '../src/frontmatter.ts'
import { NestedSkillProvider, resolveConfig } from '../src/provider.ts'

const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nested-prop-'))
  tempDirs.push(dir)
  return dir
}

const config: DiscoveryConfig = {
  maxDepth: 6,
  pruneDirs: ['.git', 'node_modules', '.system', 'vendor', '.cache', 'dist', 'build', 'coverage'],
  includeFlatFiles: false,
}

interface TreeSpec {
  segments: string[]
  kind: 'skill' | 'pruned' | 'hidden' | 'hiddenFlat' | 'malformed' | 'emptyBody' | 'empty'
  name: string
}

const segmentArb = fc.stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,5}$/)
const nameArb = fc.stringMatching(/^[a-z][a-z0-9]{0,3}(?:-[a-z0-9]{1,3}){0,2}$/)

const treeArb = fc.array(
  fc.record({
    segments: fc.array(segmentArb, { minLength: 0, maxLength: 3 }),
    kind: fc.constantFrom('skill', 'pruned', 'hidden', 'hiddenFlat', 'malformed', 'emptyBody', 'empty') as fc.Arbitrary<TreeSpec['kind']>,
    name: nameArb,
  }),
  { minLength: 0, maxLength: 14 },
)

async function materialize(base: string, specs: TreeSpec[]): Promise<void> {
  for (const spec of specs) {
    let target = join(base, ...spec.segments)
    if (spec.kind === 'pruned') target = join(target, 'node_modules')
    if (spec.kind === 'hidden') target = join(target, '.hidden')
    if (spec.kind === 'empty') continue
    await mkdir(target, { recursive: true })
    if (spec.kind === 'hiddenFlat') {
      await writeFile(join(target, `.${spec.name}.md`), `---\nname: ${spec.name}\ndescription: hidden flat\n---\nBody\n`, 'utf8')
      continue
    }
    if (spec.kind === 'malformed') {
      const badBody = spec.name.length % 2 === 0
        ? `---\nname: ${spec.name}\ndescription: bad\ndisableModelInvocation: true\n---\nBody\n`
        : `---\n: [\n---\nBody\n`
      await writeFile(join(target, 'SKILL.md'), badBody, 'utf8')
      continue
    }
    const body = spec.kind === 'emptyBody' ? '' : `Body for ${spec.name}.\n`
    await writeFile(join(target, 'SKILL.md'), `---\nname: ${spec.name}\ndescription: property ${spec.name}\n---\n${body}`, 'utf8')
  }
}

const rootAt = (base: string, skipSystem = false): SkillRoot => ({ path: base, source: 'custom', rank: 300, skipSystem })
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!pred() && Date.now() < deadline) await new Promise(r => setTimeout(r, 25))
}

describe('I1/I2 — depth bounds (including NaN and invalid maxDepth)', () => {
  it('never emits a candidate outside [2, maxDepth] and handles NaN/negative bounds', async () => {
    const boundArb = fc.oneof(fc.constant(NaN), fc.integer({ min: -3, max: 1 }), fc.integer({ min: 2, max: 6 }))
    await fc.assert(fc.asyncProperty(treeArb, boundArb, async (specs, maxDepth) => {
      const base = await tempDir()
      await materialize(base, specs)
      const candidates = await discoverRoot(rootAt(base), 'p', { ...config, maxDepth })
      if (!(maxDepth >= 2)) {
        expect(candidates).toEqual([])
      } else {
        for (const c of candidates) {
          expect(c.depth).toBeGreaterThanOrEqual(2)
          expect(c.depth).toBeLessThanOrEqual(maxDepth)
        }
      }
    }), { numRuns: 20 })
  })
})

describe('I3/I4 — uniqueness, symlink-cycle safety, root dedup, and code-point order', () => {
  it('deduplicates symlink loops/aliases and sorts strictly by code point', async () => {
    await fc.assert(fc.asyncProperty(treeArb, fc.boolean(), async (specs, addCycle) => {
      const base = await tempDir()
      await materialize(base, specs)
      const aliasTarget = join(base, 'cat', 'orig')
      await mkdir(aliasTarget, { recursive: true })
      await writeFile(join(aliasTarget, 'SKILL.md'), '---\nname: sym-skill\ndescription: symlinked\n---\nBody.\n', 'utf8')
      await symlink(aliasTarget, join(base, 'cat', 'alias-link')).catch(() => {})
      if (addCycle) await symlink(base, join(aliasTarget, 'loop-link')).catch(() => {})

      const first = await discoverRoot(rootAt(base), 'p', config)
      const second = await discoverRoot(rootAt(base), 'p', config)
      const paths = first.map(c => c.locator.path)
      expect(second.map(c => c.locator.path)).toEqual(paths)
      expect(new Set(paths).size).toBe(paths.length)
      const realPaths = await Promise.all(paths.map(p => realpath(p)))
      expect(new Set(realPaths).size).toBe(realPaths.length)
      expect(paths).toEqual([...paths].sort(cmp))
    }), { numRuns: 15 })
  })

  it('deduplicates overlapping project/custom/user roots in NestedSkillProvider.list', async () => {
    await fc.assert(fc.asyncProperty(nameArb, async (skillName) => {
      const base = await tempDir()
      const dshSkills = join(base, '.dsh', 'skills', 'cat', skillName)
      await mkdir(join(base, '.git'), { recursive: true })
      await mkdir(dshSkills, { recursive: true })
      await writeFile(join(dshSkills, 'SKILL.md'), `---\nname: ${skillName}\ndescription: dedup\n---\nBody\n`, 'utf8')
      const provider = new NestedSkillProvider({}, () => {}, {
        includeDefaultRoots: true,
        dshHome: join(base, '.dsh'),
        agentsHome: join(base, '.agents'),
        customSkillDirs: [join(base, '.dsh', 'skills'), join(base, '.dsh', 'skills')],
        watch: false,
      })
      const listed = await provider.list({ cwd: base })
      const candidates = Array.isArray(listed) ? listed : listed.candidates
      const paths = candidates.map(c => c.locator.path)
      expect(new Set(paths).size).toBe(paths.length)
      expect(candidates.filter(c => c.name === skillName).length).toBe(1)
    }), { numRuns: 10 })
  })
})

describe('I5 — prune, hidden, and skipSystem boundaries (including includeFlatFiles)', () => {
  it('never emits pruned, hidden, or .system paths even with includeFlatFiles=true', async () => {
    await fc.assert(fc.asyncProperty(treeArb, fc.boolean(), async (specs, skipSystem) => {
      const base = await tempDir()
      await materialize(base, specs)
      await mkdir(join(base, '.system', 'nested'), { recursive: true })
      await writeFile(join(base, '.system', 'nested', 'SKILL.md'), '---\nname: sys-sk\ndescription: sys\n---\nBody\n', 'utf8')
      const localCfg: DiscoveryConfig = { ...config, pruneDirs: skipSystem ? [] : config.pruneDirs, includeFlatFiles: true }
      const candidates = await discoverRoot(rootAt(base, skipSystem), 'p', localCfg)
      for (const c of candidates) {
        const segments = relative(base, c.locator.path).split(sep)
        for (const s of segments) {
          expect(localCfg.pruneDirs).not.toContain(s)
          expect(s.startsWith('.') && s !== '.dsh' && s !== '.agents').toBe(false)
          if (skipSystem) expect(s).not.toBe('.system')
        }
      }
    }), { numRuns: 15 })
  })
})

describe('I6/I7/I8 — valid identity, fault isolation, and resource base', () => {
  it('skips malformed files without dropping valid siblings', async () => {
    await fc.assert(fc.asyncProperty(treeArb, nameArb, async (specs, validName) => {
      const base = await tempDir()
      await materialize(base, specs)
      const goodDir = join(base, 'zz-good', validName)
      await mkdir(goodDir, { recursive: true })
      await writeFile(join(goodDir, 'SKILL.md'), `---\nname: ${validName}\ndescription: valid sibling\n---\nBody\n`, 'utf8')
      const warnings: string[] = []
      const root = rootAt(base)
      const candidates = await discoverRoot(root, 'nested-fs', config, undefined, p => warnings.push(p))
      expect(candidates.some(c => c.name === validName)).toBe(true)
      for (const c of candidates) {
        expect(isSkillName(c.name)).toBe(true)
        expect(c.description.length).toBeGreaterThan(0)
        expect(c.source).toBe(root.source)
        expect(c.rank).toBe(root.rank)
        expect(c.provider).toBe('nested-fs')
        expect(c.resourceBase.path).toBe(c.locator.directory)
        expect(c.locator.path).toBe(join(c.resourceBase.path, 'SKILL.md'))
      }
    }), { numRuns: 15 })
  })
})

describe('I9 — load round trip (including empty body and >4KB body)', () => {
  it('loads every candidate including empty-body and large-body skills', async () => {
    await fc.assert(fc.asyncProperty(treeArb, fc.boolean(), async (specs, largeBody) => {
      const base = await tempDir()
      await materialize(base, specs)
      if (largeBody) {
        const big = join(base, 'big', 'sub')
        await mkdir(big, { recursive: true })
        await writeFile(join(big, 'SKILL.md'), `---\nname: big-body\ndescription: large body\n---\n\n${'line\n'.repeat(1200)}`, 'utf8')
      }
      const candidates = await discoverRoot(rootAt(base), 'nested-fs', config)
      if (candidates.length === 0) return
      const provider = new NestedSkillProvider({}, () => {}, { ...resolveConfig(), includeDefaultRoots: false, watch: false })
      for (const c of candidates) {
        const loaded = await provider.get(c, {})
        expect(loaded).toBeDefined()
        expect(loaded!.name).toBe(c.name)
        expect(loaded!.description).toBe(c.description)
        expect(typeof loaded!.content).toBe('string')
      }
    }), { numRuns: 15 })
  })
})

describe('I10/I11 — immediate abort and absent/file roots', () => {
  it('rejects pre-aborted signals before findProjectRoot or watcher setup', async () => {
    const base = await tempDir()
    await mkdir(join(base, '.git'), { recursive: true })
    await materialize(base, [{ segments: ['a', 'b'], kind: 'skill', name: 'abort-me' }])
    const controller = new AbortController()
    controller.abort()
    await expect(discoverRoot(rootAt(base), 'p', config, controller.signal)).rejects.toThrow()
    let invalidated = 0
    const provider = new NestedSkillProvider({}, () => { invalidated += 1 }, { includeDefaultRoots: true, customSkillDirs: [base], watch: true })
    await expect(provider.list({ cwd: base, signal: controller.signal })).rejects.toThrow()
    expect(invalidated).toBe(0)
    await provider.dispose()
  })

  it('returns empty for absent or regular-file roots', async () => {
    const base = await tempDir()
    expect(await discoverRoot(rootAt(join(base, 'missing')), 'p', config)).toEqual([])
    const fileRoot = join(base, 'not-a-dir')
    await writeFile(fileRoot, 'hello', 'utf8')
    expect(await discoverRoot(rootAt(fileRoot), 'p', config)).toEqual([])
  })
})

describe('I12 — watch invalidation, ancestor watch, cache consistency, and disposal', () => {
  it('invalidates on nested create/edit/delete and missing-root creation, and stays silent after dispose', async () => {
    const base = await tempDir()
    const missingRoot = join(base, 'future', 'skills')
    let invalidations = 0
    const provider = new NestedSkillProvider({}, () => { invalidations += 1 }, { includeDefaultRoots: false, customSkillDirs: [missingRoot], watch: true })

    expect(await provider.list({})).toEqual([])
    const nested = join(missingRoot, 'cat', 'late-skill')
    await mkdir(nested, { recursive: true })
    await writeFile(join(nested, 'SKILL.md'), '---\nname: late-skill\ndescription: v1\n---\nBody 1\n', 'utf8')

    await waitFor(() => invalidations > 0)
    expect(invalidations).toBeGreaterThan(0)
    const listed1 = await provider.list({})
    const cands1 = Array.isArray(listed1) ? listed1 : listed1.candidates
    expect(cands1.map(c => `${c.name}:${c.description}`)).toEqual(['late-skill:v1'])

    const beforeEdit = invalidations
    await writeFile(join(nested, 'SKILL.md'), '---\nname: late-skill\ndescription: v2\n---\nBody 2\n', 'utf8')
    await waitFor(() => invalidations > beforeEdit)
    expect(invalidations).toBeGreaterThan(beforeEdit)
    const listed2 = await provider.list({})
    const cands2 = Array.isArray(listed2) ? listed2 : listed2.candidates
    expect(cands2.map(c => `${c.name}:${c.description}`)).toEqual(['late-skill:v2'])

    await provider.dispose()
    await provider.dispose()
    const afterDispose = invalidations
    await writeFile(join(nested, 'SKILL.md'), '---\nname: late-skill\ndescription: v3\n---\nBody 3\n', 'utf8')
    await new Promise(r => setTimeout(r, 150))
    expect(invalidations).toBe(afterDispose)
  })

  it('ignores depth-1 upstream edits and invalidates on recursive directory removal', async () => {
    const base = await tempDir()
    const top = join(base, 'top-skill')
    const deep = join(base, 'cat', 'deep-skill')
    await mkdir(top, { recursive: true })
    await mkdir(deep, { recursive: true })
    await writeFile(join(top, 'SKILL.md'), '---\nname: top-skill\ndescription: top\n---\nTop\n', 'utf8')
    await writeFile(join(deep, 'SKILL.md'), '---\nname: deep-skill\ndescription: deep\n---\nDeep\n', 'utf8')

    let invalidations = 0
    const provider = new NestedSkillProvider({}, () => { invalidations += 1 }, { includeDefaultRoots: false, customSkillDirs: [base], watch: true })
    const initial = await provider.list({})
    expect((Array.isArray(initial) ? initial : initial.candidates).map(c => c.name)).toEqual(['deep-skill'])

    // Allow macOS FSEvents kernel ring buffer to flush initial fixture-creation events.
    await new Promise(r => setTimeout(r, 150))
    const beforeTop = invalidations
    await writeFile(join(top, 'SKILL.md'), '---\nname: top-skill\ndescription: top2\n---\nTop 2\n', 'utf8')
    await new Promise(r => setTimeout(r, 150))
    expect(invalidations).toBe(beforeTop)

    await rm(join(base, 'cat'), { recursive: true, force: true })
    await waitFor(() => invalidations > beforeTop)
    expect(invalidations).toBeGreaterThan(beforeTop)
    const afterRm = await provider.list({})
    expect(Array.isArray(afterRm) ? afterRm : afterRm.candidates).toEqual([])
    await provider.dispose()
  })
})

describe('I13 — frontmatter fast-path equivalence vs yaml.parse', () => {
  it('matches yaml.parse across arbitrary frontmatter fields and headerOnly reads', async () => {
    const valArb = fc.oneof(
      fc.stringMatching(/^[a-zA-Z0-9 ._/-]{1,20}$/),
      fc.constantFrom('a: b', 'foo:', '- item', '"quoted: #val"', "'single'", 'true', 'yes', 'off', '0x10', '-1.5', '123', 'line # comment', 'x'.repeat(4200)),
    )
    const fmArb = fc.record({
      name: nameArb,
      description: valArb,
      whenToUse: fc.option(valArb, { nil: undefined }),
      disableModel: fc.option(fc.constantFrom('true', 'false', '"yes"', '0', '1'), { nil: undefined }),
      userInvocable: fc.option(fc.constantFrom('true', 'false', '"no"', 'off', 'on'), { nil: undefined }),
      withMetadata: fc.boolean(),
      crlf: fc.boolean(),
      body: fc.stringOf(fc.constantFrom('a', 'b', '\n', ' '), { minLength: 0, maxLength: 60 }),
    })

    await fc.assert(fc.asyncProperty(fmArb, async (spec) => {
      const base = await tempDir()
      const file = join(base, 'SKILL.md')
      const lines = [
        `name: ${spec.name}`,
        `description: ${spec.description}`,
        ...(spec.whenToUse !== undefined ? [`whenToUse: ${spec.whenToUse}`] : []),
        ...(spec.disableModel !== undefined ? [`disable-model-invocation: ${spec.disableModel}`] : []),
        ...(spec.userInvocable !== undefined ? [`user-invocable: ${spec.userInvocable}`] : []),
        ...(spec.withMetadata ? ['metadata:', '  owner: team'] : []),
      ]
      const yaml = lines.join('\n') + '\n'
      const nl = spec.crlf ? '\r\n' : '\n'
      await writeFile(file, ['---', ...lines, '---', spec.body].join(nl), 'utf8')

      let oracle: unknown
      let oracleThrows = false
      try { oracle = parseYaml(yaml) } catch { oracleThrows = true }

      if (oracleThrows) {
        await expect(parseSkillFile(file, undefined, true)).rejects.toThrow()
        return
      }
      const data = oracle as Record<string, unknown>
      const parsedHeader = await parseSkillFile(file, undefined, true)
      const parsedFull = await parseSkillFile(file, undefined, false)
      if (typeof data.name !== 'string' || !isSkillName(data.name) || typeof data.description !== 'string' || data.description.length === 0) {
        expect(parsedHeader).toBeUndefined()
        expect(parsedFull).toBeUndefined()
      } else {
        expect(parsedHeader?.name).toBe(data.name)
        expect(parsedHeader?.description).toBe(data.description)
        expect(parsedHeader?.whenToUse).toBe(typeof data.whenToUse === 'string' && data.whenToUse.length > 0 ? data.whenToUse : undefined)
        expect(parsedHeader?.invocation).toEqual(parsedFull?.invocation)
        expect(parsedHeader?.metadata).toEqual(parsedFull?.metadata)
        expect(parsedFull?.content).toBe(spec.body.trim())
      }
    }), { numRuns: 100 })
  })
})
