# Discovery and Provider Invariants

Implicit contracts of `discoverRoot`, `parseSkillFile`, and `NestedSkillProvider`.
Every invariant below has either a structural proof sketch or an explicit
counterexample / boundary note, and is checked by property tests in
`tests/invariants.test.ts`.

## I1 — Depth floor

No discovered candidate has `depth < 2`. Depth 0 is the root and depth 1 belongs
to the upstream `@deepseek-ai/dsh-skill-filesystem` provider.

```text
forall c in discoverRoot(root, ...): c.depth >= 2
```

**Proof**: `walk(dir, depth)` starts at `depth = 0`, increments strictly by `1`
on each recursive step, and emits candidates only inside `if (depth >= 2)`.

## I2 — Depth ceiling (total over `maxDepth`)

No discovered candidate exceeds `config.maxDepth`, including invalid/NaN values.

```text
forall c in discoverRoot(root, ...): c.depth <= config.maxDepth
```

**Bug found & fixed**: `if (depth > config.maxDepth) return` evaluates `depth > NaN`
as `false`, causing unbounded recursion. Using `if (!(depth <= config.maxDepth)) return`
forces immediate termination when `maxDepth` is `NaN`, `< 0`, or `< 2`.

## I3 — Path & physical-file uniqueness (symlink-safe & root-deduped)

No two candidates share a `locator.path` or underlying physical file (`realpath`),
both within `discoverRoot` and across roots in `NestedSkillProvider.list`.

```text
forall a, b in discoverRoot(root, ...), a != b:
  a.locator.path != b.locator.path and realpath(a.locator.path) != realpath(b.locator.path)
forall a, b in provider.list(...), a != b:
  a.locator.path != b.locator.path
```

**Bugs found & fixed**:
1. Symlink directories/cycles (`a/b/loop -> ..`) previously repeated traversal up to
   `maxDepth` and emitted duplicate physical skills. Tracking canonical directory
   paths (`visitedDirs`) and canonical file paths (`seenFiles`) stops cycles in
   $O(1)$ per symlink and eliminates physical duplicates.
2. `NestedSkillProvider.roots(cwd)` previously emitted duplicate roots when `cwd`
   resolved to `~` (`project-dsh` == `user-dsh`) or `customSkillDirs` contained
   duplicates. Roots are now deduplicated by resolved `path` keeping highest rank.

## I4 — Deterministic code-point order

Candidates are sorted strictly ascending by Unicode code point on `locator.path`,
independent of filesystem enumeration order, async completion order, and OS locale.

```text
discoverRoot(root, ...) == discoverRoot(root, ...)
and sorted(candidates, (a, b) => compareCodePoints(a.locator.path, b.locator.path))
```

**Bug found & fixed**: `localeCompare` varies with host `LANG`/`LC_ALL` and is not
total over distinct strings in some locales. Replaced with `a < b ? -1 : a > b ? 1 : 0`,
matching `@deepseek-ai/dsh-skill`.

## I5 — Pruned and hidden boundary (directories and flat files)

No candidate path contains a pruned segment or a hidden segment (starting with `.`)
other than `.dsh` or `.agents`, and `skipSystem` excludes `.system` even when
`pruneDirs` is empty.

```text
forall c in discoverRoot(root, ...):
  forall s in segments(relative(root.path, c.locator.path)):
    s not in config.pruneDirs
    and (not s.startsWith('.') or s in {'.dsh', '.agents'})
    and not (root.skipSystem === true and s === '.system')
```

**Bug found & fixed**: When `includeFlatFiles: true`, hidden files (`.secret.md`)
and pruned filenames were previously emitted because `isPrunedSegment` was only
applied to directories. Now enforced on flat `.md` entries too.

## I6 — Valid identity & per-file fault isolation

Every candidate has a valid kebab-case `name` and non-empty `description`. A
malformed `SKILL.md` (broken YAML, legacy invocation key, invalid boolean) is
skipped without aborting discovery of valid siblings in the same root.

