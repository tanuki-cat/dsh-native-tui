/** DeepSeek official-account sign-in, sign-out, and status flow for `/login`. */
import { createRequire } from 'node:module'
import { openUrlInBrowser } from '../../runtime/open.js'
import { showChoice } from '../dialogs.js'
import type { CommandContext } from './context.js'
import type {
  DeepSeekAccountClientMetadataLike,
  DeepSeekAccountDetailsLike,
  DeepSeekAccountService,
  DeepSeekAccountStateLike,
  HostWebServer,
} from './services.js'
import { NL, errorMessage } from './shared.js'

const { version: CLIENT_VERSION } = createRequire(import.meta.url)('../../../package.json') as { version: string }

/** Browser authorization attempt phases that have not reached a terminal state. */
const ACTIVE_PHASES = new Set(['initializing', 'waiting-browser', 'exchanging', 'committing'])

/** Upper bound for one interactive login attempt; the Host enforces its own server-side expiry too. */
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
const DEFAULT_POLL_MS = 1000

/** Injectable terminal seams for deterministic tests (browser launch, sleep, clock, metadata). */
export interface DeepSeekLoginDeps {
  readonly openUrl?: (url: string) => boolean
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>
  readonly now?: () => number
  readonly timeoutMs?: number
  readonly pollIntervalMs?: number
  readonly metadata?: DeepSeekAccountClientMetadataLike
}

/** Client metadata for one account operation; carries no credentials. */
export function deepSeekClientMetadata(): DeepSeekAccountClientMetadataLike {
  let locale = 'en-US'
  try { locale = Intl.DateTimeFormat().resolvedOptions().locale || locale }
  catch { /* Keep the neutral locale. */ }
  return {
    version: CLIENT_VERSION,
    locale,
    // Date.getTimezoneOffset reports minutes west of UTC; Platform wants seconds east.
    timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
  }
}

