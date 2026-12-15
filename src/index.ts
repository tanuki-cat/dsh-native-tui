import { Context } from '@deepseek-ai/cordis'
import { Config, parseResumeArg, resolveConfig, resolveDisplayMode, resolveVolatileValue, type Config as TuiConfig } from './config.js'
import { startTerminalApp, type TerminalApp } from './ui/app.js'
import { clearReloadSession, peekReloadSession, rememberReloadSession, RESUME_ENV, resumeIdFromEnv } from './runtime/reload.js'
import { ensureLauncher, parseProfileArg } from './runtime/launcher.js'
import { debug } from './debug.js'
import { installMcpRecovery } from './runtime/mcp-recovery.js'
import { installTodoReminderFallback } from './runtime/todo-reminder.js'

/** Cordis plugin name. */
export const name = 'native-tui'

/** Host services required before the terminal can create and drive an Agent. */
export const inject = [
  'agents',
  'agentPresets',
  'commands',
  'userQuestions',
  'approval',
  'llm',
  'permissionPresets',
  'interactionModes',
  'jobs',
  'subagents',
  'workspaceRegistry',
  'schedule',
  'fileReferences',
  'sessionReferenceResolver',
  'attachments',
  'workspaceChanges',
]

export { Config }

/**
 * Mount the terminal front door. The Host owns agent lifecycle, sessions,
 * persistence, and tools; this plugin only owns one Agent handle and pi-tui.
 * @param ctx - Host plugin context.
 * @param config - Loader configuration.
 */
export async function apply(ctx: Context, config: TuiConfig): Promise<void> {
  debug('apply: start')
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
    throw new Error('native-tui: both stdin and stdout must be TTYs; use the headless or web profile for pipes')
  }

  try {
    const launcher = await ensureLauncher(parseProfileArg(process.argv.slice(2)))
    debug(`launcher: ${launcher.status}${launcher.path === undefined ? '' : ' ' + launcher.path}${launcher.reason === undefined ? '' : ' (' + launcher.reason + ')'}`)
  } catch (error) {
    debug(`launcher: ${error instanceof Error ? error.message : String(error)}`)
  }

  // The flag wins; the environment is the handoff a reload exports so a
  // launcher that drops the flag cannot turn a reload into a fresh session.
  const flagged = parseResumeArg(process.argv.slice(2))
  const inherited = resumeIdFromEnv(process.env[RESUME_ENV])
  // Consume the handoff so a shell or dsh started inside this Session does not
  // inherit a resume request that belongs to this process image.
  if (inherited !== undefined) delete process.env[RESUME_ENV]
  // HMR can replace this plugin inside the same process; the replacement must
  // reopen the Session that was on screen instead of creating a new one.
  const replaced = flagged === undefined && inherited === undefined ? peekReloadSession() : undefined
  const resume = flagged ?? inherited ?? replaced
  debug('resume: ' + (resume === undefined
    ? 'new session'
    : resume + ' (' + (flagged !== undefined ? 'flag' : inherited !== undefined ? 'env' : 'hmr') + ')'))
  const resolved = resolveConfig(resume === undefined ? config : { ...config, sessionId: resume })
  let app: TerminalApp | undefined
  let exiting = false
  const syncLiveSettings = (): void => {
    const showReasoning = resolveVolatileValue(config.showReasoning) ?? true
    const thinking = resolveDisplayMode(config.thinkingDisplay) ?? (showReasoning ? 'detailed' : 'hidden')
    const runCode = resolveDisplayMode(config.runCodeDisplay) ?? 'detailed'
    resolved.title = resolveVolatileValue(config.title) ?? 'DeepSeek Harness'
    app?.setDisplayModes(thinking, runCode)
    app?.setMaxEntries(resolveVolatileValue(config.maxTranscriptEntries) ?? 600)
    app?.setImageThumbnails(resolveVolatileValue(config.showImageThumbnails) ?? false)
    app?.setTitle(resolved.title)
  }
  ctx.inject(['settings'], (child) => {
    const settings = (child as unknown as { settings: { configure(options: Record<string, unknown>, fiber: unknown): () => void } }).settings
    child.effect(() => settings.configure({ auto: false }, ctx.fiber))
  })
  const offSettings = (ctx as unknown as { on(event: string, callback: (ns: string) => void): () => void })
    .on('settings/document-updated', (ns) => { if (ns === 'native-tui') syncLiveSettings() })
  ctx.effect(() => offSettings)
  const offMcpRecovery = installMcpRecovery(ctx)
  ctx.effect(() => offMcpRecovery)
  const offTodoReminder = installTodoReminderFallback(ctx)
  ctx.effect(() => offTodoReminder)

  const exit = (code: number): void => {
    if (exiting) return
    exiting = true
    const finish = (): void => { process.exit(code) }
    void ctx[Context.root].fiber.dispose().then(finish, finish)
    setTimeout(finish, 5_000).unref()
  }

  try {
    debug('apply: starting terminal')
    app = await startTerminalApp(ctx, resolved, exit)
    if (replaced !== undefined) clearReloadSession()
    syncLiveSettings()
    ctx.effect(() => async () => {
      // A reload unloads the plugin before mounting its replacement; hand the
      // Session on screen to that replacement. A deliberate exit keeps no claim.
      if (!exiting && app !== undefined) rememberReloadSession(app.activeSessionId())
      await app?.dispose()
    }, 'native-tui: terminal lifecycle')
    debug('apply: terminal started')
  } catch (error) {
    // Anything that fails after the terminal started (live settings, effect
    // registration) must dispose it: no lifecycle effect exists to do so.
    const started = app
    app = undefined
    await started?.dispose().catch(() => undefined)
    throw error
  }
}
