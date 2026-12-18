/**
 * `/provider`: add, list, edit, fetch models for, and remove `llm-pi-ai`
 * third-party routes.
 *
 * The add flow is long because it is a guided wizard; it is split into the
 * catalog path and the custom-gateway path so each stays readable.
 *
 * @module dsh-native-tui/ui/commands/provider
 */

import { CODEX_PROVIDER } from '../../codex/types.js'
import { showChoice, showSearchChoice, showTextInput } from '../dialogs.js'
import {
  buildCatalogProvider,
  buildCustomProvider,
  buildDiscoveredModelEntry,
  configurableProvidersIn,
  DEFAULT_MAX_OUTPUT_TOKENS,
  defaultApiKeyEnv,
  defaultMaxOutputTokens,
  discoveredInputModalities,
  isValidEnvName,
  isValidProviderRoute,
  mergeDiscoveredProviderModels,
  mergeProviderModel,
  nativeAuthEnv,
  parseReasoningLevels,
  type ConfigurableProviderEntry,
  type ProviderProtocol,
} from '../../runtime/providers.js'
import type { SettingsPathOp } from '../../runtime/settings.js'
import type { CommandContext } from './context.js'
import { chooseRouteModelInput, openModelInputEditor } from './model-input.js'
import { selectModel } from './model.js'
import type { CredentialsService, LLM, SettingsService } from './services.js'
import { NL, errorMessage } from './shared.js'

/** A discovered model row as the Host reports it. */
type DiscoveredModel = {
  readonly id: string
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly inputModalities?: readonly ('text' | 'image')[]
}

/** A gateway model the wizard is about to write. */
interface WizardModel {
  id: string
  name?: string
  contextWindow: number
  maxTokens: number
  inputModalities?: readonly ('text' | 'image')[]
}

/** Everything the wizard shares between its steps. */
interface WizardState {
  settings: SettingsService
  llm: LLM
  credentials: CredentialsService | undefined
  route: string
  providerRecord: Record<string, unknown>
  revision: number
}

/** Report when the effective route is configured by a standalone provider row. */
function reportProviderRow(ctx: CommandContext, llm: LLM, route: string): boolean {
  const entry = llm.listConfigurableProviders?.().find(candidate => candidate.provider === route
    && candidate.settingsPath?.length === 0 && candidate.settingsNs !== undefined && candidate.settingsNs !== 'llm-pi-ai')
  if (entry === undefined) return false
  ctx.notice('warning', 'Provider route "' + route + '" is served by settings row "' + entry.settingsNs
    + '". Choose another route name when adding a provider, or manage this route where that row is declared.')
  return true
}

