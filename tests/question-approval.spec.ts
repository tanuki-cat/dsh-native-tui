import { describe, expect, it, onTestFinished } from 'vitest'
import { showQuestionBatch } from '../src/ui/dialogs.js'
import { createPalette } from '../src/ui/theme.js'
import { visibleWidth } from '@earendil-works/pi-tui'
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'

const question: AskUserQuestionItem = {
  id: 'permission', question: 'Original question', detail: 'Limited access',
  options: [{ label: 'allow-once' }, { label: 'reject', description: 'Decline once' }, { label: 'always-allow' }, { label: 'always-deny' }],
  intent: { kind: 'approval', approve: 'allow-once', reject: 'reject', remember: { approve: 'always-allow', reject: 'always-deny' }, subject: { name: 'Editor' },
    display: { question: { en: 'Allow Editor access?' }, approve: { en: 'Allow once' } } },
}

const sessionQuestion: AskUserQuestionItem = {
  id: 'cua-app-access', question: 'Allow Editor control?', detail: 'Session access',
  options: [{ label: 'Allow for this session' }, { label: 'Deny' }, { label: 'Always allow' }, { label: 'Always deny' }],
  intent: { kind: 'approval', approve: 'Allow for this session', reject: 'Deny', remember: { approve: 'Always allow', reject: 'Always deny' },
    subject: { name: 'Editor' }, display: { question: { en: 'Allow Editor control?' } } },
}

function harness(item = question, signal?: AbortSignal) {
  let component: { render(width: number): string[]; handleInput(data: string): void } | undefined
  let hidden = 0
  const overlays: NonNullable<typeof component>[] = []
  const controller = new AbortController()
  const run = showQuestionBatch({ terminal: { rows: 18 }, requestRender() {}, showOverlay: (next: NonNullable<typeof component>) => { component = next; overlays.push(next); return { hide: () => { hidden += 1 }, focus() {} } } } as never, createPalette('plain'), [item], signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal]))
  onTestFinished(async () => { controller.abort(); await run.catch(() => {}) })
  return { run, overlays, text: () => component!.render(90).join('\n'), press: (key: string) => component!.handleInput(key), hidden: () => hidden }
}

const flush = async () => { for (let i = 0; i < 4; i++) await Promise.resolve() }

