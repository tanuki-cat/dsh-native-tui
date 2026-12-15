/**
 * DSH LLM adapter for the two CodeBuddy deployments.
 *
 * One adapter instance owns both routes; their profile tables are static, so
 * every operation reads the same facts and only the model catalogue is mutable
 * state. The credential is resolved (and rotated) per stream call, so a
 * sign-in or a rotation reaches the next request without a restart.
 *
 * @module dsh-native-tui/codebuddy/adapter
 */

import { LlmAdapter, LlmError, ReasoningEffortId, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type {
  ContentBlock,
  GenerateOptions,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
  ResolvedRetryPolicy,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { accessToken, logout, readGrant, type CredentialStoreLike } from './auth.js'
import { discoverModels, seedCatalogue, TEXT_ONLY, type CatalogueModel, type InputModality } from './models.js'
import { DEFAULT_CONTEXT_WINDOW, PROFILES, getProfile, type CodeBuddyProfile } from './profiles.js'
import { buildChatPayload, imageTargetOf, type ImageRequestTarget, type WireImageReader } from './wire.js'
import { streamChat } from './stream.js'

/** Catalogue freshness window: a picker open after this refreshes once. */
const CATALOGUE_TTL_MS = 5 * 60 * 1000

/** Ceiling for one lazy catalogue refresh. */
const CATALOGUE_TIMEOUT_MS = 15_000

/**
 * How long a failed refresh keeps the route from asking again.
 *
 * Without it, an unreachable catalogue endpoint costs every `resolveModel` and
 * `prepareCall` of the outage a full timeout, which is a 15-second stall on
 * every turn. The wait is short: a recovered gateway is picked up on the next
 * attempt, and an explicit `/codebuddy models refresh` bypasses it.
 */
const CATALOGUE_FAILURE_BACKOFF_MS = 30_000

/** Host retry defaults, read once so the policy below can extend their code set. */
const HOST_RETRY_DEFAULTS = resolveRetryPolicy(undefined, 'codebuddy retryPolicy')

interface CatalogueRefreshRun {
  readonly controller: AbortController
  readonly waiters: Set<AbortSignal>
  unpinned: number
  promise: Promise<void>
}

/**
 * Wait for a shared catalogue attempt, or stop waiting when this caller aborts.
 * The request is aborted only after every waiter has gone away, so one
 * caller's cancellation cannot deny the refreshed catalogue to the others.
 * @param run - the shared catalogue refresh.
 * @param signal - this caller's cancellation.
 */
async function waitForCatalogueAttempt(run: CatalogueRefreshRun, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) {
    run.unpinned += 1
    try { await run.promise } finally { run.unpinned -= 1 }
    return
  }
  if (signal.aborted) return
  await new Promise<void>(resolve => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      run.waiters.delete(signal)
      resolve()
    }
    const onAbort = (): void => {
      if (settled) {
        // Keep the caller-signal link after completion: a late cancellation
        // still aborts the request signal the caller observed (and is a no-op
        // for the already finished shared refresh).
        if (!run.controller.signal.aborted) run.controller.abort(new Error('catalogue refresh cancelled'))
        return
      }
      done()
      if (run.waiters.size === 0 && run.unpinned === 0 && !run.controller.signal.aborted) {
        run.controller.abort(new Error('catalogue refresh cancelled'))
      }
    }
    run.waiters.add(signal)
    signal.addEventListener('abort', onAbort, { once: true })
    run.promise.then(done, done)
  })
}

/**
 * Retry policy for both CodeBuddy routes: the host defaults plus
 * `INCOMPLETE_STREAM`, raised when the gateway closed a stream without a finish
 * frame. That completion cannot be resumed, so replaying the request is the
 * only way to recover it.
 */
const RETRY_POLICY: ResolvedRetryPolicy = resolveRetryPolicy({
  mode: 'normal',
  retryableCodes: [
    // Omission of config always resolves to a normal policy, so this guard only
    // narrows the union for the compiler; it never drops a code in practice.
    ...(HOST_RETRY_DEFAULTS.mode === 'normal' ? HOST_RETRY_DEFAULTS.retryableCodes : []),
    'INCOMPLETE_STREAM',
  ],
}, 'codebuddy retryPolicy')