/** The `/provider` command. */
export async function providerCommand(ctx: CommandContext, args: string): Promise<void> {
  const settings = ctx.host.get('settings') as unknown as SettingsService | undefined
  const llm = ctx.host.get('llm') as LLM | undefined
  if (settings === undefined) {
    ctx.notice('warning', 'The settings service is unavailable in this profile.')
    return
  }
  if (llm === undefined) {
    ctx.notice('warning', 'The LLM catalog service is unavailable.')
    return
  }
  const credentials = ctx.host.get('credentials') as CredentialsService | undefined
  const descriptor = settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')
  if (descriptor === undefined) {
    ctx.notice('warning', 'The llm-pi-ai settings namespace is unavailable; mount the llm-pi-ai Host row first.')
    return
  }
  const currentProviders = descriptor.value.providers
  const providerRecord: Record<string, unknown> = currentProviders !== null && typeof currentProviders === 'object' && !Array.isArray(currentProviders)
    ? currentProviders as Record<string, unknown>
    : {}

  if (args === 'list') {
    await listProviders(ctx, llm, credentials, providerRecord)
    return
  }
  if (args === '') {
    const route = await chooseProviderRoute(ctx, providerRecord, 'Open provider')
    if (route !== undefined)
      await editProvider(ctx, settings, llm, providerRecord, route)
    return
  }
  if (args === 'edit' || args.startsWith('edit ')) {
    const route = args === 'edit' ? await chooseProviderRoute(ctx, providerRecord, 'Open provider') : args.slice('edit '.length).trim()
    if (route !== undefined)
      await editProvider(ctx, settings, llm, providerRecord, route)
    return
  }
  if (args === 'models' || args.startsWith('models ')) {
    const route = args === 'models' ? undefined : args.slice('models '.length).trim()
    if (route === undefined || route === '') {
      ctx.notice('warning', 'Usage: /provider models <route>')
      return
    }
    if (!isValidProviderRoute(route)) {
      ctx.notice('warning', 'Invalid provider route "' + route + '".')
      return
    }
    await fetchProviderModels(ctx, settings, llm, route)
    return
  }
  if (args === 'input' || args.startsWith('input ')) {
    const raw = args === 'input' ? '' : args.slice('input '.length).trim()
    const selected = ctx.modelSelection.current
    let route = selected?.provider
    let model = selected?.model
    if (raw !== '') {
      const slash = raw.indexOf('/')
      if (slash === -1) {
        model = raw
      }
      else {
        route = raw.slice(0, slash)
        model = raw.slice(slash + 1)
      }
    }
    if (route === undefined || model === undefined || route === '' || model === '') {
      ctx.notice('warning', 'No model is selected. Usage: /provider input [provider/model]')
      return
    }
    if (reportProviderRow(ctx, llm, route)) return
    if (!isValidProviderRoute(route) || !Object.hasOwn(providerRecord, route)) {
      ctx.notice('warning', 'Provider "' + route + '" is not a configured llm-pi-ai route; adapters such as CodeBuddy manage their own input declarations.')
      return
    }
    await openModelInputEditor(ctx, route, model)
    return
  }
  if (args.startsWith('remove ')) {
    const route = args.slice('remove '.length).trim()
    if (route === '' || !isValidProviderRoute(route)) {
      ctx.notice('warning', 'Usage: /provider remove <route>')
      return
    }
    if (!Object.hasOwn(providerRecord, route)) {
      ctx.notice('warning', 'No configured provider route "' + route + '".')
      return
    }
    const confirmed = await showChoice(ctx.tui, ctx.palette, 'Remove provider ' + route + '?', [
      { value: 'yes', label: 'Remove', description: 'Delete this route from llm-pi-ai settings' },
      { value: 'no', label: 'Cancel' },
    ], 'Enter selects · Esc cancels', ctx.signal)
    if (confirmed !== 'yes')
      return
    const latest = settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')
    const latestProviders = latest?.value.providers
    if (latest === undefined || latestProviders === null || typeof latestProviders !== 'object'
      || Array.isArray(latestProviders) || !Object.hasOwn(latestProviders, route)) {
      ctx.notice('warning', 'Provider route "' + route + '" changed while the confirmation was open; run /provider remove again.')
      return
    }
    try {
      await settings.mutate('llm-pi-ai', [{ op: 'unset', path: ['providers', route] }], latest.revision)
      ctx.notice('info', 'Removed provider route: ' + route)
    }
    catch (error) {
      ctx.notice('error', 'Could not remove provider: ' + errorMessage(error))
    }
    return
  }
  if (args !== '' && args !== 'add') {
    ctx.notice('warning', 'Usage: /provider [add | list | edit [route] | models <route> | input [provider/model] | remove <route>]')
    return
  }
  await addProvider(ctx, {
    settings,
    llm,
    credentials,
    route: '',
    providerRecord,
    revision: descriptor.revision,
  })
}

/** Choose one configured route, or report that none exist. */
async function chooseProviderRoute(
  ctx: CommandContext,
  providerRecord: Record<string, unknown>,
  title: string,
): Promise<string | undefined> {
  const routes = Object.keys(providerRecord)
  if (routes.length === 0) {
    ctx.notice('info', 'No third-party providers configured. Use /provider add.')
    return undefined
  }
  return showChoice(ctx.tui, ctx.palette, title, routes.map(route => ({
    value: route,
    label: route,
    description: 'open provider configuration',
  })), 'Enter opens · Esc cancels', ctx.signal)
}

