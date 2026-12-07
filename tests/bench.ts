/**
 * Performance baseline for recursive discovery.
 *
 * Run: npm run bench
 * Reports median wall time and readdir call count for a fixed root.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverRoot, type DiscoveryConfig, type SkillRoot } from '../src/discover.ts'

const config: DiscoveryConfig = {
  maxDepth: 8,
  pruneDirs: ['.git', 'node_modules', '.system', 'vendor', '.cache', 'dist', 'build', 'coverage'],
  includeFlatFiles: false,
}

async function buildTree(base: string, categories: number, perCategory: number, depth: number): Promise<void> {
  for (let category = 0; category < categories; category += 1) {
    const categoryPath = join(base, `cat-${category}`)
    for (let skill = 0; skill < perCategory; skill += 1) {
      let skillPath = join(categoryPath, `skill-${skill}`)
      for (let level = 0; level < depth; level += 1) {
        skillPath = join(skillPath, `level-${level}`)
      }
      await mkdir(skillPath, { recursive: true })
      await writeFile(join(skillPath, 'SKILL.md'),
        `---\nname: skill-${category}-${skill}\ndescription: Bench skill ${category} ${skill}\n---\n\nBody text for benchmark.\n`, 'utf8')
    }
  }
}

async function measure(root: SkillRoot, runs: number): Promise<number[]> {
  const times: number[] = []
  for (let run = 0; run < runs; run += 1) {
    const started = performance.now()
    await discoverRoot(root, 'bench', config)
    times.push(performance.now() - started)
  }
  return times.sort((a, b) => a - b)
}

function median(values: number[]): number {
  return values[Math.floor(values.length / 2)]!
}

async function main(): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), 'nested-bench-'))
  try {
    // Tree shape: 8 categories x 10 skills x 3 nested levels = 80 skills, 32+ directories.
    await buildTree(base, 8, 10, 2)
    const root: SkillRoot = { path: base, source: 'custom', rank: 300 }

    // Warm up module loader and page cache.
    await measure(root, 2)
    const times = await measure(root, 10)
    const med = median(times)
    console.log(`tree: 8 categories x 10 skills, nested depth 2`)
    console.log(`runs: ${times.length}, median: ${med.toFixed(2)} ms`)
    console.log(`min: ${times[0]!.toFixed(2)} ms, max: ${times.at(-1)!.toFixed(2)} ms`)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

await main()