/** Mutable per-route state: the catalogue and the last refresh outcome. */
interface ProfileState {
  models: CatalogueModel[]
  lastRefresh?: number
  lastError?: string
  /** Earliest instant a failed refresh may be attempted again. */
  retryAfter?: number
  /** Access token the failed attempt used, so a changed credential bypasses the wait. */
  lastFailedAccess?: string
  refreshing?: CatalogueRefreshRun
}

/** One route's advertised state, for the /codebuddy status surface. */
export interface ProfileStatus {
  readonly id: string
  readonly name: string
  readonly modelCount: number
  readonly lastRefresh?: number
  readonly lastError?: string
}

/** One catalogue refresh outcome. */
export interface RefreshOutcome {
  readonly id: string
  readonly error?: string
}

/** Where one model's declared modalities came from. */
export type ModalitySource = 'catalogue' | 'override' | 'seed'

/**
 * Why a declaration the route wanted was narrowed before the harness read it.
 *
 * The only narrowing this route performs is the attachment fallback: a model
 * declared with images by the catalogue or by an operator override is still
 * declared text-only when this composition cannot produce image bytes. Naming
 * the cause is what lets a reader tell a working override from an inactive one.
 */
export type ModalityDegradation = 'no-attachment-service'

/** One model as the /codebuddy models surface reports it. */
export interface ModelSummary {
  readonly id: string
  /** What the harness gate will read for this model right now. */
  readonly inputModalities: readonly InputModality[]
  /** What the catalogue states, before any override or attachment fallback. */
  readonly statedModalities: readonly InputModality[]
  /** The declaration in force before the attachment fallback, override included. */
  readonly declaredModalities: readonly InputModality[]
  readonly source: ModalitySource
  /** Set when {@link declaredModalities} asked for images this composition cannot send. */
  readonly degraded?: ModalityDegradation
}

/** One image the harness hands an adapter: normalized bytes plus display size. */
type ImageRef = Extract<ContentBlock, { type: 'image' }>['attachment']

/** Attachment capability this adapter reads request-size images from. */
export interface AttachmentImageService {
  readImageRequest(
    ref: ImageRef,
    target: ImageRequestTarget,
    signal?: AbortSignal,
  ): Promise<{ data: Uint8Array; mediaType: string }>
}

/** One operator claim about a model the catalogue cannot answer for. */
export interface ModelOverride {
  /** Modalities to declare instead of the catalogue's. */
  readonly input?: readonly InputModality[]
}

/** Constructor dependencies of {@link CodeBuddyAdapter}. */
export interface CodeBuddyAdapterOptions {
  /** The credential seam, or undefined in a composition without one. */
  store: () => CredentialStoreLike | undefined
  /** Host projection for durable file references, when the runtime offers one. */
  resolveFileText?: (ref: unknown) => string
  /**
   * Attachment service, when this composition mounts one. Without it an image
   * cannot be turned into bytes, so every model stays text-only regardless of
   * what the catalogue states.
   */
  resolveAttachments?: () => AttachmentImageService | undefined
  /**
   * Per-model modality overrides, keyed by model id. The catalogue decides by
   * default; this exists for the models it describes conservatively — measured
   * 2026-10-19, `default` and `glm-5.0` declare no images and still read them.
   */
  models?: Readonly<Record<string, ModelOverride>>
  /** Optional image occurrence budget for both routes. */
  maxRequestImages?: number
  /**
   * Reads the system prompt template sent in place of the harness-composed
   * one. Called per request so a live settings edit applies to the next turn;
   * `{prompt}` keeps the harness prompt at that position. See
   * `WirePromptOptions`.
   */
  systemPrompt?: () => string | undefined
  /** Observe a contained catalogue or credential failure. */
  onDiagnostic?: (message: string) => void
}

