import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isSkillName, parseSkillFile } from '../src/frontmatter.ts'

const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nested-fm-'))
  tempDirs.push(dir)
  return dir
}

async function write(path: string, content: string): Promise<string> {
  await writeFile(path, content, 'utf8')
  return path
}

describe('isSkillName', () => {
  it('accepts kebab-case names and rejects malformed names', () => {
    expect(isSkillName('foo')).toBe(true)
    expect(isSkillName('foo-bar')).toBe(true)
    expect(isSkillName('foo1-bar2')).toBe(true)
    expect(isSkillName('Foo')).toBe(false)
    expect(isSkillName('foo_bar')).toBe(false)
    expect(isSkillName('-foo')).toBe(false)
    expect(isSkillName('foo-')).toBe(false)
  })
})

describe('parseSkillFile', () => {
  it('parses required and optional frontmatter fields', async () => {
    const dir = await tempDir()
    const path = await write(join(dir, 'SKILL.md'), [
      '---',
      'name: demo-skill',
      'description: A demo skill',
      'whenToUse: When demonstrating',
      'metadata:',
      '  owner: team',
      '---',
      '',
      'Body text here.',
      '',
    ].join('\n'))
    const parsed = await parseSkillFile(path)
    expect(parsed).toMatchObject({
      name: 'demo-skill',
      description: 'A demo skill',
      whenToUse: 'When demonstrating',
      invocation: { modelInvocable: true, userInvocable: true },
      metadata: { owner: 'team' },
      content: 'Body text here.',
    })
  })

  it('normalizes invocation booleans with strict grammar', async () => {
    const dir = await tempDir()
    const path = await write(join(dir, 'SKILL.md'), [
      '---',
      'name: hidden-skill',
      'description: Hidden',
      'disable-model-invocation: true',
      'user-invocable: "no"',
      '---',
      'Body',
    ].join('\n'))
    const parsed = await parseSkillFile(path)
    expect(parsed?.invocation).toEqual({ modelInvocable: false, userInvocable: false })
  })

  it('rejects legacy invocation keys', async () => {
    const dir = await tempDir()
    const path = await write(join(dir, 'SKILL.md'), [
      '---',
      'name: legacy-skill',
      'description: Legacy',
      'disableModelInvocation: true',
      '---',
      'Body',
    ].join('\n'))
    await expect(parseSkillFile(path)).rejects.toThrow(/disable-model-invocation/)
  })

  it('returns undefined for missing frontmatter, missing fields, and invalid names', async () => {
    const dir = await tempDir()
    const noFrontmatter = await write(join(dir, 'a.md'), 'Just text')
    const noDescription = await write(join(dir, 'b.md'), '---\nname: demo\n---\nBody')
    const invalidName = await write(join(dir, 'c.md'), '---\nname: Bad_Name\ndescription: d\n---\nBody')
    expect(await parseSkillFile(noFrontmatter)).toBeUndefined()
    expect(await parseSkillFile(noDescription)).toBeUndefined()
    expect(await parseSkillFile(invalidName)).toBeUndefined()
  })

  it('returns undefined when the file is absent', async () => {
    const dir = await tempDir()
    expect(await parseSkillFile(join(dir, 'missing.md'))).toBeUndefined()
  })
})
