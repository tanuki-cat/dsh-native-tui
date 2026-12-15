/**
 * Path-addressed Host settings writes shared by the command handlers and the
 * runtime helpers that persist provider routes.
 *
 * The revision conflict is the only failure this module retries: the edits are
 * path-addressed and already user-confirmed, so replaying them against a fresh
 * revision cannot touch anything else. Validation failures must surface at once.
 *
 * @module dsh-native-tui/runtime/settings-write
 */

import type { SettingsPathOp } from './settings.js'

/** One namespace descriptor, narrowed to the fields a path write needs. */
export interface SettingsNamespace {
  readonly ns: string
  readonly value: Record<string, unknown>
  readonly revision: number
}

/** The settings slice a path write needs; the Host service satisfies it. */
export interface SettingsAccess {
  describe(options?: { readonly redactSecrets?: boolean }): readonly SettingsNamespace[]
  mutate(ns: string, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void>
  /** Whether the Host accepts writes; absent on a Host that does not report it. */
  readonly writable?: boolean
}

/** Read one namespace descriptor, or undefined when it is not active. */
export function findSettingsNamespace(settings: SettingsAccess, ns: string): SettingsNamespace | undefined {
  return settings.describe({ redactSecrets: true }).find(row => row.ns === ns)
}

/** Whether a failed write is the Host's stale-revision refusal. */
export function isSettingsConflict(error: unknown): boolean {
  return error !== null && typeof error === 'object'
    && (error as { readonly code?: unknown }).code === 'SETTINGS_CONFLICT'
}

/**
 * A path segment that addresses an array element by position.
 *
 * Object keys may also be numeric strings, so this errs toward refusing the
 * retry: replaying a positional edit after another writer changed the array
 * would update a different element, which is worse than surfacing the conflict.
 */
const ARRAY_INDEX_SEGMENT = /^(?:0|[1-9][0-9]*)$/u

/** Whether an edit depends on the current position of array elements. */
function addressesArrayIndex(op: SettingsPathOp): boolean {
  return op.path.some(segment => ARRAY_INDEX_SEGMENT.test(segment))
}

/** Whether a path currently resolves to an object or array (a whole subtree). */
function resolvesToContainer(value: unknown, path: readonly string[]): boolean {
  let current = value
  for (const segment of path) {
    if (current === null || typeof current !== 'object') return false
    current = Array.isArray(current) ? current[Number(segment)] : (current as Record<string, unknown>)[segment]
  }
  return current !== null && typeof current === 'object'
}

/** Container-wide or index-addressed edits cannot be replayed from a stale snapshot. */
function touchesContainer(op: SettingsPathOp, value: Record<string, unknown>): boolean {
  if (addressesArrayIndex(op)) return true
  if (op.op === 'set' && op.value !== null && typeof op.value === 'object') return true
  return resolvesToContainer(value, op.path)
}

/**
 * Apply path edits and return the namespace's refreshed descriptor.
 *
 * A revision conflict means the profile moved while this editor was open. The
 * edits are path-addressed and already user-confirmed, so retrying once against
 * the fresh revision only touches those exact paths — unless an edit names an
 * array index, which another writer may already have shifted.
 * @param settings - Host settings service.
 * @param ns - namespace to write.
 * @param ops - path-addressed edits.
 * @param revision - revision the editor last read.
 * @returns the refreshed descriptor, or undefined when the namespace vanished.
 */
export async function writeSettingsOps(
  settings: SettingsAccess,
  ns: string,
  ops: readonly SettingsPathOp[],
  revision: number,
): Promise<SettingsNamespace | undefined> {
  try {
    await settings.mutate(ns, ops, revision)
  }
  catch (error) {
    if (!isSettingsConflict(error)) throw error
    if (ops.some(addressesArrayIndex)) throw error
    const fresh = findSettingsNamespace(settings, ns)
    if (fresh === undefined) return undefined
    if (ops.some(op => touchesContainer(op, fresh.value))) throw error
    await settings.mutate(ns, ops, fresh.revision)
  }
  return findSettingsNamespace(settings, ns)
}
