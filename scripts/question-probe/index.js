/**
 * Question probe for the terminal remember-approval end-to-end check.
 *
 * Turns one bash tool call into a real ctx.userQuestions.ask request so the
 * terminal's question waterfall is exercised against the Host. The Host's
 * answer stays in the probe log for the parent script to assert.
 */
import { appendFileSync } from 'node:fs'

export const name = 'question-probe'
export const inject = ['tools', 'userQuestions']

function log(entry) {
  const target = process.env.QUESTION_PROBE_LOG
  if (target !== undefined) appendFileSync(target, JSON.stringify(entry) + '\n')
}

function rememberedQuestion() {
  return {
    id: 'cua-app-access',
    question: 'Allow question probe control?',
    detail: 'Probe scope detail',
    options: [
      { label: 'Allow for this session' },
      { label: 'Deny' },
      { label: 'Always allow', description: 'Persistent allow probe' },
      { label: 'Always deny', description: 'Persistent deny probe' },
    ],
    intent: {
      kind: 'approval',
      approve: 'Allow for this session',
      reject: 'Deny',
      remember: { approve: 'Always allow', reject: 'Always deny' },
      subject: { name: 'Probe App' },
      display: { question: { en: 'Allow Probe App control?' } },
    },
  }
}

export function apply(ctx) {
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name !== 'bash') return next()
    const kind = process.env.QUESTION_PROBE_KIND
    const question = kind === 'remember'
      ? rememberedQuestion()
      : { id: 'pick', question: 'Pick one', options: [{ label: 'A' }, { label: 'B' }] }
    const timeoutMs = Number(process.env.QUESTION_PROBE_TIMEOUT_MS ?? '1200')
    try {
      const answer = await ctx.userQuestions.ask({
        agent: exec.agent, signal: exec.signal, questions: [question], ...(kind === 'timeout' ? { timeoutMs } : {}),
      })
      log({ type: 'answer', answer })
    } catch (error) {
      log({ type: 'error', error: { name: error?.name, code: error?.code, message: error?.message } })
    }
    return { kind: 'deny', reason: 'question probe complete' }
  })
}