```text
forall c in discoverRoot(root, ...):
  isSkillName(c.name) and c.description.length > 0
```

**Bug found & fixed**: `parseYaml`, `rejectLegacyKey`, and `frontmatterBoolean`
threw unhandled exceptions inside `discoverRoot`, failing the entire root and
dropping all valid skills when a single file was malformed. Parse/validation
errors (excluding aborts) are now isolated per file.

## I7 — Allocation consistency

Every candidate carries its owning root's `source`, `rank`, and `provider`.

```text
forall c in discoverRoot(root, provider, ...):
  c.source == root.source and c.rank == root.rank and c.provider == provider
```

## I8 — Resource base alignment

`resourceBase` is `{ kind: 'directory', path: locator.directory }`, and for
`SKILL.md` bundles `locator.path == join(resourceBase.path, 'SKILL.md')`.

## I9 — Load round-trip (corrected)

Loading a discovered candidate returns a definition whose identity, description,
and invocation match, with `typeof loaded.content === 'string'`.

```text
forall c in discoverRoot(root, ...):
  loaded = provider.get(c, {}) =>
    loaded != undefined and loaded.name == c.name
    and loaded.description == c.description and typeof loaded.content == 'string'
```

**Counterexample to original I9**: Original I9 claimed `loaded.content.length > 0`,
which is falsified by a valid frontmatter-only `SKILL.md` with an empty body
(`---\nname: a\ndescription: b\n---\n`). Upstream `@deepseek-ai/dsh-skill` allows
empty bodies (`typeof content === 'string'`).

## I10 — Immediate abort

A pre-aborted `AbortSignal` rejects before any directory traversal, `findProjectRoot`
stat, or watcher setup.

```text
signal.aborted => discoverRoot(..., signal) rejects and provider.list({ signal }) rejects
```

**Bug found & fixed**: `NestedSkillProvider.list` previously ran `findProjectRoot`
and `watchManager.observeRoots` before checking `options.signal?.throwIfAborted()`.

## I11 — Absent or non-directory root is empty

A root path that does not exist (`ENOENT`) or is a regular file (`ENOTDIR`)
yields `[]` with `complete: true`.

## I12 — Watch, cache consistency, and clean disposal

When `watch: true`:
1. Creating a missing root and adding a nested `SKILL.md` invalidates the catalog
   (ancestor watch).
2. Adding, modifying, or deleting a nested `SKILL.md` (or directory containing one)
   invalidates the cached root and calls `invalidate()`.
3. Cached root results are only reused while a healthy watcher has been attached
   *before* the cached scan started (preventing missed concurrent writes); `watch: false`
   never serves cached scans.
4. `dispose()` is idempotent, settles without hanging, closes all watchers, and
   never calls `invalidate()` after disposal begins.

## I13 — Frontmatter fast-path equivalence

The fast-path frontmatter scanner and `yaml.parse` agree identically on all parsed
fields (`name`, `description`, `whenToUse`, `invocation`, `metadata`, `content`)
for every valid skill file, falling back to `yaml.parse` whenever non-trivial YAML
syntax is present.

## Remaining unprovable / environmental boundaries

- **Concurrent external mutations during `watch: false` scan**: Filesystem reads
  are not snapshot-isolated across `readdir` and `open`; a file deleted mid-scan
  is skipped.
- **macOS case-insensitive APFS**: `SKILL.md` vs `skill.md` at exact string level
  matches upstream `entry.name === 'SKILL.md'`; path case-folding across aliases
  depends on `realpath`.
- **OS `fs.watch({ recursive: true })` support**: Relies on Node >= 22.18 native
  recursive watch (macOS FSEvents, Windows ReadDirectoryChangesW, Linux inotify).
  On unsupported filesystems (e.g. certain network mounts), watch setup failure
  marks `complete = false` and disables caching for that root so correctness is
  preserved.