describe('permission question intent', () => {
  it('offers two actions and a remember checkbox, recognizes the subject and defaults to rejection', async () => {
    const h = harness()
    expect(h.text()).toContain('Editor')
    expect(h.text()).toContain('Allow Editor access?')
    expect(h.text()).toContain('Limited access')
    expect(h.text()).toContain('1. reject')
    expect(h.text()).toContain('2. Allow once')
    expect(h.text()).toContain('[ ] Remember my choice for this app')
    expect(h.text()).toContain('r toggle remember')
    expect(h.text()).not.toContain('Other')
    expect(h.text()).not.toContain('Skip')
    expect(h.text()).not.toContain('always-allow')
    h.press('\r')
    await expect(h.run).resolves.toEqual({ answers: [{ id: 'permission', selected: ['reject'] }] })
    expect(h.hidden()).toBe(1)
  })

  it.each([0, 1])('returns the original option label for action %s', async down => {
    const h = harness()
    expect(h.text()).toContain('Allow once')
    for (let i = 0; i < down; i += 1) h.press('\x1b[B')
    h.press('\r')
    await expect(h.run).resolves.toEqual({ answers: [{ id: 'permission', selected: [down === 1 ? 'allow-once' : 'reject'] }] })
  })

  it('selects by number without submitting until Enter', async () => {
    const h = harness()
    let settled = false
    void h.run.then(() => { settled = true })
    h.press('2')
    await flush()
    expect(settled).toBe(false)
    h.press('\r')
    await expect(h.run).resolves.toEqual({ answers: [{ id: 'permission', selected: ['allow-once'] }] })
  })

  it('toggles remember without submitting or changing the selected action', async () => {
    const h = harness()
    let settled = false
    void h.run.then(() => { settled = true })
    h.press('r')
    await flush()
    expect(settled).toBe(false)
    expect(h.text()).toContain('[x] Remember my choice for this app')
    expect(h.text()).toContain('› 1. always-deny')
    h.press(' ')
    await flush()
    expect(settled).toBe(false)
    expect(h.text()).toContain('[ ] Remember my choice for this app')
    expect(h.text()).toContain('› 1. reject')
    h.press('r')
    h.press('\x1b[B')
    h.press('\r')
    await expect(h.run).resolves.toEqual({ answers: [{ id: 'permission', selected: ['always-allow'] }] })
  })

  it('returns persistent labels after remember is checked', async () => {
    const h = harness()
    h.press(' ')
    expect(h.text()).toContain('[x] Remember my choice for this app')
    h.press('\r')
    await expect(h.run).resolves.toEqual({ answers: [{ id: 'permission', selected: ['always-deny'] }] })
  })

  it('uses the current scope labels for session and persistent answers', async () => {
    const unchecked = harness(sessionQuestion)
    expect(unchecked.text()).toContain('[ ] Remember my choice for this app')
    expect(unchecked.text()).toContain('1. Deny')
    expect(unchecked.text()).toContain('2. Allow for this session')
    expect(unchecked.text()).not.toContain('Always allow')
    unchecked.press('r')
    expect(unchecked.text()).toContain('[x] Remember my choice for this app')
    expect(unchecked.text()).toContain('1. Always deny')
    expect(unchecked.text()).toContain('2. Always allow')
    unchecked.press('\r')
    await expect(unchecked.run).resolves.toEqual({ answers: [{ id: 'cua-app-access', selected: ['Always deny'] }] })
    const { subject: _subject, ...noSubjectIntent } = sessionQuestion.intent as Extract<NonNullable<AskUserQuestionItem['intent']>, { kind: 'approval' }>
    const noSubject = harness({ ...sessionQuestion, intent: noSubjectIntent })
    expect(noSubject.text()).toContain('[ ] Remember my choice')
    expect(noSubject.text()).not.toContain('for this app')
  })

  it('keeps the localized allow label when display.approve is provided while returning the persistent answer', async () => {
    const h = harness()
    h.press('r')
    expect(h.text()).toContain('Allow once')
    expect(h.text()).not.toContain('always-allow')
    h.press('\x1b[B')
    h.press('\r')
    await expect(h.run).resolves.toEqual({ answers: [{ id: 'permission', selected: ['always-allow'] }] })
  })

  it.each(['escape', 'signal'])('cancels without granting when interrupted by %s', async mode => {
    const controller = new AbortController()
    const h = harness(question, controller.signal)
    const check = expect(h.run).rejects.toMatchObject({ code: 'ASK_ABORTED' })
    if (mode === 'signal') controller.abort()
    else h.press('\x1b')
    await check
    expect(h.hidden()).toBe(1)
  })

  it('keeps fixed actions visible on narrow screens and preserves remember and selection across details', async () => {
    const controller = new AbortController()
    const h = harness({ ...question, question: 'Long header '.repeat(50), detail: 'Scope line'.repeat(300) + ' FINAL_SCOPE' }, controller.signal)
    h.press('r')
    for (let i = 0; i < 2; i++) h.press('\x1b[B')
    const lines = h.overlays[0]!.render(40)
    expect(lines.join(' ')).toContain('View full request details')
    expect(lines.join(' ')).toContain('[x] Remember my choice for this app')
    expect(lines.join(' ')).toContain('always-deny')
    expect(lines.join(' ')).toContain('Allow once')
    expect(lines.join(' ')).toContain('› 3. View full request details')
    expect(lines.length).toBeLessThanOrEqual(Math.floor(18 * 0.8))
    expect(lines.every(line => visibleWidth(line) <= 40)).toBe(true)
    h.press('\r')
    await flush()
    expect(h.overlays).toHaveLength(2)
    const viewer = h.overlays[1]!
    let seen = '', settled = false
    void h.run.then(() => { settled = true })
    for (let i = 0; i < 100 && !seen.includes('FINAL_SCOPE'); i++) {
      const page = viewer.render(i % 2 === 0 ? 40 : 80)
      expect(page.length).toBeLessThanOrEqual(Math.floor(18 * 0.8))
      expect(page.every(line => visibleWidth(line) <= 80)).toBe(true)
      seen += page.join(' ')
      viewer.handleInput(String.fromCharCode(27) + '[6~')
    }
    expect(seen).toContain('FINAL_SCOPE')
    expect(settled).toBe(false)
    viewer.handleInput(String.fromCharCode(27))
    await flush()
    expect(h.overlays).toHaveLength(3)
    expect(h.text()).toContain('[x] Remember my choice for this app')
    expect(h.text()).toContain('› 3. View full request details')
    h.press('\x1b[A')
    h.press('\x1b[A')
    h.press('\r')
    await expect(h.run).resolves.toEqual({ answers: [{ id: 'permission', selected: ['always-deny'] }] })
  })

  it('cancels from full details without reopening or returning an answer', async () => {
    const controller = new AbortController(), h = harness(question, controller.signal)
    for (let i = 0; i < 2; i++) h.press(String.fromCharCode(27) + '[B')
    h.press(String.fromCharCode(13))
    await flush()
    expect(h.overlays).toHaveLength(2)
    const check = expect(h.run).rejects.toMatchObject({ code: 'ASK_ABORTED' })
    controller.abort()
    await check
    expect(h.overlays).toHaveLength(2)
  })

  it('does not invent a remember action without an intent.remember and fails closed for a missing declared option', async () => {
    const noRemember = { ...question, options: [{ label: 'allow-once' }, { label: 'reject' }], intent: { kind: 'approval' as const, approve: 'allow-once', reject: 'reject' } }
    const h = harness(noRemember)
    expect(h.text()).not.toContain('Remember my choice')
    expect(h.text()).not.toContain('always-allow')
    expect(h.text()).not.toContain('r toggle remember')
    h.press('r')
    h.press(' ')
    expect(h.text()).not.toContain('[x]')
    h.press('\r')
    await expect(h.run).resolves.toEqual({ answers: [{ id: 'permission', selected: ['reject'] }] })
    const missingRemember = harness({ ...question, options: [{ label: 'allow-once' }, { label: 'reject' }, { label: 'always-allow' }] })
    await expect(missingRemember.run).rejects.toThrow('missing a declared option')
    expect(missingRemember.overlays).toHaveLength(0)
    const duplicate = harness({ ...question, intent: { ...(question.intent as Extract<NonNullable<AskUserQuestionItem['intent']>, { kind: 'approval' }>), remember: { approve: 'always-allow', reject: 'reject' } } })
    await expect(duplicate.run).rejects.toThrow('duplicate declared options')
    expect(duplicate.overlays).toHaveLength(0)
  })
})