/** `/provider list`. */
async function listProviders(
  ctx: CommandContext,
  llm: LLM,
  credentials: CredentialsService | undefined,
  providerRecord: Record<string, unknown>,
): Promise<void> {
  const entries = Object.entries(providerRecord)
  if (entries.length === 0) {
    ctx.notice('info', 'No third-party providers configured. Use /provider add.')
    return
  }
  const rows: string[] = []
  for (const [route, raw] of entries) {
    let modelState: string
    try {
      modelState = String((await llm.listModels(route)).length) + ' model(s)'
    }
    catch {
      // A missing key or unreachable endpoint is not a provider with zero
      // models; say the catalogue is unavailable instead of implying empty.
      modelState = 'models unavailable'
    }
    const env = raw !== null && typeof raw === 'object' && typeof (raw as { readonly apiKeyEnv?: unknown }).apiKeyEnv === 'string'
      ? (raw as { readonly apiKeyEnv: string }).apiKeyEnv
      : undefined
    let envState = ''
    if (env !== undefined) {
      if (!isValidEnvName(env)) {
        envState = '  (invalid env name; remove this route and rotate the key)'
      }
      else if (process.env[env] !== undefined) {
        envState = '  ' + env
      }
      else {
        let stored = false
        let masked: string | undefined
        if (credentials !== undefined) {
          try {
            const info = await credentials.describe?.(env)
            if (info === undefined) stored = (await credentials.resolve(env))?.value !== undefined
            else {
              stored = info.configured ?? info.masked !== undefined
              masked = info.masked
            }
          }
          catch {
            // A credential-store read failure is shown as unset, not as a provider error.
          }
        }
        envState = '  ' + env + (masked === undefined ? stored ? ' (stored)' : ' (not set)' : ' (' + masked + ')')
      }
    }
    rows.push(route + '  ' + modelState + envState)
  }
  ctx.notice('info', 'Configured third-party providers:' + NL + rows.join(NL)
    + NL + 'Use /provider add to add one, /provider edit <route> to fetch models, /provider remove <route> to delete one.')
}

/** Discover the route's models and merge them into the profile. */
async function fetchProviderModels(ctx: CommandContext, settings: SettingsService, llm: LLM, route: string): Promise<void> {
  // Host discovery replays the installed catalogue for a known provider, so for
  // Codex it would write those static ids as an explicit list and drop the
  // levels the merge does not know. The account listing is the real source.
  if (route === CODEX_PROVIDER) {
    ctx.notice('warning', 'openai-codex models come from the account catalogue — use /codex models refresh.'
      + ' Discovery here only replays the installed catalogue and would drop xhigh/max efforts.')
    return
  }
  if (reportProviderRow(ctx, llm, route)) return
  const latest = settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')
  const providers = latest?.value.providers
  const raw = providers !== null && typeof providers === 'object' && !Array.isArray(providers)
    ? (providers as Record<string, unknown>)[route]
    : undefined
  if (latest === undefined || raw === undefined) {
    ctx.notice('warning', 'No configured provider route "' + route + '".')
    return
  }
  const profile = raw !== null && typeof raw === 'object'
    ? raw as { readonly baseURL?: unknown; readonly api?: unknown }
    : {}
  ctx.notice('info', 'Fetching available models for ' + route + '…')
  const discoveryAbort = new AbortController()
  const timeout = setTimeout(() => discoveryAbort.abort(), 8000)
  let discovered: readonly DiscoveredModel[] = []
  try {
    discovered = await llm.discoverModels('llm-pi-ai', {
      provider: route,
      ...(typeof profile.baseURL === 'string' ? { baseURL: profile.baseURL } : {}),
      ...(typeof profile.api === 'string' ? { api: profile.api } : {}),
    }, AbortSignal.any([ctx.signal, discoveryAbort.signal]))
  }
  catch (error) {
    if (ctx.signal.aborted) {
      ctx.notice('info', 'Model discovery cancelled.')
      return
    }
    ctx.notice('error', 'Could not fetch models for ' + route + ': ' + errorMessage(error))
    return
  }
  finally {
    clearTimeout(timeout)
  }
  if (discovered.length === 0) {
    ctx.notice('warning', 'The provider returned no models for ' + route + '.')
    return
  }
  const merged = mergeDiscoveredProviderModels(raw, discovered)
  // Write only the model list: the route came from a redacted describe() view,
  // so restating the whole object would replace secret fields with placeholders.
  const discoveredModels = Array.isArray(merged.provider.models) ? merged.provider.models : []
  try {
    if (reportProviderRow(ctx, llm, route)) return
    await settings.mutate('llm-pi-ai', [{ op: 'set', path: ['providers', route, 'models'], value: discoveredModels }], latest.revision)
  }
  catch (error) {
    ctx.notice('error', 'Fetched models but could not save them: ' + errorMessage(error))
    return
  }
  // Discovery only discloses modalities when the catalogue or the endpoint
  // states them, so say which models fell back to text-only instead of leaving
  // the operator to wonder why a listing produced no image declarations.
  const disclosed = discovered.filter(candidate => candidate.inputModalities !== undefined && candidate.inputModalities.length > 0).length
  const inputNote = disclosed === 0
    ? ' The listing disclosed no input types; every model was saved as text-only.'
    : (disclosed < discovered.length
        ? ' ' + String(discovered.length - disclosed) + ' model(s) disclosed no input types and were saved as text-only.'
        : '')
  ctx.notice('info', 'Fetched ' + String(discovered.length) + ' model(s) for ' + route + ': ' + String(merged.added) + ' added, ' + String(merged.updated) + ' refreshed.' + inputNote + ' Use /model to switch.')
}

