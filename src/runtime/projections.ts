import type { Session } from '@deepseek-ai/dsh-session'
import type { SessionHeader } from '@deepseek-ai/dsh-session/types'
import { debug } from '../debug.js'

/** Status of one projection unit in a Session projection snapshot. */
export interface ProjectionStateMetaLike {
  readonly error?: boolean
}

/** One synchronous projection read as returned by the Host registry. */
export interface ProjectionSnapshot {
  readonly values: Readonly<Record<string, unknown>>
  readonly meta?: Readonly<Record<string, ProjectionStateMetaLike | undefined>>
  readonly error?: unknown
}

/** Projection registry surface narrowed to the synchronous read the terminal uses. */
export interface ProjectionReader {
  getProjections(session: Session, keys?: readonly string[]): ProjectionSnapshot
}

/** Projection registry surface with the zero-I/O cache read for stored Session headers. */
export interface CachedProjectionReader extends ProjectionReader {
  getProjectionsFromCache?(
    header: SessionHeader,
    keys?: readonly string[],
    options?: { readonly acceptLowerFormatVersion?: boolean },
  ): ProjectionSnapshot | undefined
}

function describeProjectionError(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return 'projection transition failed'
}

/**
 * Drop projection values whose unit stopped on an event. A stopped unit keeps
 * only the prefix it accepted, which must not be shown as current state.
 * @param snapshot - projection read returned by the Host registry.
 * @returns the healthy values, with any failed unit omitted.
 */
export function healthyProjectionValues(snapshot: ProjectionSnapshot): Readonly<Record<string, unknown>> {
  const meta = snapshot.meta
  if (meta === undefined) return snapshot.values
  const failed = Object.keys(meta).filter(key => meta[key]?.error === true)
  if (failed.length === 0) return snapshot.values
  debug('projection units stopped: ' + failed.join(', ') + ': ' + describeProjectionError(snapshot.error))
  const values: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(snapshot.values)) {
    if (meta[key]?.error !== true) values[key] = value
  }
  return values
}

/**
 * Read one healthy projection value. A missing registry, a stopped unit, or a
 * thrown read all report absence instead of stale state or a failed repaint.
 * @param reader - projection registry, or undefined when unmounted.
 * @param session - session whose projection is read.
 * @param key - projection key to read.
 * @returns the healthy value, or undefined when it cannot be read.
 */
export function readHealthyProjectionValue(
  reader: ProjectionReader | undefined,
  session: Session,
  key: string,
): unknown {
  if (reader === undefined) return undefined
  try {
    return healthyProjectionValues(reader.getProjections(session, [key]))[key]
  } catch (error) {
    debug('projection read failed for ' + key + ': ' + describeProjectionError(error))
    return undefined
  }
}

/**
 * Read one healthy projection value from the persisted projection cache for a
 * stored Session header. Missing or stale cache entries report absence rather
 * than opening the log.
 * @param reader - projection registry with a cache read face, or undefined.
 * @param header - stored Session header identifying the cached row.
 * @param key - projection key to read.
 * @returns the healthy value, or undefined when it cannot be read.
 */
export function readHealthyCachedProjectionValue(
  reader: CachedProjectionReader | undefined,
  header: SessionHeader,
  key: string,
): unknown {
  if (reader?.getProjectionsFromCache === undefined) return undefined
  try {
    const snapshot = reader.getProjectionsFromCache(header, [key], { acceptLowerFormatVersion: true })
    if (snapshot === undefined) return undefined
    return healthyProjectionValues(snapshot)[key]
  } catch (error) {
    debug('cached projection read failed for ' + key + ': ' + describeProjectionError(error))
    return undefined
  }
}

/** Normalize a title projection value to non-empty display text. */
function titleText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** Read the active Session title from its projection, or undefined before one exists. */
export function readSessionTitle(reader: ProjectionReader | undefined, session: Session): string | undefined {
  return titleText(readHealthyProjectionValue(reader, session, 'title'))
}

/** Read a stored Session title from the projection cache, or undefined when unavailable. */
export function readCachedSessionTitle(
  reader: CachedProjectionReader | undefined,
  header: SessionHeader,
): string | undefined {
  return titleText(readHealthyCachedProjectionValue(reader, header, 'title'))
}