/** Sleep until the interval elapses, rejecting with the active signal's reason on abort. */
function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('aborted'))
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      cleanup()
      reject(signal.reason ?? new Error('aborted'))
    }
    const timer = setTimeout(() => { cleanup(); resolve() }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function profileText(profile: DeepSeekAccountDetailsLike | null | undefined): string {
  if (profile?.status !== 'ready') return ''
  const values = [profile.value?.name, profile.value?.contact]
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
  return values.join(' · ')
}

async function readProfile(
  account: DeepSeekAccountService,
  metadata: DeepSeekAccountClientMetadataLike,
): Promise<DeepSeekAccountDetailsLike | null | undefined> {
  if (account.getProfile === undefined) return undefined
  try { return await account.getProfile(metadata) }
  catch { return undefined }
}

async function cancelQuietly(account: DeepSeekAccountService, attemptId: string): Promise<DeepSeekAccountStateLike | undefined> {
  try { return await account.cancelSignIn(attemptId) }
  catch { return undefined }
}

async function reportSignedIn(
  ctx: CommandContext,
  account: DeepSeekAccountService,
  metadata: DeepSeekAccountClientMetadataLike,
): Promise<void> {
  const identity = profileText(await readProfile(account, metadata))
  if (ctx.signal.aborted || ctx.isCurrent?.() === false) return
  ctx.notice('info', 'Signed in to DeepSeek account' + (identity === '' ? '' : ' · ' + identity) + '.'
    + NL + 'Use /model to select a deepseek-account model.')
}

async function signOutFlow(
  ctx: CommandContext,
  account: DeepSeekAccountService,
  metadata: DeepSeekAccountClientMetadataLike,
): Promise<void> {
  const identity = profileText(await readProfile(account, metadata))
  if (ctx.signal.aborted || ctx.isCurrent?.() === false) return
  let running = false
  try { running = account.hasRunningAccountTasks?.() === true }
  catch { running = false }
  const description = (identity === '' ? 'DeepSeek account is signed in.' : 'Signed in as ' + identity + '.')
    + ' Signing out removes the stored local credential.'
    + (running ? ' Running account turns will be stopped.' : '')
  const choice = await showChoice(ctx.tui, ctx.palette, 'Sign out of DeepSeek account?', [
    { value: 'cancel', label: 'Cancel', description: 'Keep the DeepSeek account signed in' },
    { value: 'signout', label: 'Sign out', description },
  ], 'Enter selects · Esc cancels', ctx.signal)
  if (choice !== 'signout' || ctx.signal.aborted || ctx.isCurrent?.() === false) return
  try {
    const state = await account.signOut(metadata)
    if (ctx.isCurrent?.() === false) return
    if (state.status === 'signed-out') ctx.notice('info', 'Signed out of DeepSeek account.')
    else ctx.notice('warning', 'DeepSeek account signs out locally; credential removal is still pending.')
  } catch (error) {
    if (ctx.isCurrent?.() !== false) ctx.notice('error', 'Could not sign out of DeepSeek account: ' + errorMessage(error))
  }
}

async function signInFlow(
  ctx: CommandContext,
  account: DeepSeekAccountService,
  initial: DeepSeekAccountStateLike,
  metadata: DeepSeekAccountClientMetadataLike,
  deps: DeepSeekLoginDeps,
): Promise<void> {
  const webServer = ctx.host.get('webServer') as HostWebServer | undefined
  if (webServer === undefined || typeof webServer.getOrigin !== 'function') {
    ctx.notice('warning', 'DeepSeek sign-in requires the Host web server. Enable mcp-oauth-webserver in this profile.')
    return
  }
  let callbackOrigin: string
  try { callbackOrigin = webServer.getOrigin() }
  catch (error) {
    ctx.notice('error', 'Could not determine the DeepSeek sign-in callback origin: ' + errorMessage(error))
    return
  }
  const openUrl = deps.openUrl ?? openUrlInBrowser
  const wait = deps.wait ?? waitFor
  const now = deps.now ?? Date.now
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const pollMs = deps.pollIntervalMs ?? DEFAULT_POLL_MS
  let state = initial
  let attempt = state.attempt ?? undefined
  if (attempt === undefined || !ACTIVE_PHASES.has(attempt.phase)) {
    try {
      state = await account.startSignIn(metadata, callbackOrigin, 'web')
    } catch (error) {
      if (ctx.isCurrent?.() !== false) ctx.notice('error', 'Could not start DeepSeek sign-in: ' + errorMessage(error))
      return
    }
    if (ctx.signal.aborted || ctx.isCurrent?.() === false) return
    attempt = state.attempt ?? undefined
  }
  if (state.status === 'credential-stored') {
    await reportSignedIn(ctx, account, metadata)
    return
  }
  if (attempt === undefined) {
    ctx.notice('warning', 'DeepSeek sign-in did not start an authorization attempt.')
    return
  }
  const startedAt = now()
  let announcedPhase: string | undefined
  let announcedUrl: string | undefined
  let opened = false
  const announce = (current: NonNullable<typeof attempt>): void => {
    if (current.phase === announcedPhase && current.authorizeUrl === announcedUrl) return
    announcedPhase = current.phase
    announcedUrl = current.authorizeUrl
    const url = current.authorizeUrl ?? ''
    ctx.notice('info', 'DeepSeek sign-in · ' + current.phase + (url === '' ? '' : NL + 'Open this URL in your browser: ' + url))
    if (url !== '' && !opened) {
      opened = true
      try { openUrl(url) } catch { /* The URL stays visible in the notice. */ }
    }
  }
  try {
    while (attempt !== undefined && ACTIVE_PHASES.has(attempt.phase)) {
      ctx.signal.throwIfAborted()
      if (ctx.isCurrent?.() === false) {
        await cancelQuietly(account, attempt.id)
        return
      }
      announce(attempt)
      if (now() - startedAt >= timeoutMs) {
        const settled = await cancelQuietly(account, attempt.id)
        if (settled?.status === 'credential-stored') { await reportSignedIn(ctx, account, metadata); return }
        if (ctx.isCurrent?.() !== false) ctx.notice('error', 'DeepSeek sign-in timed out. Start it again with /login.')
        return
      }
      await wait(pollMs, ctx.signal)
      ctx.signal.throwIfAborted()
      if (ctx.isCurrent?.() === false) {
        await cancelQuietly(account, attempt.id)
        return
      }
      state = await account.getState()
      attempt = state.attempt ?? undefined
      if (state.status === 'credential-stored') {
        await reportSignedIn(ctx, account, metadata)
        return
      }
    }
  } catch (error) {
    if (!ctx.signal.aborted) {
      if (ctx.isCurrent?.() !== false) ctx.notice('error', 'DeepSeek sign-in failed: ' + errorMessage(error))
      return
    }
    const settled = attempt === undefined ? undefined : await cancelQuietly(account, attempt.id)
    if (ctx.isCurrent?.() === false) return
    if (settled?.status === 'credential-stored') { await reportSignedIn(ctx, account, metadata); return }
    ctx.notice('info', 'DeepSeek sign-in cancelled.')
    return
  }
  if (ctx.isCurrent?.() === false) return
  if (attempt === undefined) {
    ctx.notice('warning', 'DeepSeek sign-in attempt is no longer available.')
    return
  }
  if (attempt.phase === 'failed') {
    ctx.notice('error', 'DeepSeek sign-in failed' + (attempt.errorCode === undefined ? '.' : ' (' + attempt.errorCode + ').'))
  } else if (attempt.phase === 'expired') {
    ctx.notice('error', 'DeepSeek sign-in expired. Start it again with /login.')
  } else if (attempt.phase === 'cancelled') {
    ctx.notice('info', 'DeepSeek sign-in cancelled.')
  } else if (attempt.phase === 'succeeded') {
    await reportSignedIn(ctx, account, metadata)
  }
}

/** Run the DeepSeek official-account flow selected from `/login`. */
export async function deepSeekLoginCommand(ctx: CommandContext, deps: DeepSeekLoginDeps = {}): Promise<void> {
  if (ctx.signal.aborted || ctx.isCurrent?.() === false) return
  const account = ctx.host.get('deepseekAccount') as DeepSeekAccountService | undefined
  if (account === undefined) {
    ctx.notice('warning', 'DeepSeek account service is unavailable in this profile.')
    return
  }
  const metadata = deps.metadata ?? deepSeekClientMetadata()
  let state: DeepSeekAccountStateLike
  try { state = await account.getState() }
  catch (error) {
    if (ctx.isCurrent?.() !== false) ctx.notice('error', 'Could not read DeepSeek account state: ' + errorMessage(error))
    return
  }
  if (ctx.signal.aborted || ctx.isCurrent?.() === false) return
  if (state.status === 'credential-stored') {
    await signOutFlow(ctx, account, metadata)
    return
  }
  await signInFlow(ctx, account, state, metadata, deps)
}