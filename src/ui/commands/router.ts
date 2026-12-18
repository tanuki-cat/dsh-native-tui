/**
 * The `/` command dispatcher.
 *
 * One submitted line becomes one handler call: a local family from this
 * directory, the codebuddy flow, or a Host command. Everything a handler cannot
 * reach through {@link CommandContext} — the session switch, a prompt, the
 * transcript reset, the preset record — arrives as an injected collaborator, so
 * the dispatcher stays independent of the closure that owns the terminal.
 *
 * @module dsh-native-tui/ui/commands/router
 */

import type {} from '@deepseek-ai/dsh-commands'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { resumeHostSession, type HostSession } from '../../runtime/agent.js'
import { runCodebuddyCommand, type CodeBuddyCommandDeps } from '../../runtime/codebuddy-command.js'
import { codexCommand } from './codex.js'
import { cuaCommand } from './cua.js'
import { loginCommand } from './login.js'
import type { CodeBuddyService } from '../../codebuddy.js'
import { INIT_AGENTS_PROMPT } from '../../runtime/init-prompt.js'
import { openUrlInBrowser } from '../../runtime/open.js'
import type { SkillSuggestion } from '../autocomplete.js'
import { showChoice, showMultilineInput, showTextInput } from '../dialogs.js'
import { attachCommand, attachmentsCommand } from './attachments.js'
import { changesCommand, deliverablesCommand, filesCommand } from './artifacts.js'
import { HELP_LINES } from './catalog.js'
import type { CommandContext } from './context.js'
import { contextCommand } from './context-stats.js'
import { contextSummaryCommand } from './context-summary.js'
import { contextThresholdCommand } from './context-threshold.js'
import { mcpCommand } from './mcp.js'
import { modelCommand, reasoningCommand } from './model.js'
import { pluginsCommand } from './plugins.js'
import { providerCommand } from './provider.js'
import { agentsCommand, jobsCommand, permissionsCommand } from './runtime-status.js'
import { helpCommand, statusCommand } from './session.js'
import { forkCommand, renameCommand, sessionsCommand } from './sessions.js'
import { settingsCommand } from './settings.js'
import { skillCommand } from './skills.js'
import { modeCommand } from './mode.js'
import { errorMessage, sessionCwd } from './shared.js'
import { diffCommand, toolCommand, toolsCommand } from './tools.js'
import { exportCommand, openCommand, presetCommand, previewCommand } from './workspace-files.js'
import { workspacesCommand } from './workspace.js'
import { scheduleCommand } from './schedule.js'

/** What the dispatcher needs that a command context does not carry. */
export interface CommandRouterDeps {
  /**
   * The handler-facing application view, rebuilt for the session on screen now.
   * A dispatch passes the signal it may be cancelled through, so every handler
   * sees one cancellation surface: the terminal's, narrowed to this command.
   */
  readonly context: (signal?: AbortSignal) => CommandContext
  /** Cancellation for this dispatch; the terminal aborts it when Escape asks. */
  readonly signal?: AbortSignal
  /**
   * Whether the operator cancelled this dispatch.
   *
   * The signal also aborts when the terminal disposes, and that shutdown must
   * not relabel a handler failure as an operator cancellation.
   */
  readonly cancelled?: () => boolean
  /** Replace the visible session, disposing the previous one. */
  readonly switchTo: (next: () => Promise<HostSession>) => Promise<void>
  /** Reuse a matching blank visited in this terminal, or create one. */
  readonly openNewSession: (cwd: string, preset?: string) => Promise<HostSession>
  /** Send model text, preserving historyText in the editor when it differs. */
  readonly sendPrompt: (text: string, historyText?: string) => void
  /** Drop the transcript and its local notices. */
  readonly clearTranscript: () => void
  /** Leave the process with this exit code. */
  readonly exit: (code: number) => void
  /** Replace the process with a fresh TUI that resumes the session on screen. */
  readonly reload: () => void
  /** The agent preset new sessions inherit, and where `/preset` records it. */
  readonly preset: {
    readonly current: () => string | undefined
    readonly select: (id: string) => void
  }
  /** User-invocable skills, for the unknown-command fallback. */
  readonly skills: () => Promise<readonly SkillSuggestion[]>
}

/**
 * Dispatch one submitted `/` line.
 *
 * Every caller is fire-and-forget — the terminal's submit path and the nested
 * `ctx.runCommand` a handler uses — so a handler failure must never escape as a
 * rejected promise: it would surface as an unhandled rejection and end the
 * terminal process. Failures become one error notice instead.
 * @param line - the line as typed, including its leading slash.
 * @param deps - the collaborators the handlers cannot reach on their own.
 */