/** The per-route edit menu. */
async function editProvider(
  ctx: CommandContext,
  settings: SettingsService,
  llm: LLM,
  providerRecord: Record<string, unknown>,
  route: string,
): Promise<void> {
  if (reportProviderRow(ctx, llm, route)) return
  if (!Object.hasOwn(providerRecord, route)) {
    ctx.notice('warning', 'No configured provider route "' + route + '".')
    return
  }
  const action = await showChoice(ctx.tui, ctx.palette, 'Provider ' + route, [
    { value: 'fetch', label: 'Fetch available models', description: 'Discover models from the configured endpoint and merge them into this route' },
    { value: 'input', label: 'Edit model input types', description: 'Declare Text only or Text + image for one model on this route' },
    { value: 'cancel', label: 'Cancel' },
  ], 'Enter selects · Esc cancels', ctx.signal)
  if (action === 'fetch')
    await fetchProviderModels(ctx, settings, llm, route)
  if (action === 'input')
    await chooseRouteModelInput(ctx, settings, llm, route)
}

/** Warn about a credential field that is not an exported environment name. */
function requireEnv(ctx: CommandContext, env: string): boolean {
  if (!isValidEnvName(env)) {
    ctx.notice('warning', 'The credential field must be an UPPERCASE environment variable name, not the API key. Provider was not saved.')
    return false
  }
  const value = process.env[env]
  if (value === undefined || value.trim() === '') {
    ctx.notice('warning', 'Environment variable ' + env + ' is not set in this dsh process. Export it before launching dsh, restart the TUI, then run /provider add again. Provider was not saved.')
    return false
  }
  return true
}

/** Ask for a model id and its limits when the endpoint listed nothing usable. */
async function readManualModel(ctx: CommandContext): Promise<{ id: string; name?: string; contextWindow: number; maxTokens: number } | undefined> {
  const modelId = await showTextInput(ctx.tui, ctx.palette, 'Model id', 'gpt-4o-mini', 'Exact model id sent on the wire · Esc cancels', ctx.signal)
  if (modelId === undefined)
    return undefined
  const contextRaw = await showTextInput(ctx.tui, ctx.palette, 'Context window', '128000', 'Positive integer; Enter keeps the default · Esc cancels', ctx.signal, '128000')
  if (contextRaw === undefined)
    return undefined
  // Suggest a cap bounded by the window just entered, so the default is never
  // larger than what the model can accept.
  const declaredWindow = Number(contextRaw)
  const suggestedMax = Number.isSafeInteger(declaredWindow) && declaredWindow > 0
    ? defaultMaxOutputTokens(declaredWindow)
    : DEFAULT_MAX_OUTPUT_TOKENS
  const maxRaw = await showTextInput(ctx.tui, ctx.palette, 'Max output tokens', String(suggestedMax), 'Positive integer; Enter keeps the default · Esc cancels', ctx.signal, String(suggestedMax))
  if (maxRaw === undefined)
    return undefined
  return { id: modelId, contextWindow: Number(contextRaw), maxTokens: Number(maxRaw) }
}

