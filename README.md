# dsh-recursive-skills

English | [中文](README.zh.md)

Recursive nested `SKILL.md` discovery provider for DeepSeek Harness (`ctx.skills`).

## Why

The upstream `@deepseek-ai/dsh-skill-filesystem` provider discovers skills only at the top level of a scanned root. A layout such as `skills/category/my-skill/SKILL.md` is ignored by design. This plugin registers a companion provider that finds those deeper definitions and loads them through the same `ctx.skills` registry.

The plugin **never competes with upstream discovery**. It only contributes skills at directory depth 2 or greater below a root. The upstream provider keeps depth 1. Both appear in one catalog.

## Install

From GitHub:

```sh
dsh plugin --profile <profile> add nickevin/dsh-recursive-skills
```

From a local checkout or tarball:

```sh
dsh plugin --profile <profile> add /path/to/dsh-recursive-skills
```

The package declares `dsh.bundle` with `cordis.patch.yml`, so `dsh plugin` appends the bundle to the profile automatically.

## Configure

Edit the plugin row in the profile's `cordis.patch.yml` after installation:

```yaml
- id: nested-skills
  name: dsh-recursive-skills
  config:
    maxDepth: 8
    pruneDirs: [.git, node_modules, .system, vendor, .cache, dist, build, coverage]
    includeFlatFiles: false
    watch: true
```

| Field | Default | Meaning |
| --- | --- | --- |
| `providerName` | `nested-filesystem` | Provider label on `ctx.skills` |
| `includeDefaultRoots` | `true` | Scan project and user roots alongside custom roots |
| `dshHome` | `~/.dsh` | Harness home; its `skills` subdirectory is scanned |
| `agentsHome` | `~/.agents` | Shared agent home; its `skills` subdirectory is scanned |
| `customSkillDirs` | `[]` | Additional roots scanned recursively |
| `bundledSkillDir` | — | Bundled root scanned recursively |
| `maxDepth` | `8` | Maximum directory depth; must be an integer >= 2 |
| `pruneDirs` | see above | Directory names (and flat `.md` filenames when `includeFlatFiles` is enabled) excluded from traversal |
| `includeFlatFiles` | `false` | Also treat nested `<name>.md` files as skills |
| `watch` | `true` | Invalidate the catalog and per-root cache on relevant filesystem changes via native `fs.watch` |
| `watchStabilityThresholdMs` | `200` | Retained config field (positive integer; unused by native `fs.watch`) |
| `watchPollIntervalMs` | `100` | Retained config field (positive integer; unused by native `fs.watch`) |

## Skill format

Nested skills use the same frontmatter grammar as upstream skills. `name` and `description` are required. `name` must be kebab-case. Optional fields include `whenToUse`, `metadata`, `disable-model-invocation`, and `user-invocable`. Invalid entries are skipped individually without failing the owning root.

Example:

```
skills/
  category/
    my-nested-skill/
      SKILL.md
      references/
        detail.md
```

```markdown
---
name: my-nested-skill
description: A nested skill discovered two levels below the root
---

Follow these steps.
```

## Discovery rules

- Depth 1 entries (`<root>/<name>/SKILL.md`) belong to the upstream provider.
- Depth 2+ directories containing `SKILL.md` are discovered here.
- Resource files below a skill bundle are not treated as skills unless `includeFlatFiles` is enabled.
- Pruned and hidden directories — plus hidden/pruned flat `.md` files when `includeFlatFiles` is enabled — are skipped. `.dsh` and `.agents` are not treated as hidden for this purpose; `.system` is skipped under `user-dsh`.
- Symlink loops and aliased paths are deduplicated by canonical path (`realpath`), and duplicate roots are deduplicated by highest rank.
- The nearest `.git` ancestor defines the project root; `cwd` is the fallback.
- Duplicate names follow `ctx.skills` rank and provider order rules. Upstream depth-1 skills register first and win ties.
- Formalized invariants and property-test coverage are documented in [INVARIANTS.md](INVARIANTS.md).

## Development

```sh
npm install
npm test
```

Tests use Vitest and `fast-check` with temporary filesystem fixtures. The plugin source is TypeScript and, when run directly from this directory, executes on Node 22.18+ via built-in type stripping.

When installed into a DSH profile it lives under `node_modules`, where Node refuses type stripping (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`) and the DSH plugin loader performs a plain ESM import. Ship compiled JavaScript: `npm run build` emits `dist/index.js` and `dist/src/*.js`, `package.json` `main`/`exports` point at `dist/`, and `prepare` / `prepack` build automatically for both git installs and `npm pack`.

## Limitations

- Host filesystem only. Remote execution environments (`options.environment`) are not supported.
- Flat nested Markdown files are opt-in to avoid treating skill resources as skills.
- `maxDepth` bounds traversal; deeper skills are ignored.

## License

MIT
