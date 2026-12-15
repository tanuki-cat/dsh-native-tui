import type { TUI } from '@earendil-works/pi-tui'
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import type { showApprovalChoice } from './approval-choice.js'
import { showApprovalDetails } from './approval-details.js'
import { literalToolText } from './tool-output.js'
import type { Palette } from './theme.js'

type Frame = Parameters<typeof showApprovalDetails>[3]
type Intent = Extract<NonNullable<AskUserQuestionItem['intent']>, { kind: 'approval' }>
const localized = (value: { en: string } | undefined): string | undefined => value?.en

/** Fixed permission actions with a bounded summary and a complete read-only viewer. */
export async function showPermissionQuestion(
  tui: TUI, palette: Palette, question: AskUserQuestionItem & { intent: Intent },
  index: number, total: number, choose: typeof showApprovalChoice, frame: Frame, signal?: AbortSignal,
): Promise<string | undefined> {
  const intent = question.intent
  const declared = question.options ?? []
  const labels = [intent.approve, intent.reject, ...(intent.remember === undefined ? [] : [intent.remember.approve, intent.remember.reject])]
  const optionFor = (label: string) => declared.find(candidate => candidate.label === label)
  if (labels.some(label => optionFor(label) === undefined)) {
    throw new Error('Approval question is missing a declared option.')
  }
  if (new Set(labels).size !== labels.length) throw new Error('Approval question has duplicate declared options.')
  const actions = (remembered: boolean) => {
    const rejectLabel = remembered && intent.remember !== undefined ? intent.remember.reject : intent.reject
    const approveLabel = remembered && intent.remember !== undefined ? intent.remember.approve : intent.approve
    return [
      { value: 'reject', answer: rejectLabel },
      { value: 'approve', answer: approveLabel },
    ]
  }
  const itemsFor = (remembered: boolean) => {
    const items = actions(remembered).map(action => {
      const option = optionFor(action.answer)
      return {
        value: action.value,
        label: literalToolText(action.value === 'approve' ? localized(intent.display?.approve) ?? action.answer : action.answer),
        description: option?.description === undefined ? undefined : literalToolText(option.description),
      }
    })
    items.push({ value: 'details', label: 'View full request details', description: undefined })
    return items
  }
  let remembered = false
  let selectedValue = 'reject'
  const title = [
    ...(intent.subject === undefined ? [] : [literalToolText(intent.subject.name)]),
    literalToolText(question.header ?? 'Question') + ' · ' + (index + 1) + '/' + total,
    literalToolText(localized(intent.display?.question) ?? question.question),
    ...(question.detail === undefined && intent.display?.detail === undefined ? []
      : [literalToolText(localized(intent.display?.detail) ?? question.detail ?? '')]),
  ].join(String.fromCharCode(10))
  while (!signal?.aborted) {
    const uncheckedItems = itemsFor(false)
    const checkedItems = itemsFor(true)
    const choice = await choose(tui, palette, {
      heading: (intent.subject?.name ?? question.header ?? 'Approval required') + ' · ' + (index + 1) + '/' + total,
      action: localized(intent.display?.question) ?? question.question,
      detail: localized(intent.display?.detail) ?? question.detail,
    }, remembered ? checkedItems : uncheckedItems, signal, {
      selected: selectedValue,
      onSelectionChange: value => { selectedValue = value },
      ...(intent.remember === undefined ? {} : {
        remember: {
          label: intent.subject === undefined ? 'Remember my choice' : 'Remember my choice for this app',
          checked: remembered,
          checkedItems,
          onToggle: (checked: boolean) => { remembered = checked },
        },
      }),
    })
    if (choice === 'details') {
      await showApprovalDetails(tui, palette, title, frame, signal)
      continue
    }
    return actions(remembered).find(action => action.value === choice)?.answer
  }
  return undefined
}