/** The credential seam, or the failure that names what is missing. */
function requireStore(store: CredentialStoreLike | undefined): CredentialStoreLike {
  if (store === undefined) {
    throw new LlmError(
      'codebuddy: this composition mounts no credentials service, so there is nowhere to store or read a'
      + ' CodeBuddy sign-in; mount one (dsh-credentials-local) to use these routes',
      'NO_CREDENTIAL_STORE',
    )
  }
  return store
}

/**
 * Both CodeBuddy routes as one harness adapter.
 */
export class CodeBuddyAdapter extends LlmAdapter {
  private readonly states = new Map<string, ProfileState>()

  constructor(private readonly config: CodeBuddyAdapterOptions) {
    super()
    for (const profile of PROFILES) {
      this.states.set(profile.id, { models: seedCatalogue(profile) })
    }
  }

  /** The profile for one route, or the not-owned failure. */
  private profileOf(provider: string): CodeBuddyProfile {
    const profile = getProfile(provider)
    if (profile === undefined) throw new LlmError('codebuddy adapter does not own provider "' + provider + '"', 'NO_ADAPTER')
    return profile
  }

  /** The mutable state for one route. */
  private stateOf(profile: CodeBuddyProfile): ProfileState {
    const state = this.states.get(profile.id)
    if (state === undefined) throw new LlmError('codebuddy adapter has no state for "' + profile.id + '"', 'NO_ADAPTER')
    return state
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.profileOf(provider).name }
  }

  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return RETRY_POLICY
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve().then(async () => {
      const profile = this.profileOf(provider)
      const state = this.stateOf(profile)
      await this.refreshCatalogue(profile, state, false)
      // One capability lookup per listing, not one per model.
      const imageService = this.attachmentService() !== undefined
      return state.models.map(model => ({
        provider,
        id: model.id,
        name: model.name,
        inputModalities: this.modalitiesOf(model, imageService),
      }))
    })
  }

  /**
   * The attachment service, or undefined when this composition cannot send
   * image bytes.
   *
   * The host resolves a missing service to undefined; a resolver that throws
   * is a broken composition, not an image capability, so it reads as "no
   * service" instead of failing every model listing or the turn that hit it.
   * @returns the service, or undefined.
   */
  private attachmentService(): AttachmentImageService | undefined {
    try {
      return this.config.resolveAttachments?.()
    }
    catch (error) {
      this.config.onDiagnostic?.('attachment service unavailable: '
        + (error instanceof Error ? error.message : String(error)))
      return undefined
    }
  }

  /**
   * The operator's modality claim for one model, when there is one.
   *
   * The schema fills a written but empty `input` with `[]`; a model that
   * accepts nothing is neither a state this route can send nor one an operator
   * could have meant, so an empty list is treated as no claim at all.
   * @param modelId - catalogue model id.
   * @returns the declared modalities, or undefined.
   */
  private overrideOf(modelId: string): readonly InputModality[] | undefined {
    const input = this.config.models?.[modelId]?.input
    return input !== undefined && input.length > 0 ? input : undefined
  }

  /**
   * The modalities this route wants for one catalogue entry, before any
   * composition limit applies. An override wins when it states something;
   * otherwise the catalogue answers.
   * @param model - catalogue entry.
   * @returns the declared modalities.
   */
  private declaredModalitiesOf(model: CatalogueModel): readonly InputModality[] {
    return this.overrideOf(model.id) ?? model.inputModalities
  }

  /**
   * Modalities to declare for one catalogue entry.
   *
   * A composition without an attachment service cannot produce image bytes at
   * all, so declaring images there would only fail the turn later. That the
   * narrowing happened is reported by {@link CodeBuddyAdapter.models}, not
   * swallowed here.
   * @param model - catalogue entry.
   * @param imageService - whether this composition can read image bytes.
   * @returns the modalities the harness gate reads.
   */
  private modalitiesOf(model: CatalogueModel, imageService: boolean): readonly InputModality[] {
    const declared = this.declaredModalitiesOf(model)
    if (!declared.includes('image')) return declared
    return imageService ? declared : TEXT_ONLY
  }

  /** The request-image projection this route actually sends. */
  override imageRequestTarget(_provider: string, _model: string, image: ImageRef): ImageRequestTarget {
    return imageTargetOf(image)
  }

  override resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    return Promise.resolve().then(async () => {
      const profile = this.profileOf(provider)
      return this.modelInfo(profile, model, await this.catalogueOf(profile, signal))
    })
  }

  /**
   * The route's catalogue, refreshed when stale.
   *
   * A capability lookup must not answer from the seed list: a seed is an id,
   * not a capability claim, so a cold route would report no reasoning levels
   * for a model that has them — and the host rejects the effort the session
   * had already selected with UNSUPPORTED_REASONING_EFFORT before the first
   * picker ever refreshed the catalogue. The refresh is the same TTL-bounded
   * one a listing performs, so a warm route costs no request.
   * @param profile - route to read.
   * @param signal - caller cancellation for the refresh request.
   * @returns the models capability questions are answered from.
   */
  private async catalogueOf(profile: CodeBuddyProfile, signal?: AbortSignal): Promise<readonly CatalogueModel[]> {
    const state = this.stateOf(profile)
    await this.refreshCatalogue(profile, state, false, signal)
    return state.models
  }

  /** Exact model metadata, with a conservative fallback for an unlisted id. */
  private modelInfo(
    profile: CodeBuddyProfile,
    model: string,
    models: readonly CatalogueModel[],
  ): LlmResolvedModelInfo {
    const imageService = this.attachmentService() !== undefined
    const known = models.find(entry => entry.id === model)
    if (known === undefined) {
      // Core routing accepts unlisted model ids; a catalogue that is stale or
      // account-restricted must not make a hand-typed model unroutable. An
      // unlisted id carries no capability claim, so it stays text-only even
      // when an override names it — the model is not in the catalogue yet.
      return {
        provider: profile.id,
        id: model,
        name: model,
        inputModalities: TEXT_ONLY,
        context: { contextWindow: DEFAULT_CONTEXT_WINDOW },
      }
    }
    const efforts: { id: ReturnType<typeof ReasoningEffortId>; name: string }[] = []
    if (known.canDisableThinking !== false) efforts.push({ id: ReasoningEffortId('off'), name: 'Off' })
    for (const effort of known.reasoningEfforts ?? []) {
      if (effort === 'off') continue
      efforts.push({ id: ReasoningEffortId(effort), name: effort.charAt(0).toUpperCase() + effort.slice(1) })
    }
    return {
      provider: profile.id,
      id: known.id,
      name: known.name,
      inputModalities: this.modalitiesOf(known, imageService),
      context: { contextWindow: known.contextWindow },
      defaultMaxTokens: known.maxTokens,
      ...(efforts.length === 0 ? {} : { reasoning: { efforts } }),
    }
  }

  override prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    return Promise.resolve().then(async () => {
      const profile = this.profileOf(provider)
      const info = this.modelInfo(profile, model, await this.catalogueOf(profile, signal))
      return {
        model: info,
        stream: (options: GenerateOptions) => this.streamWithProfile(options, profile),
      }
    })
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.streamWithProfile(options, this.profileOf(options.provider))
  }

  /** Resolve the credential, build the body and stream one call. */
  private async * streamWithProfile(options: GenerateOptions, profile: CodeBuddyProfile): AsyncGenerator<StreamChunk> {
    const store = requireStore(this.config.store())
    const signal = options.signal
    const access = await accessToken(store, profile, signal)
    const attachments = this.attachmentService()
    const systemPrompt = this.config.systemPrompt?.()
    const payload = await buildChatPayload(options, profile, this.config.resolveFileText, {
      ...(attachments === undefined ? {} : { reader: attachments as WireImageReader }),
      ...(this.config.maxRequestImages === undefined ? {} : { maxRequestImages: this.config.maxRequestImages }),
      onDiagnostic: message => this.config.onDiagnostic?.(profile.id + ': ' + message),
    }, systemPrompt === undefined || systemPrompt === '' ? {} : { systemPrompt })
    yield* streamChat({
      profile,
      model: options.model,
      payload,
      access,
      ...(signal === undefined ? {} : { signal }),
      // One controlled replay: the first 401 rotates the grant and retries,
      // reusing a token a concurrent request already rotated when possible.
      reauthorize: (rejected: string, recoverySignal?: AbortSignal) =>
        accessToken(store, profile, recoverySignal ?? signal, true, rejected),
    })
  }

  /**
   * Ensure the catalogue is fresh, at most once per TTL.
   *
   * A failure is remembered for a short cooldown so an outage does not cost
   * every capability question a full request timeout, and the credential is
   * resolved through {@link accessToken} so an expired grant is rotated before
   * the request rather than answering the catalogue with a dead token.
   * @param profile - route to refresh.
   * @param state - the route's mutable state.
   * @param force - refresh even when the catalogue is still fresh.
   * @param signal - caller cancellation for the request.
   */
  private async refreshCatalogue(
    profile: CodeBuddyProfile,
    state: ProfileState,
    force: boolean,
    signal?: AbortSignal,
  ): Promise<void> {
    const store = this.config.store()
    if (store === undefined) return
    if (signal?.aborted === true) return
    if (!force) {
      if (state.lastRefresh !== undefined && Date.now() - state.lastRefresh < CATALOGUE_TTL_MS) return
      if (state.retryAfter !== undefined && Date.now() < state.retryAfter) {
        // A credential that changed since the failure — a fresh login or a
        // rotation — is a reason to try again at once: the recorded outage may
        // belong to the credential that just went away.
        const current = await readGrant(store, profile)
        if (current === undefined) return
        if (state.lastFailedAccess !== undefined && current.access === state.lastFailedAccess) return
        state.retryAfter = undefined
      }
    }
    else {
      // An explicit refresh is a human asking again; it must not be swallowed
      // by the cooldown a previous attempt recorded.
      state.retryAfter = undefined
    }
    if (state.refreshing !== undefined) {
      await waitForCatalogueAttempt(state.refreshing, signal)
      return
    }
    // The shared attempt is cancelled only when every waiter is gone. The
    // module's timeout remains its own absolute ceiling.
    const controller = new AbortController()
    const timeout = AbortSignal.timeout(CATALOGUE_TIMEOUT_MS)
    const requestSignal = AbortSignal.any([controller.signal, timeout])
    const attempt = (async () => {
      let access: string | undefined
      let priorAccess: string | undefined
      try {
        priorAccess = (await readGrant(store, profile))?.access
        access = await accessToken(store, profile, requestSignal)
        const result = await discoverModels(profile, access, requestSignal)
        if (result.error !== undefined) {
          if (controller.signal.aborted) return
          this.recordCatalogueFailure(profile, state, this.describeCatalogueFailure(result.error, requestSignal), access)
          return
        }
        if (controller.signal.aborted) return
        state.models = result.models
        state.lastRefresh = Date.now()
        state.lastError = undefined
        state.retryAfter = undefined
        state.lastFailedAccess = undefined
      }
      catch (error) {
        if (controller.signal.aborted) return
        // A missing sign-in costs no request and is repaired by logging in, so
        // it is reported without a cooldown that would outlast the sign-in.
        if (error instanceof LlmError && error.code === 'MISSING_CREDENTIAL') {
          state.lastError = 'not signed in'
          state.lastFailedAccess = undefined
          return
        }
        const message = error instanceof Error ? error.message : String(error)
        this.recordCatalogueFailure(profile, state, this.describeCatalogueFailure(message, requestSignal), access ?? priorAccess)
      }
    })()
    const run: CatalogueRefreshRun = { controller, waiters: new Set(), unpinned: 0, promise: attempt }
    state.refreshing = run
    void attempt.finally(() => {
      if (state.refreshing === run) state.refreshing = undefined
    }).catch(() => {})
    await waitForCatalogueAttempt(run, signal)
  }

  /** Name the module's own ceiling instead of the abort it produces. */
  private describeCatalogueFailure(message: string, requestSignal: AbortSignal): string {
    return requestSignal.aborted
      ? 'the catalogue request timed out after ' + String(CATALOGUE_TIMEOUT_MS) + 'ms'
      : message
  }

  /** Remember one failed refresh and start its cooldown. */
  private recordCatalogueFailure(
    profile: CodeBuddyProfile,
    state: ProfileState,
    message: string,
    access: string | undefined,
  ): void {
    state.lastError = message
    state.retryAfter = Date.now() + CATALOGUE_FAILURE_BACKOFF_MS
    // Which credential failed, so a later login or rotation bypasses the wait.
    state.lastFailedAccess = access
    this.config.onDiagnostic?.(profile.id + ': catalogue refresh failed: ' + message)
  }

  /**
   * Every model of one route with the modalities it will actually declare.
   *
   * Reports the override and the attachment fallback separately from the
   * catalogue's own claim, because a model can say `image` and still be
   * declared text-only when this composition cannot read attachment bytes. An
   * operator override that is narrowed the same way is marked `degraded`, so
   * the surface can say the override is inactive instead of reporting it as
   * applied.
   * @param profileId - route to report.
   * @returns one entry per model, in catalogue order.
   */
  models(profileId: string): readonly ModelSummary[] {
    const state = this.stateOf(this.profileOf(profileId))
    const imageService = this.attachmentService() !== undefined
    return state.models.map((model) => {
      const declared = this.declaredModalitiesOf(model)
      const degraded = declared.includes('image') && !imageService
      return {
        id: model.id,
        inputModalities: this.modalitiesOf(model, imageService),
        statedModalities: model.inputModalities,
        declaredModalities: declared,
        source: this.overrideOf(model.id) !== undefined
          ? 'override'
          : state.lastRefresh === undefined ? 'seed' : 'catalogue',
        ...(degraded ? { degraded: 'no-attachment-service' as const } : {}),
      }
    })
  }

  /** Advertised state of both routes, for /codebuddy status. */
  status(): readonly ProfileStatus[] {
    return PROFILES.map((profile) => {
      const state = this.stateOf(profile)
      return {
        id: profile.id,
        name: profile.name,
        modelCount: state.models.length,
        ...(state.lastRefresh === undefined ? {} : { lastRefresh: state.lastRefresh }),
        ...(state.lastError === undefined ? {} : { lastError: state.lastError }),
      }
    })
  }

  /**
   * Refresh one route, or both when no id is given.
   * @param profileId - route to refresh.
   * @param signal - caller cancellation for the refresh requests.
   * @returns one outcome per attempted route.
   */
  async refresh(profileId?: string, signal?: AbortSignal): Promise<readonly RefreshOutcome[]> {
    const selected = profileId === undefined ? PROFILES : [this.profileOf(profileId)]
    const outcomes: RefreshOutcome[] = []
    for (const profile of selected) {
      const state = this.stateOf(profile)
      await this.refreshCatalogue(profile, state, true, signal)
      if (signal?.aborted === true) outcomes.push({ id: profile.id, error: 'cancelled' })
      else outcomes.push({ id: profile.id, ...(state.lastError === undefined ? {} : { error: state.lastError }) })
    }
    return outcomes
  }

  /**
   * A request-ready access token for one route (rotated when due).
   * @param profileId - route to authenticate.
   * @param signal - cancellation for a rotation.
   * @returns the bearer token.
   */
  async accessTokenFor(profileId: string, signal?: AbortSignal): Promise<string> {
    const profile = this.profileOf(profileId)
    return accessToken(requireStore(this.config.store()), profile, signal)
  }

  /**
   * Delete the stored grant for one route.
   * @param profileId - route to sign out of.
   */
  async logout(profileId: string): Promise<void> {
    await logout(requireStore(this.config.store()), this.profileOf(profileId))
  }

  /**
   * The credential-record key an authorization surface must begin a sign-in for.
   * @param profileId - route to authorize.
   * @returns the record key.
   */
  credentialKey(profileId: string): string {
    return 'codebuddy/' + this.profileOf(profileId).id
  }
}