export async function runCommandLine(line: string, deps: CommandRouterDeps): Promise<void> {
  try {
    await dispatchCommandLine(line, deps)
  }
  catch (error) {
    try {
      const ctx = deps.context(deps.signal)
      // Cancellation is the operator's own decision, not a failure to report.
      if (deps.cancelled?.() === true) ctx.notice('info', 'Command cancelled.')
      else ctx.notice('error', 'Command failed: ' + errorMessage(error))
    }
    catch {
      // The context itself could not be built; there is nothing left to report to.
    }
  }
}

/**
 * Route the line to its handler. Only this inner body may throw.
 * @param line - the line as typed, including its leading slash.
 * @param deps - the collaborators the handlers cannot reach on their own.
 */
async function dispatchCommandLine(line: string, deps: CommandRouterDeps): Promise<void> {
  const withoutSlash = line.slice(1)
  const space = withoutSlash.indexOf(' ')
  const name = (space === -1 ? withoutSlash : withoutSlash.slice(0, space)).toLowerCase()
  const args = space === -1 ? '' : withoutSlash.slice(space + 1).trim()
  // Built on first use and kept for this dispatch, so every handler sees the
  // session that is on screen and an `exit` line pays for nothing extra.
  let prepared: CommandContext | undefined
  const ctx = (): CommandContext => {
    prepared ??= deps.context(deps.signal)
    return prepared
  }

  const skillCall = /^\/skill:([^\s]*)([\s\S]*)$/i.exec(line)
  if (skillCall !== null) {
    const requested = skillCall[1]!.toLowerCase()
    if (requested === '') {
      ctx().notice('warning', 'Usage: /skill:<name> [instructions]')
      return
    }
    const skills = await deps.skills()
    if (deps.signal?.aborted === true) return
    const skill = skills.find(candidate => candidate.name.toLowerCase() === requested)
    if (skill === undefined) {
      ctx().notice('warning', 'No user-invocable skill named "' + requested + '". Use /skill to search.')
      return
    }
    // The Host injects bodies for /name gestures, not the terminal's /skill: alias.
    deps.sendPrompt('/' + skill.name + skillCall[2]!, line)
    return
  }

  switch (name) {
    case 'reload':
      if (args !== '') {
        ctx().notice('warning', 'Usage: /reload')
        return
      }
      if (ctx().active.agent.status === 'running') {
        ctx().notice('warning', 'Wait for the running turn to finish before /reload.')
        return
      }
      deps.reload()
      return
    case 'exit':
    case 'quit':
      deps.exit(0)
      return
    case 'help':
      await helpCommand(ctx(), HELP_LINES)
      return
    case 'clear':
      deps.clearTranscript()
      return
    case 'status':
      statusCommand(ctx())
      return
    case 'context':
      if (args === '') contextCommand(ctx())
      else if (args === 'threshold' || args.startsWith('threshold ')) await contextThresholdCommand(ctx(), args.slice('threshold'.length).trim())
      else if (args === 'summary' || args.startsWith('summary ')) await contextSummaryCommand(ctx(), args.slice('summary'.length).trim())
      else ctx().notice('warning', 'Usage: /context [threshold [percent] | summary [event-seq]]')
      return
    case 'skill':
      await skillCommand(ctx(), args)
      return
    case 'cancel':
      ctx().active.agent.cancel({ kind: 'user' })
      ctx().notice('info', 'Cancellation requested')
      return
    case 'new':
      if (ctx().active.agent.status === 'running') {
        ctx().notice('warning', 'Wait for the running turn to finish before /new, or run /cancel first.')
        return
      }
      await deps.switchTo(() => deps.openNewSession(
        sessionCwd(ctx()),
        deps.preset.current() ?? ctx().config.agentPreset,
      ))
      return
    case 'init':
      deps.sendPrompt(INIT_AGENTS_PROMPT, line)
      return
    case 'sessions':
      await sessionsCommand(ctx())
      return
    case 'resume':
      if (args === '') await sessionsCommand(ctx())
      else if (args !== ctx().active.id) {
        // Session disposal cancels the running turn and clears its inbox, so a
        // switch mid-turn would silently drop the queued prompt.
        if (ctx().active.agent.status === 'running') {
          ctx().notice('warning', 'Wait for the running turn to finish before /resume, or run /cancel first.')
          return
        }
        await deps.switchTo(() => resumeHostSession(ctx().host, args as SessionId))
      }
      return
    case 'rename':
      await renameCommand(ctx(), args)
      return
    case 'fork':
      await forkCommand(ctx(), args, deps.switchTo)
      return
    case 'model':
      await modelCommand(ctx(), args)
      return
    case 'reasoning':
      await reasoningCommand(ctx(), args)
      return
    case 'mode':
      await modeCommand(ctx(), args)
      return
    case 'permission':
    case 'permissions':
      await permissionsCommand(ctx(), args)
      return
    case 'cua':
      await cuaCommand(ctx(), args)
      return
    case 'jobs':
      jobsCommand(ctx(), args)
      return
    case 'agents':
      await agentsCommand(ctx())
      return
    case 'workspaces':
      await workspacesCommand(ctx(), args, deps.switchTo, deps.preset.current, deps.openNewSession)
      return
    case 'schedule':
      await scheduleCommand(ctx(), args)
      return
    case 'plugins':
      await pluginsCommand(ctx(), args)
      return
    case 'settings':
      await settingsCommand(ctx(), args)
      return
    case 'preset':
      await presetCommand(ctx(), args, deps.preset.current, deps.preset.select)
      return
    case 'export':
      await exportCommand(ctx(), args)
      return
    case 'open':
      await openCommand(ctx(), args)
      return
    case 'attach':
      await attachCommand(ctx(), args)
      return
    case 'files':
      await filesCommand(ctx(), args)
      return
    case 'changes':
      await changesCommand(ctx(), args)
      return
    case 'deliverables':
      await deliverablesCommand(ctx(), args)
      return
    case 'preview':
      await previewCommand(ctx(), args)
      return
    case 'tools':
      toolsCommand(ctx())
      return
    case 'tool':
      await toolCommand(ctx(), args)
      return
    case 'diff':
      await diffCommand(ctx(), args)
      return
    case 'attachments':
      await attachmentsCommand(ctx())
      return
    case 'mcp':
      await mcpCommand(ctx(), args)
      return
    case 'login':
      await loginCommand(ctx(), args)
      return
    case 'codex':
      await codexCommand(ctx(), args)
      return
    case 'codebuddy':
      await runCodebuddyCommand(args, {
        service: ctx().host.get('codebuddy') as CodeBuddyService | undefined,
        authorization: ctx().host.get('authorization') as CodeBuddyCommandDeps['authorization'],
        credentials: ctx().host.get('credentials') as CodeBuddyCommandDeps['credentials'],
        openUrl: url => openUrlInBrowser(url),
        settings: ctx().host.get('settings') as CodeBuddyCommandDeps['settings'],
        signal: ctx().signal,
        notice: (level, text) => ctx().notice(level, text),
        prompt: question => showTextInput(
          ctx().tui,
          ctx().palette,
          question.message,
          question.placeholder ?? '',
          question.secret === true
            ? 'Masked on screen · Enter submits · Esc cancels'
            : 'Enter submits · Esc cancels',
          ctx().signal,
          undefined,
          undefined,
          { secret: question.secret === true },
        ),
        choose: (title, items, hint) => showChoice(ctx().tui, ctx().palette, title, items, hint, ctx().signal),
        editText: (title, initialValue, hint) => showMultilineInput(
          ctx().tui,
          ctx().palette,
          title,
          initialValue,
          hint,
          ctx().signal,
        ),
      })
      return
    case 'provider':
      await providerCommand(ctx(), args)
      return
    default: {
      try {
        // Share the dispatch signal so Escape cancels a running Host command.
        const execution = await ctx().host.commands.execute(ctx().active.agent, line, [], ctx().signal)
        if (execution !== undefined) {
          // Host commands append command/done before execute() resolves, and the
          // transcript renders that event. Do not also surface result.text here.
          return
        }
      }
      catch (error) {
        ctx().notice('error', 'Command failed: ' + errorMessage(error))
        return
      }
      // A user-invocable skill goes through as a prompt: dsh-tool-skill reads the
      // /name gesture from claimed user messages and injects the skill body.
      const skills = await deps.skills()
      if (deps.signal?.aborted === true) return
      if (skills.some(skill => skill.name.toLowerCase() === name)) {
        deps.sendPrompt(line)
        return
      }
      ctx().notice('warning', 'Unknown command: /' + name + '. Use /help for local and host commands.')
    }
  }
}
