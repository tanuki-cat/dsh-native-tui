import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { QuestionTimeoutId } from '@deepseek-ai/dsh-user-questions'
import { holdQuestionTimeout, type UserQuestionTimeoutHost } from '../src/ui/question-timeout.js'

const agent = {} as Agent
const timeout = { id: 'timeout-1' as QuestionTimeoutId }

describe('holdQuestionTimeout', () => {
  it('holds the request timeout for the exact owning agent', () => {
    const holdTimeout = vi.fn(() => true)
    const host: UserQuestionTimeoutHost = { holdTimeout }
    const onFailure = vi.fn()
    expect(holdQuestionTimeout(host, agent, timeout, onFailure)).toBe(true)
    expect(holdTimeout).toHaveBeenCalledExactlyOnceWith(agent, timeout.id)
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('does nothing without a timeout handle or service', () => {
    const holdTimeout = vi.fn(() => true)
    expect(holdQuestionTimeout({ holdTimeout }, agent, undefined)).toBe(false)
    expect(holdTimeout).not.toHaveBeenCalled()
    expect(holdQuestionTimeout(undefined, agent, timeout)).toBe(false)
  })

  it('reports a rejected hold without throwing', () => {
    const onFailure = vi.fn()
    expect(holdQuestionTimeout({ holdTimeout: () => false }, agent, timeout, onFailure)).toBe(false)
    expect(onFailure).toHaveBeenCalledExactlyOnceWith('the Host did not accept the timeout hold')
  })

  it('reports a thrown hold error and leaves the normal abort path intact', () => {
    const onFailure = vi.fn()
    const host: UserQuestionTimeoutHost = { holdTimeout: () => { throw new Error('stream is gone') } }
    expect(holdQuestionTimeout(host, agent, timeout, onFailure)).toBe(false)
    expect(onFailure).toHaveBeenCalledExactlyOnceWith('stream is gone')
  })
})
