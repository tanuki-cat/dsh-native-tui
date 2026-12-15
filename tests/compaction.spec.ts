import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const presets = ['standard', 'chat', 'ptc', 'minimal', 'cordis'] as const

describe('agent preset compaction wiring', () => {
  it('enables automatic compaction in every shipped preset', () => {
    for (const preset of presets) {
      const patch = readFileSync(new URL('../presets/' + preset + '.patch.yml', import.meta.url), 'utf8')
      expect(patch, preset).toContain("@deepseek-ai/dsh-compaction-basic")
      expect(patch, preset).toContain("@deepseek-ai/dsh-command-compact")
    }
  })

  it('mounts the tool-result pruner where the preset expects it', () => {
    for (const preset of ['standard', 'ptc', 'cordis'] as const) {
      const patch = readFileSync(new URL('../presets/' + preset + '.patch.yml', import.meta.url), 'utf8')
      expect(patch, preset).toContain("@deepseek-ai/dsh-compaction-tool-result-pruner")
    }
  })

  it('keeps preset order aligned with the core roster', () => {
    for (const [index, preset] of presets.entries()) {
      const patch = readFileSync(new URL('../presets/' + preset + '.patch.yml', import.meta.url), 'utf8')
      expect(patch, preset).toContain('id: ' + preset)
      expect(patch, preset).toContain('order: ' + String(index + 1))
    }
  })

  it('wires chat with latest-reminder and web tools but without file or shell tools', () => {
    const patch = readFileSync(new URL('../presets/chat.patch.yml', import.meta.url), 'utf8')
    expect(patch).toContain("@deepseek-ai/dsh-latest-reminder")
    expect(patch).toContain("@deepseek-ai/dsh-tool-web")
    expect(patch).toContain('includeRuntimeContext: false')
    for (const tool of ['dsh-tool-fs', 'dsh-tool-fs-search', 'dsh-tool-bash', 'dsh-tool-pwsh', 'dsh-tool-subagent', 'dsh-tool-workflow']) {
      expect(patch, tool).not.toContain(tool)
    }
  })
})