/** The guided `/provider add` wizard. */
async function addProvider(ctx: CommandContext, state: WizardState): Promise<void> {
  const { settings, llm, credentials, providerRecord } = state
  try {
    const kind = await showChoice(ctx.tui, ctx.palette, 'Provider type', [
      { value: 'openai-completions', label: 'Custom OpenAI-compatible gateway', description: 'Chat Completions endpoint; you supply baseURL and model' },
      { value: 'openai-responses', label: 'Custom OpenAI Responses gateway', description: 'Responses API endpoint; you supply baseURL and model' },
      { value: 'anthropic-messages', label: 'Custom Anthropic-compatible gateway', description: 'Messages API endpoint; you supply baseURL and model' },
      { value: 'google-generative-ai', label: 'Custom Google Gemini gateway', description: 'Generative Language API endpoint; you supply baseURL and model' },
      { value: 'catalog', label: 'Built-in pi-ai catalog route', description: 'Use a shipped provider catalog (for example openai, anthropic)' },
    ], 'Enter selects · Esc cancels', ctx.signal)
    if (kind === undefined)
      return
    let route: string | undefined
    let nativeEnv: string | undefined
    if (kind === 'catalog') {
      let directory: readonly ConfigurableProviderEntry[] = []
      try {
        directory = configurableProvidersIn(llm.listConfigurableProviders(), 'llm-pi-ai')
      }
      catch {
        directory = []
      }
      if (directory.length === 0) {
        ctx.notice('warning', 'The built-in provider directory is unavailable; enter a shipped pi-ai catalog id manually.')
        route = await showTextInput(ctx.tui, ctx.palette, 'Provider route', 'anthropic', 'Shipped pi-ai catalog id · Esc cancels', ctx.signal)
      }
      else {
        const picked = await showSearchChoice(ctx.tui, ctx.palette, 'Built-in provider · ' + String(directory.length) + ' available', directory.map((entry) => {
          const env = nativeAuthEnv(entry)
          return {
            value: entry.provider,
            label: entry.provider,
            description: [
              ...(entry.displayName !== undefined && entry.displayName !== entry.provider ? [entry.displayName] : []),
              ...(env === undefined ? [] : ['native env ' + env]),
            ].join(' · '),
          }
        }), 'Type to filter · Enter selects · Esc cancels', ctx.signal)
        if (picked !== undefined) {
          route = picked
          nativeEnv = nativeAuthEnv(directory.find(entry => entry.provider === picked) ?? { provider: picked })
        }
      }
    }
    else {
      route = await showTextInput(ctx.tui, ctx.palette, 'Provider route', 'my-gateway', 'lowercase letters, digits, hyphens · Esc cancels', ctx.signal)
    }
    if (route === undefined)
      return
    if (!isValidProviderRoute(route)) {
      ctx.notice('warning', 'Provider route must start with a letter and contain only lowercase letters, digits, and hyphens.')
      return
    }
    if (reportProviderRow(ctx, llm, route)) return
    const envDefault = nativeEnv ?? defaultApiKeyEnv(route)
    const baseURL = kind === 'catalog'
      ? undefined
      : await showTextInput(ctx.tui, ctx.palette, 'Base URL', 'https://api.example.com/v1', 'OpenAI-compatible API root · Esc cancels', ctx.signal)
    if (kind !== 'catalog' && baseURL === undefined)
      return
    const credentialSource = await showChoice(ctx.tui, ctx.palette, 'Credential source', [
      ...(nativeEnv === undefined ? [] : [{ value: 'native', label: 'Use built-in environment auth', description: 'Leave the profile key unset; the provider reads ' + nativeEnv }]),
      { value: 'store', label: 'Store API key in DSH credentials', description: 'Recommended; key goes to the credential store, not the profile' },
      { value: 'env', label: 'Use an environment variable', description: 'Read a key exported before dsh started' },
    ], 'Enter selects · Esc cancels', ctx.signal)
    if (credentialSource === undefined)
      return
    let env: string | undefined
    let apiKey: string | undefined
    // The credential write waits until every confirmation and validation has
    // passed: storing it here would rotate a working key even when the wizard
    // is cancelled at a later step.
    let pendingSecret: { readonly env: string; readonly value: string } | undefined
    if (credentialSource === 'native') {
      env = undefined
    }
    else if (credentialSource === 'store') {
      if (credentials === undefined) {
        ctx.notice('warning', 'The credential store is unavailable in this profile; choose the environment-variable option instead.')
        return
      }
      // Validate the reference before prompting for the secret so a bad name
      // cannot end the wizard after the key was typed.
      env = envDefault
      if (!isValidEnvName(env)) {
        ctx.notice('warning', 'The derived credential reference "' + env + '" is not a valid environment variable name; choose the environment-variable option instead.')
        return
      }
      const secret = await showTextInput(ctx.tui, ctx.palette, 'API key (stored in DSH credentials)', 'paste the key here', 'Visible while typing; stored outside the profile config · Esc cancels', ctx.signal)
      if (secret === undefined)
        return
      const value = secret.trim()
      if (value === '') {
        ctx.notice('warning', 'API key must not be empty.')
        return
      }
      pendingSecret = { env, value }
      apiKey = value
    }
    else {
      const value = await showTextInput(ctx.tui, ctx.palette, 'API key env var NAME (not the key)', envDefault, 'UPPERCASE name like MY_GATEWAY_KEY; export the secret before launch · Esc cancels', ctx.signal, envDefault)
      if (value === undefined)
        return
      if (!requireEnv(ctx, value))
        return
      env = value
      apiKey = process.env[value]!
    }
    let provider: Record<string, unknown>
    let chosenModel: string | undefined
    let savedInput: 'text only' | 'text+image' | undefined
    let discovered: readonly DiscoveredModel[] = []
    if (kind === 'catalog') {
      provider = buildCatalogProvider(env)
    }
    else {
      if (baseURL === undefined)
        return
      ctx.notice('info', 'Discovering models from ' + baseURL + '…')
      const discoveryAbort = new AbortController()
      const timeout = setTimeout(() => discoveryAbort.abort(), 5000)
      try {
        discovered = await llm.discoverModels('llm-pi-ai', {
          baseURL,
          api: kind,
          apiKey,
        }, AbortSignal.any([ctx.signal, discoveryAbort.signal]))
      }
      catch (error) {
        if (ctx.signal.aborted) {
          ctx.notice('info', 'Model discovery cancelled.')
          return
        }
        ctx.notice('warning', 'Automatic model discovery failed: ' + errorMessage(error) + ' — falling back to manual model id.')
      }
      finally {
        clearTimeout(timeout)
      }
      let model: WizardModel | undefined
      if (discovered.length > 0) {
        const choice = await showChoice(ctx.tui, ctx.palette, 'Select model from ' + route, [
          ...discovered.map((candidate, index) => ({
            value: String(index),
            label: candidate.id,
            description: candidate.name ?? 'discovered by the endpoint',
          })),
          { value: '__manual__', label: 'Enter model id manually', description: 'Use a model the endpoint did not list' },
        ], 'Enter selects · Esc cancels', ctx.signal)
        if (choice === undefined)
          return
        if (choice === '__manual__') {
          model = await readManualModel(ctx)
        }
        else {
          const found = discovered[Number(choice)]
          if (found !== undefined) {
            const contextWindow = typeof found.contextWindow === 'number' && found.contextWindow > 0 ? found.contextWindow : 128000
            model = {
              id: found.id,
              ...(found.name === undefined ? {} : { name: found.name }),
              contextWindow,
              maxTokens: typeof found.maxTokens === 'number' && found.maxTokens > 0 ? found.maxTokens : defaultMaxOutputTokens(contextWindow),
              ...(found.inputModalities === undefined ? {} : { inputModalities: found.inputModalities }),
            }
          }
        }
      }
      else {
        ctx.notice('info', 'No models discovered from the endpoint; entering model id manually.')
        model = await readManualModel(ctx)
      }
      if (model === undefined)
        return
      // Discovery discloses modalities only when the catalogue or endpoint
      // states them. A custom gateway listing usually does not, so the choice
      // falls back to text-only but stays overridable: a model can accept
      // images without ever advertising them (measured on command-code).
      const supportsImage = model.inputModalities?.includes('image') === true
      const disclosed = model.inputModalities !== undefined && model.inputModalities.length > 0
      const inputChoice = await showChoice(ctx.tui, ctx.palette, 'Input modalities', supportsImage
        ? [
            { value: 'image', label: 'Text + image', description: 'The endpoint reports image input' },
            { value: 'text', label: 'Text only', description: 'Override only if this model rejects images' },
          ]
        : [
            { value: 'text', label: 'Text only', description: disclosed ? 'The endpoint reports text input only' : 'Default: the listing disclosed no input types' },
            { value: 'image', label: 'Text + image', description: disclosed ? 'Override only if this model accepts images' : 'Only if this model accepts image input' },
          ], 'Enter selects · Esc cancels', ctx.signal)
      if (inputChoice === undefined)
        return
      const input = inputChoice === 'image' ? ['text', 'image'] as const : ['text'] as const
      savedInput = inputChoice === 'image' ? 'text+image' : 'text only'
      const reasoningRaw = await showTextInput(ctx.tui, ctx.palette, 'Reasoning levels', 'low, medium, high', 'Comma-separated: off/minimal/low/medium/high/xhigh/max; blank = no reasoning · Esc cancels', ctx.signal, 'low,medium,high')
      if (reasoningRaw === undefined)
        return
      let reasoningEfforts: Record<string, string | null> | undefined
      try {
        reasoningEfforts = parseReasoningLevels(reasoningRaw)
      }
      catch (error) {
        ctx.notice('warning', 'Invalid reasoning levels: ' + errorMessage(error))
        return
      }
      chosenModel = model.id
      provider = buildCustomProvider({
        route,
        api: kind as ProviderProtocol,
        baseURL,
        apiKeyEnv: env ?? envDefault,
        modelId: model.id,
        ...(model.name === undefined ? {} : { modelName: model.name }),
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
        input,
        ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
      })
      const selectedModels = (provider as { models?: Record<string, unknown>[] }).models
      if (Array.isArray(selectedModels)) {
        for (const candidate of discovered) {
          if (candidate.id === model.id)
            continue
          selectedModels.push(buildDiscoveredModelEntry(candidate))
        }
      }
    }
    const readSnapshot = (): { record: Record<string, unknown>; revision: number } => {
      const row = settings.describe({ redactSecrets: true }).find(candidate => candidate.ns === 'llm-pi-ai')
      const providers = row?.value.providers
      return {
        record: providers !== null && typeof providers === 'object' && !Array.isArray(providers)
          ? providers as Record<string, unknown> : {},
        revision: row?.revision ?? state.revision,
      }
    }
    let snapshot = readSnapshot()
    const isNewRoute = !Object.hasOwn(snapshot.record, route)
    let ops: SettingsPathOp[]
    let keyReference = (provider as { apiKeyEnv?: string }).apiKeyEnv ?? nativeEnv
    if (isNewRoute) {
      ops = [{ op: 'set', path: ['providers', route], value: provider }]
    }
    else if (kind === 'catalog') {
      const confirmed = await showChoice(ctx.tui, ctx.palette, 'Provider route ' + route + ' already exists', [
        { value: 'yes', label: 'Replace credential', description: 'Update only this route credential reference; models and overrides stay' },
        { value: 'no', label: 'Cancel' },
      ], 'Enter selects · Esc cancels', ctx.signal)
      if (confirmed !== 'yes')
        return
      snapshot = readSnapshot()
      if (!Object.hasOwn(snapshot.record, route)) {
        ctx.notice('warning', 'Provider settings changed while this wizard was open; run the command again.')
        return
      }
      // Replace the credential reference only: restating the route object would
      // silently drop its models, modelOverrides, and any other field.
      ops = env === undefined
        ? [{ op: 'unset', path: ['providers', route, 'apiKeyEnv'] }]
        : [{ op: 'set', path: ['providers', route, 'apiKeyEnv'], value: env }]
      keyReference = env ?? nativeEnv
    }
    else {
      const confirmed = await showChoice(ctx.tui, ctx.palette, 'Provider route ' + route + ' already exists', [
        { value: 'merge', label: 'Add/replace this model, keep other models', description: 'Append to the existing route and keep its other models' },
        { value: 'replace', label: 'Replace entire route', description: 'Discard the existing model list' },
        { value: 'cancel', label: 'Cancel' },
      ], 'Enter selects · Esc cancels', ctx.signal)
      if (confirmed === undefined || confirmed === 'cancel')
        return
      snapshot = readSnapshot()
      if (!Object.hasOwn(snapshot.record, route)) {
        ctx.notice('warning', 'Provider settings changed while this wizard was open; run the command again.')
        return
      }
      if (confirmed === 'merge') {
        const existing = snapshot.record[route]
        const merged = mergeProviderModel(existing, provider)
        // Write only the fields this wizard owns. The existing route came from a
        // redacted describe() view, so restating it would overwrite secret
        // fields with their placeholders.
        ops = Object.keys(provider)
          .filter(field => field !== 'models')
          .map(field => ({ op: 'set', path: ['providers', route, field], value: provider[field] }))
        const mergedModels = Array.isArray(merged.models) ? merged.models : []
        ops.push({ op: 'set', path: ['providers', route, 'models'], value: mergedModels })
      }
      else {
        // An explicit full replacement is built from the wizard's own values, not
        // from the redacted view, so restating the route is safe here.
        ops = [{ op: 'set', path: ['providers', route], value: provider }]
      }
    }
    try {
      if (reportProviderRow(ctx, llm, route)) return
      await settings.mutate('llm-pi-ai', ops, snapshot.revision)
    }
    catch (error) {
      ctx.notice('error', 'Could not save provider: ' + errorMessage(error))
      return
    }
    if (reportProviderRow(ctx, llm, route)) return
    if (pendingSecret !== undefined && credentials !== undefined) {
      try {
        await credentials.set(pendingSecret.env, pendingSecret.value)
      }
      catch (error) {
        if (isNewRoute) {
          const afterSave = settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')
          try {
            await settings.mutate('llm-pi-ai', [{ op: 'unset', path: ['providers', route] }], afterSave?.revision)
            ctx.notice('error', 'Could not store API key; rolled back new provider route ' + route + ': ' + errorMessage(error))
            return
          }
          catch {
            // Fall through to report the partial state when rollback also fails.
          }
        }
        ctx.notice('error', 'Provider route ' + route + ' was saved, but the API key could not be stored: ' + errorMessage(error))
        return
      }
      ctx.notice('info', 'Stored API key under credential reference ' + pendingSecret.env + '.')
      if (reportProviderRow(ctx, llm, route)) return
    }
    ctx.notice('info', 'Saved provider route: ' + route
      + (savedInput === undefined ? '' : ' · input ' + savedInput)
      + ' · key is read from ' + (keyReference ?? 'no credential reference'))
    if (chosenModel !== undefined) {
      await selectModel(ctx, llm, route + '/' + chosenModel)
      return
    }
    let models: readonly { readonly id: string; readonly name: string; readonly description?: string }[] = []
    try {
      models = await llm.listModels(route)
    }
    catch (error) {
      ctx.notice('warning', 'Provider saved, but its model list is currently unavailable: ' + errorMessage(error))
      return
    }
    if (models.length === 0) {
      ctx.notice('warning', 'Provider saved, but /model sees no models yet. Export '
        + String((provider as { apiKeyEnv?: string }).apiKeyEnv ?? nativeEnv ?? 'the API key env var')
        + ' before launching dsh, then restart the TUI or run /model.')
      return
    }
    const selected = await showChoice(ctx.tui, ctx.palette, 'Model for ' + route, models.map(model => ({
      value: route + '/' + model.id,
      label: model.id,
      description: model.name,
    })), 'Enter selects · Esc keeps the current model', ctx.signal)
    if (selected !== undefined)
      await selectModel(ctx, llm, selected)
  }
  catch (error) {
    ctx.notice('error', 'Provider setup failed: ' + errorMessage(error))
  }
}
