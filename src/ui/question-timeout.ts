/** Host timeout handling for blocking terminal user questions. @module dsh-native-tui/ui/question-timeout */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { QuestionTimeoutId } from '@deepseek-ai/dsh-user-questions'

/** Minimal Host timeout handle needed to keep a visible question answerable. */
export interface UserQuestionTimeoutHost {
  holdTimeout(agent: Agent, id: QuestionTimeoutId): boolean
}

/**
 * Hold a blocking question's Host deadline once its TUI modal is visible.
 * The terminal blocks input while a question is shown and only renders the current
 * Session, so the prompt is treated as attended; without a hold, a 30-second
 * approval timeout can expire unseen. A failed hold keeps the normal abort path.
 * @param host - userQuestions service; absent only in partial test contexts.
 * @param agent - exact live Agent that owns the question.
 * @param timeout - Host timeout handle from the question request, when present.
 * @param onFailure - receives a short reason when the timeout remains active.
 * @returns true when the Host confirmed the hold.
 */
export function holdQuestionTimeout(
  host: UserQuestionTimeoutHost | undefined,
  agent: Agent,
  timeout: { readonly id: QuestionTimeoutId } | undefined,
  onFailure: (reason: string) => void = () => {},
): boolean {
  if (host === undefined || timeout === undefined) return false
  try {
    const held = host.holdTimeout(agent, timeout.id)
    if (!held) onFailure('the Host did not accept the timeout hold')
    return held
  } catch (error) {
    onFailure(error instanceof Error ? error.message : String(error))
    return false
  }
}
