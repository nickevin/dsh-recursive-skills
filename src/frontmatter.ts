/** YAML frontmatter parsing for nested skill files, matching upstream grammar. */
import { open, readFile } from 'node:fs/promises'
import { parse as parseYaml } from 'yaml'

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/, HEADER_BYTES = 4096
const SIMPLE_LINE = /^([a-zA-Z_-][a-zA-Z0-9_-]*):[ \t]+([^\s'"[\]{}|>&*!%@`#?-][^\r\n#]*)$/
const YAML_SCALAR = /^(?:true|false|null|yes|no|on|off|y|n|~|[+-]?(?:\d|\.\d|\.inf|\.nan))/i
const LEGACY_KEYS = [['disableModelInvocation', 'disable-model-invocation'], ['modelInvocable', 'disable-model-invocation'], ['userInvocable', 'user-invocable']] as const
const BOOL_MAP: Record<string, boolean> = { true: true, yes: true, on: true, '1': true, false: false, no: false, off: false, '0': false }

export interface InvocationPolicy { modelInvocable: boolean; userInvocable: boolean }
export interface ParsedSkill { name: string; description: string; whenToUse?: string; invocation: InvocationPolicy; metadata?: Record<string, unknown>; path: string; content: string }
export const isSkillName = (value: string): boolean => SKILL_NAME.test(value)
export const isPrunedSegment = (name: string, pruneDirs: readonly string[] | ReadonlySet<string>): boolean =>
  (pruneDirs instanceof Set ? pruneDirs.has(name) : (pruneDirs as readonly string[]).includes(name)) || (name.startsWith('.') && name !== '.dsh' && name !== '.agents')
export const isAbsentPathError = (error: unknown): boolean => {
  const c = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  return c === 'ENOENT' || c === 'ENOTDIR' || c === 'FS_NOT_FOUND' || c === 'FS_NOT_DIRECTORY'
}

export async function parseSkillFile(path: string, signal?: AbortSignal, headerOnly = false): Promise<ParsedSkill | undefined> {
  signal?.throwIfAborted()
  let raw: string
  try {
    if (headerOnly) {
      const fh = await open(path, 'r')
      try {
        const buf = Buffer.allocUnsafe(HEADER_BYTES), { bytesRead } = await fh.read(buf, 0, HEADER_BYTES, 0), head = buf.toString('utf8', 0, bytesRead)
        const b = bytesRead < HEADER_BYTES ? undefined : findBounds(head)
        raw = bytesRead < HEADER_BYTES ? head : b?.[3] ? head.slice(0, b[2]) : await readFile(path, { encoding: 'utf8', signal })
      } finally { await fh.close() }
    } else raw = await readFile(path, { encoding: 'utf8', signal })
  } catch (error) {
    signal?.throwIfAborted()
    if (isAbsentPathError(error)) return undefined
    throw error
  }
  signal?.throwIfAborted()
  const bounds = findBounds(raw)
  if (bounds === undefined) return undefined
  const yaml = raw.slice(bounds[0], bounds[1])
  let data = parseSimpleYaml(yaml)
  if (data === undefined) { const full: unknown = parseYaml(yaml); if (typeof full !== 'object' || full === null || Array.isArray(full)) return undefined; data = full as Record<string, unknown> }
  const str = (k: string) => (typeof data[k] === 'string' && (data[k] as string).length > 0 ? (data[k] as string) : undefined)
  const name = str('name'), description = str('description'), whenToUse = str('whenToUse'), meta = data.metadata
  if (name === undefined || description === undefined || !isSkillName(name)) return undefined
  for (const [legacy, canonical] of LEGACY_KEYS) if (Object.hasOwn(data, legacy)) throw new Error(`frontmatter field "${legacy}" is unsupported; use "${canonical}"`)
  return {
    name, description, ...(whenToUse !== undefined ? { whenToUse } : {}),
    invocation: { modelInvocable: parseBool(data, 'disable-model-invocation') !== true, userInvocable: parseBool(data, 'user-invocable') !== false },
    ...(typeof meta === 'object' && meta !== null && !Array.isArray(meta) ? { metadata: meta as Record<string, unknown> } : {}),
    path, content: raw.slice(bounds[2]).trim(),
  }
}

export const toSkillSummary = (p: ParsedSkill, source: string, provider: string, directory: string) => ({
  name: p.name, description: p.description, ...(p.whenToUse !== undefined ? { whenToUse: p.whenToUse } : {}),
  invocation: p.invocation, ...(p.metadata !== undefined ? { metadata: p.metadata } : {}),
  provider, source, resourceBase: { kind: 'directory' as const, path: directory }, path: p.path,
})

function findBounds(raw: string): [number, number, number, boolean] | undefined {
  const firstNl = raw.indexOf('\n')
  if (firstNl < 0 || raw.slice(0, firstNl).replace(/\r$/, '') !== '---') return undefined
  for (let start = firstNl + 1; start <= raw.length; ) {
    const nl = raw.indexOf('\n', start)
    if (raw.slice(start, nl < 0 ? raw.length : nl).replace(/\r$/, '') === '---') return [firstNl + 1, start, nl < 0 ? raw.length : nl + 1, nl >= 0]
    if (nl < 0) return undefined
    start = nl + 1
  }
  return undefined
}

function parseSimpleYaml(yaml: string): Record<string, unknown> | undefined {
  if (yaml.length === 0) return undefined
  const out = Object.create(null) as Record<string, unknown>
  for (let start = 0; start < yaml.length; ) {
    const nl = yaml.indexOf('\n', start), line = yaml.slice(start, nl < 0 ? yaml.length : nl).replace(/\r$/, '')
    start = nl < 0 ? yaml.length : nl + 1
    if (line.length === 0) continue
    const m = SIMPLE_LINE.exec(line)
    if (m === null) return undefined
    const key = m[1]!, val = m[2]!.trimEnd()
    if (key === 'metadata' || key === '__proto__' || Object.hasOwn(out, key) || val.includes(': ')) return undefined
    if (key === 'disable-model-invocation' || key === 'user-invocable') return undefined
    if (YAML_SCALAR.test(val)) return undefined
    out[key] = val
  }
  return out
}

function parseBool(data: Record<string, unknown>, key: string): boolean | undefined {
  if (!Object.hasOwn(data, key)) return undefined
  const v = data[key], mapped = typeof v === 'string' ? BOOL_MAP[v.toLowerCase()] : undefined
  if (typeof v === 'boolean') return v
  if (v === 1 || v === 0) return v === 1
  if (mapped !== undefined) return mapped
  throw new TypeError(`frontmatter field "${key}" must be a boolean`)
}
