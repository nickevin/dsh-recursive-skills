import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverRoot, type DiscoveryConfig, type SkillRoot } from '../src/discover.ts'

const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nested-discover-'))
  tempDirs.push(dir)
  return dir
}

async function writeSkill(dir: string, name: string, body = 'Body.'): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} description\n---\n\n${body}\n`, 'utf8')
}

const config: DiscoveryConfig = {
  maxDepth: 8,
  pruneDirs: ['.git', 'node_modules', '.system', 'vendor', '.cache', 'dist', 'build', 'coverage'],
  includeFlatFiles: false,
}

function root(path: string): SkillRoot {
  return { path, source: 'custom', rank: 300 }
}

describe('discoverRoot', () => {
  it('discovers nested skills while ignoring root-level entries owned by upstream', async () => {
    const base = await tempDir()
    await writeSkill(join(base, 'top-level'), 'top-skill')
    await writeSkill(join(base, 'category', 'deep-skill'), 'deep-skill')
    await writeSkill(join(base, 'a', 'b', 'c'), 'very-deep-skill')

    const candidates = await discoverRoot(root(base), 'nested-fs', config)
    expect(candidates.map(candidate => candidate.name).sort()).toEqual(['deep-skill', 'very-deep-skill'])
    expect(candidates.every(candidate => candidate.provider === 'nested-fs')).toBe(true)
    const deep = candidates.find(candidate => candidate.name === 'deep-skill')
    expect(deep).toMatchObject({
      source: 'custom',
      rank: 300,
      depth: 2,
      resourceBase: { kind: 'directory', path: join(base, 'category', 'deep-skill') },
    })
  })

  it('honors maxDepth as a directory-depth limit', async () => {
    const base = await tempDir()
    await writeSkill(join(base, 'a', 'b'), 'depth-two')
    await writeSkill(join(base, 'a', 'b', 'c'), 'depth-three')

    const shallow = await discoverRoot(root(base), 'nested-fs', { ...config, maxDepth: 2 })
    expect(shallow.map(candidate => candidate.name)).toEqual(['depth-two'])
    const deep = await discoverRoot(root(base), 'nested-fs', { ...config, maxDepth: 3 })
    expect(deep.map(candidate => candidate.name).sort()).toEqual(['depth-three', 'depth-two'])
  })

  it('prunes excluded and hidden directories', async () => {
    const base = await tempDir()
    await writeSkill(join(base, 'a', 'b'), 'keep')
    await writeSkill(join(base, 'node_modules', 'b'), 'skip-modules')
    await writeSkill(join(base, '.git', 'b'), 'skip-git')
    await writeSkill(join(base, '.system', 'b'), 'skip-system')
    await writeSkill(join(base, 'a', '.hidden', 'b'), 'skip-hidden')

    const candidates = await discoverRoot(root(base), 'nested-fs', config)
    expect(candidates.map(candidate => candidate.name)).toEqual(['keep'])
  })

  it('skips files with invalid frontmatter and malformed names', async () => {
    const base = await tempDir()
    await writeSkill(join(base, 'a', 'valid'), 'valid-skill')
    await mkdir(join(base, 'a', 'invalid'), { recursive: true })
    await writeFile(join(base, 'a', 'invalid', 'SKILL.md'), '---\nname: Bad_Name\ndescription: x\n---\nBody', 'utf8')

    const candidates = await discoverRoot(root(base), 'nested-fs', config)
    expect(candidates.map(candidate => candidate.name)).toEqual(['valid-skill'])
  })

  it('optionally discovers nested flat Markdown files', async () => {
    const base = await tempDir()
    await mkdir(join(base, 'a', 'b'), { recursive: true })
    await writeFile(join(base, 'a', 'b', 'flat.md'), '---\nname: flat-skill\ndescription: Flat\n---\nBody', 'utf8')

    expect(await discoverRoot(root(base), 'nested-fs', config)).toEqual([])
    const withFlat = await discoverRoot(root(base), 'nested-fs', { ...config, includeFlatFiles: true })
    expect(withFlat.map(candidate => candidate.name)).toEqual(['flat-skill'])
  })

  it('returns an empty list for an absent root', async () => {
    const base = await tempDir()
    expect(await discoverRoot(root(join(base, 'missing')), 'nested-fs', config)).toEqual([])
  })

  it('stops promptly on an aborted signal', async () => {
    const base = await tempDir()
    await writeSkill(join(base, 'a', 'b'), 'deep-skill')
    const controller = new AbortController()
    controller.abort()
    await expect(discoverRoot(root(base), 'nested-fs', config, controller.signal)).rejects.toThrow()
  })
})
