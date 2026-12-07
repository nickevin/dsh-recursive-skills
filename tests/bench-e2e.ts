/**
 * End-to-end catalog benchmark through the real skill registry.
 *
 * Run: npm run bench:e2e
 * Measures cold discovery and cached reads, the paths a user actually hits.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as nested from '../index.ts'

async function buildTree(base: string, categories: number, perCategory: number): Promise<void> {
  for (let category = 0; category < categories; category += 1) {
    for (let skill = 0; skill < perCategory; skill += 1) {
      const dir = join(base, `cat-${category}`, `skill-${skill}`)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'SKILL.md'),
        `---\nname: skill-${category}-${skill}\ndescription: Bench skill\n---\n\nBody.\n`, 'utf8')
    }
  }
}

function median(values: number[]): number {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!
}

async function main(): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), 'nested-bench-e2e-'))
  try {
    await buildTree(base, 8, 10)
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(nested, {
      includeDefaultRoots: false,
      customSkillDirs: [base],
      watch: false,
    })

    const cold: number[] = []
    for (let run = 0; run < 5; run += 1) {
      // Bust the registry cache by changing cwd for each cold read.
      const cwd = join(base, `cwd-${run}`)
      await mkdir(cwd, { recursive: true })
      const started = performance.now()
      await ctx.skills.snapshot({ cwd })
      cold.push(performance.now() - started)
    }

    const warm: number[] = []
    for (let run = 0; run < 100; run += 1) {
      const started = performance.now()
      await ctx.skills.snapshot({})
      warm.push(performance.now() - started)
    }

    console.log('tree: 80 nested skills, real registry')
    console.log(`cold median: ${median(cold).toFixed(2)} ms`)
    console.log(`warm median: ${median(warm).toFixed(4)} ms`)
    console.log(`speedup: ${(median(cold) / median(warm)).toFixed(1)}x`)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

await main()
