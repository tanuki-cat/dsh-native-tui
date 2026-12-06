import { describe, expect, it } from 'vitest'
import { activitySummary, mergeToolActivity, toolActivity } from '../src/ui/tool-activity.js'

describe('tool activity', () => {
  it('maps fixed tools and preset subagent tools', () => {
    expect(toolActivity('read')).toBe('read')
    expect(toolActivity('grep')).toBe('search')
    expect(toolActivity('bash')).toBe('commands')
    expect(toolActivity('subagent_reviewer')).toBe('agents')
    expect(toolActivity('unknown_tool')).toBeUndefined()
  })

  it('merges into mixed when tools differ or one is unknown', () => {
    expect(mergeToolActivity(undefined, 'read')).toBe('read')
    expect(mergeToolActivity('read', 'read')).toBe('read')
    expect(mergeToolActivity('read', 'commands')).toBe('mixed')
    expect(mergeToolActivity(undefined, undefined)).toBe('mixed')
    expect(mergeToolActivity('mixed', 'read')).toBe('mixed')
  })

  it('labels counts with singular and plural forms', () => {
    expect(activitySummary('commands', 1)).toBe('1 command')
    expect(activitySummary('commands', 3)).toBe('3 commands')
    expect(activitySummary('read', 2)).toBe('2 reads')
  })
})
