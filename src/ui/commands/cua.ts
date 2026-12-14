/**
 * `/cua`: terminal status and permission controls for the built-in Computer Use
 * provider. Approval prompts themselves arrive through User Questions; this
 * command covers system permissions, saved application decisions, and their
 * reset paths when no browser permission page is mounted.
 *
 * @module dsh-native-tui/ui/commands/cua
 */

import type { CommandContext } from './context.js'
import type {
  CuaAccessService,
  CuaApplicationEntry,
  CuaApplicationState,
  CuaSystemPermission,
  CuaSystemPermissionState,
} from './services.js'
import { NL, errorMessage } from './shared.js'

const USAGE = 'Usage: /cua [status | permission <accessibility|screen-recording> | settings <accessibility|screen-recording> | reset <index>]'

/** Request language for provider-owned permission guidance; carries no credentials. */
function permissionLocale(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().locale || 'en-US' }
  catch { return 'en-US' }
}

function permissionOf(value: string): CuaSystemPermission | undefined {
  switch (value.trim().toLowerCase()) {
    case 'accessibility': return 'accessibility'
    case 'screen-recording':
    case 'screenrecording':
    case 'screen': return 'screenRecording'
    default: return undefined
  }
}

function yesNo(value: boolean): string {
  return value ? 'allowed' : 'not allowed'
}

function describeSystemStatus(state: CuaSystemPermissionState): string {
  if (state.platform === 'darwin') {
    const target = state.launchApplication?.name ?? state.helper?.name
    return 'macOS · Accessibility ' + yesNo(state.accessibility) + ' · Screen Recording ' + yesNo(state.screenRecording)
      + (target === undefined || target === '' ? '' : NL + 'Helper: ' + target)
  }
  const locked = state.sessionLocked === null ? 'unknown' : state.sessionLocked ? 'locked' : 'unlocked'
  return 'Windows · desktop ' + locked + ' · capture ' + (state.captureAvailable ? 'available' : 'unavailable')
    + ' · ' + (state.elevated ? 'elevated' : 'not elevated')
}

function savedApplications(state: CuaApplicationState): string {
  const rows: string[] = []
  let index = 1
  for (const app of state.allowedApps) rows.push(String(index++) + '. ' + app.name + ' · always allow')
  for (const app of state.blockedApps) rows.push(String(index++) + '. ' + app.name + ' · always deny')
  if (rows.length === 0) return 'Saved applications: none'
  return 'Saved applications:' + NL + rows.join(NL)
}

function combinedApplications(state: CuaApplicationState): readonly CuaApplicationEntry[] {
  return [...state.allowedApps, ...state.blockedApps]
}

async function showStatus(ctx: CommandContext, access: CuaAccessService): Promise<CuaApplicationState | undefined> {
  let applications: CuaApplicationState | undefined
  let applicationsError: string | undefined
  try { applications = await access.applications() }
  catch (error) { applicationsError = errorMessage(error) }
  let system: string
  let systemError: string | undefined
  try { system = describeSystemStatus(await access.systemStatus()) }
  catch (error) { systemError = errorMessage(error); system = '' }
  if (ctx.isCurrent?.() === false) return applications
  const lines = ['Computer Use', systemError === undefined ? system : 'System permissions unavailable: ' + systemError]
  if (applicationsError !== undefined) lines.push('Saved applications unavailable: ' + applicationsError)
  else if (applications !== undefined) {
    lines.push(savedApplications(applications))
    lines.push('Persistent decisions: ' + (applications.persistentAvailable ? 'available' : 'session-only'))
  }
  if (systemError === undefined && system.startsWith('macOS')) {
    lines.push('Use /cua permission <accessibility|screen-recording> or /cua settings <permission> to manage system permissions.')
  }
  if (applications !== undefined && combinedApplications(applications).length > 0) {
    lines.push('Use /cua reset <index> to clear a saved application decision.')
  }
  ctx.notice(systemError === undefined && applicationsError === undefined ? 'info' : 'warning', lines.join(NL))
  return applications
}

/** The `/cua` command. */
export async function cuaCommand(ctx: CommandContext, args: string): Promise<void> {
  const access = ctx.host.get('cuaAccess') as CuaAccessService | undefined
  if (access === undefined) {
    ctx.notice('warning', 'Computer Use is disabled in this profile. Enable ui-cua.enabled in the profile patch to use it.')
    return
  }
  const trimmed = args.trim()
  if (trimmed === '' || trimmed === 'status') {
    await showStatus(ctx, access)
    return
  }
  if (trimmed === 'permission' || trimmed.startsWith('permission ') || trimmed === 'settings' || trimmed.startsWith('settings ')) {
    const action = trimmed.startsWith('permission') ? 'permission' : 'settings'
    const requested = permissionOf(trimmed.slice(action.length).trim())
    if (requested === undefined) {
      ctx.notice('warning', 'Usage: /cua ' + action + ' <accessibility|screen-recording>')
      return
    }
    try {
      if (action === 'permission') {
        const state = await access.requestPermission(requested, permissionLocale())
        if (ctx.isCurrent?.() === false) return
        ctx.notice('info', 'Requested ' + (requested === 'accessibility' ? 'Accessibility' : 'Screen Recording') + ' permission.'
          + NL + describeSystemStatus(state))
      } else {
        await access.openSettings(requested, permissionLocale())
        if (ctx.isCurrent?.() === false) return
        ctx.notice('info', 'Opened System Settings for ' + (requested === 'accessibility' ? 'Accessibility' : 'Screen Recording') + '.')
      }
    } catch (error) {
      if (ctx.isCurrent?.() !== false) ctx.notice('error', 'Could not ' + (action === 'permission' ? 'request' : 'open') + ' permission: ' + errorMessage(error))
    }
    return
  }
  if (trimmed === 'reset' || trimmed.startsWith('reset ')) {
    const raw = trimmed.slice('reset'.length).trim()
    const index = /^\d+$/u.test(raw) ? Number(raw) : NaN
    if (!Number.isSafeInteger(index) || index < 1) {
      ctx.notice('warning', 'Usage: /cua reset <index>')
      return
    }
    try {
      const applications = await access.applications()
      const app = combinedApplications(applications)[index - 1]
      if (app === undefined) {
        ctx.notice('warning', 'No saved Computer Use application at index ' + String(index) + '.')
        return
      }
      const blocked = applications.blockedApps.some(entry => entry.id === app.id)
      if (blocked) await access.retryApproval?.(app.id)
      else await access.revoke(app.id)
      if (ctx.isCurrent?.() === false) return
      ctx.notice('info', 'Cleared saved Computer Use decision for ' + app.name + '. Future requests will ask again.')
    } catch (error) {
      if (ctx.isCurrent?.() !== false) ctx.notice('error', 'Could not reset Computer Use decision: ' + errorMessage(error))
    }
    return
  }
  ctx.notice('warning', USAGE)
}
