/** Nested filesystem skill provider for DeepSeek Harness. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-skill'
import { NestedSkillProvider, type Config } from './src/provider.ts'

export const name = 'nested-skills'
export const inject = ['skills']
export type { Config }

/** Register the recursive discovery provider on `ctx.skills`. */
export function apply(ctx: Context, config: Config = {}): void {
  let provider: NestedSkillProvider | undefined
  ctx.skills.registerProvider((control) => {
    provider = new NestedSkillProvider(ctx, control.invalidate, config)
    control.signal.addEventListener('abort', () => { void provider?.dispose() }, { once: true })
    return provider
  })
  ctx.effect(function* () { yield async () => { await provider?.dispose() } }, 'nested-skills watcher')
}
