# dsh-recursive-skills

[English](README.md) | 中文

用于 DeepSeek Harness（`ctx.skills`）的嵌套目录 `SKILL.md` 递归发现插件。

## 背景

上游 `@deepseek-ai/dsh-skill-filesystem` 提供器只扫描技能根目录的直接子目录，形如 `skills/category/my-skill/SKILL.md` 的嵌套目录结构会被跳过。本插件注册了一个配套的 `ctx.skills` 提供器，专门发现深度 2 及以上的技能定义，并通过同一个技能注册表加载正文。

本插件**不与上游发现竞争**：根目录深度 1 仍归上游提供器处理，深度 2 及以上由本插件补充，两者共同汇总到同一个目录快照中。

## 安装

从 GitHub 安装：

```sh
dsh plugin --profile <profile> add nickevin/dsh-recursive-skills
```

从本地目录或打包文件安装：

```sh
dsh plugin --profile <profile> add /path/to/dsh-recursive-skills
```

`package.json` 已声明 `dsh.bundle` 与 `cordis.patch.yml`，执行 `dsh plugin` 时会自动将配置片段写入目标 profile。

## 配置

安装后可在目标 profile 的 `cordis.patch.yml` 中修改对应插件条目：

```yaml
- id: nested-skills
  name: dsh-recursive-skills
  config:
    maxDepth: 8
    pruneDirs: [.git, node_modules, .system, vendor, .cache, dist, build, coverage]
    includeFlatFiles: false
    watch: true
```

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `providerName` | `nested-filesystem` | 注册到 `ctx.skills` 的提供器名称 |
| `includeDefaultRoots` | `true` | 是否同时扫描项目级与用户级默认技能根目录 |
| `dshHome` | `~/.dsh` | DSH 配置根目录，扫描其 `skills` 子目录 |
| `agentsHome` | `~/.agents` | 共享 Agent 配置根目录，扫描其 `skills` 子目录 |
| `customSkillDirs` | `[]` | 额外递归扫描的自定义根目录列表 |
| `bundledSkillDir` | — | 内置技能根目录，按递归方式扫描 |
| `maxDepth` | `8` | 最大目录遍历深度，必须为不小于 `2` 的整数 |
| `pruneDirs` | 见上表 | 跳过的目录名列表；启用 `includeFlatFiles` 时同样过滤同名 `.md` 文件 |
| `includeFlatFiles` | `false` | 是否将嵌套目录中的普通 `<name>.md` 文件也识别为技能 |
| `watch` | `true` | 使用原生 `fs.watch` 监听变更并失效对应根目录缓存 |
| `watchStabilityThresholdMs` | `200` | 保留校验的正整数配置项，原生 `fs.watch` 路径不使用该值 |
| `watchPollIntervalMs` | `100` | 保留校验的正整数配置项，原生 `fs.watch` 路径不使用该值 |

## 技能文件格式

嵌套技能沿用上游 frontmatter 语法。`name` 与 `description` 为必填字段，且 `name` 必须符合 kebab-case 规范；可选字段包括 `whenToUse`、`metadata`、`disable-model-invocation` 与 `user-invocable`。单个损坏或格式不合法的技能文件会被跳过，不会中断同一根目录下其余技能的发现。

目录示例：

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
description: 位于根目录两级之下的嵌套技能示例
---

按步骤执行即可。
```

## 发现规则

- 深度 1 的条目（`<root>/<name>/SKILL.md`）由上游提供器负责，本插件不参与。
- 深度 2 及以上目录中的 `SKILL.md` 由本插件发现。
- 技能包内的资源 Markdown 文件默认不视为技能，仅当 `includeFlatFiles` 为 `true` 时才按平铺技能扫描。
- 命中 `pruneDirs` 的目录及隐藏目录（启用 `includeFlatFiles` 时也包括隐藏或被裁剪的 `.md` 文件）会被跳过；`.dsh` 与 `.agents` 不按隐藏目录过滤，`user-dsh` 根目录下的 `.system` 会被跳过。
- 符号链接循环与别名通过规范路径（`realpath`）去重；重复配置的根目录保留最高优先级条目。
- 向上查找最近的 `.git` 目录作为项目根路径；未找到时回退到 `cwd`。
- 同名技能按 `ctx.skills` 的 `rank` 与注册顺序裁决；上游深度 1 提供器先注册，同优先级下优先保留。
- 形式化不变量说明与属性测试见 [INVARIANTS.md](INVARIANTS.md)。

## 开发与验证

```sh
npm install
npm test
```

测试基于 Vitest 与 `fast-check` 在临时目录中运行。源码使用可擦除 TypeScript 编写，在 Node 22.18+ 下可直接运行类型剥离脚本与测试。

安装到 DSH profile 后，插件位于 `node_modules` 中，Node 默认拒绝在该目录下执行内置类型剥离（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），而 DSH 插件加载器直接执行普通 ESM `import()`。因此 `package.json` 的 `main` 与 `exports` 指向 `dist/`，并通过 `build`、`prepare` 与 `prepack` 脚本自动生成 `dist/index.js` 与 `dist/src/*.js`。

## 限制

- 仅支持宿主机本地文件系统，不支持远程执行环境（`options.environment`）。
- 平铺 Markdown 技能默认关闭，避免将技能包内的参考文档误识别为技能。
- 超过 `maxDepth` 深度的目录不会被遍历。

## 许可证

MIT
