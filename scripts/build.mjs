#!/usr/bin/env node
/**
 * Build dsh-recursive-skills to plain ESM JavaScript under dist/.
 *
 * The plugin is authored in TypeScript and, in a source checkout, Node's
 * built-in type stripping runs it directly. Once installed into a profile's
 * node_modules, Node refuses type stripping there
 * (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING), and the DSH plugin loader is a
 * plain ESM import with no TypeScript transform. Shipping compiled JS avoids
 * that: dist/index.js and dist/src/*.js are ordinary .js modules.
 *
 * Type stripping uses node:module's stripTypeScriptTypes; relative .ts import
 * specifiers are rewritten to .js. The source stays erasable-only TypeScript.
 */
import { stripTypeScriptTypes } from 'node:module'
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const outRoot = join(root, 'dist')
const inputs = ['index.ts', 'src/discover.ts', 'src/frontmatter.ts', 'src/provider.ts']

/** Rewrite relative .ts import/export specifiers to .js. */
function rewrite(js) {
  return js
    .replace(/(from\s*['"])(\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1$2.js$3')
    .replace(/(import\s*\(\s*['"])(\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1$2.js$3')
}

rmSync(outRoot, { recursive: true, force: true })
for (const rel of inputs) {
  const src = readFileSync(join(root, rel), 'utf8')
  const js = rewrite(stripTypeScriptTypes(src, { mode: 'strip' }))
  const out = join(outRoot, rel.replace(/\.ts$/, '.js'))
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, js)
  console.log('built', rel, '->', out.slice(root.length + 1))
}
