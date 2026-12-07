import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NestedSkillProvider, resolveConfig } from '../src/provider.ts'

const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nested-provider-'))
  tempDirs.push(dir)
  return dir
}

async function writeSkill(dir: string, name: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} description\n---\n\nBody for ${name}.\n`, 'utf8')
}

function provider(config: Parameters<typeof resolveConfig>[0] = {}): NestedSkillProvider {
  return new NestedSkillProvider({}, () => {}, { watch: false, includeDefaultRoots: false, ...config })
}

describe('resolveConfig', () => {
  it('applies documented defaults', () => {
    const config = resolveConfig()
    expect(config.providerName).toBe('nested-filesystem')
    expect(config.maxDepth).toBe(8)
    expect(config.includeFlatFiles).toBe(false)
    expect(config.watch).toBe(true)
  })

  it('rejects invalid depth and watcher values', () => {
    expect(() => resolveConfig({ maxDepth: 1 })).toThrow(/maxDepth/)
    expect(() => resolveConfig({ maxDepth: 2.5 })).toThrow(/maxDepth/)
    expect(() => resolveConfig({ watchPollIntervalMs: 0 })).toThrow(/watchPollIntervalMs/)
  })
})

describe('NestedSkillProvider', () => {
  it('lists nested skills from custom roots and loads their bodies', async () => {
    const custom = await tempDir()
    await writeSkill(join(custom, 'category', 'tool-skill'), 'tool-skill')

    const instance = provider({ customSkillDirs: [custom] })
    const listed = await instance.list({})
    const candidates = Array.isArray(listed) ? listed : listed.candidates
    expect(candidates.map(candidate => candidate.name)).toEqual(['tool-skill'])

    const loaded = await instance.get(candidates[0]!, {})
    expect(loaded).toMatchObject({
      name: 'tool-skill',
      provider: 'nested-filesystem',
      source: 'custom',
      content: 'Body for tool-skill.',
    })
  })

  it('reports complete discovery when all roots are readable', async () => {
    const custom = await tempDir()
    const instance = provider({ customSkillDirs: [custom] })
    const listed = await instance.list({})
    expect(Array.isArray(listed)).toBe(true)
  })

  it('honors an aborted signal during list', async () => {
    const custom = await tempDir()
    const controller = new AbortController()
    controller.abort()
    await expect(provider({ customSkillDirs: [custom] }).list({ signal: controller.signal })).rejects.toThrow()
  })

  it('returns undefined when a located skill file disappears', async () => {
    const custom = await tempDir()
    await writeSkill(join(custom, 'a', 'b'), 'ephemeral')
    const instance = provider({ customSkillDirs: [custom] })
    const listed = await instance.list({})
    const candidate = Array.isArray(listed) ? listed[0]! : listed.candidates[0]!
    await rm(join(custom, 'a', 'b'), { recursive: true, force: true })
    expect(await instance.get(candidate, {})).toBeUndefined()
  })
})
