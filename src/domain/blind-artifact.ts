/**
 * A BLIND ARTIFACT — what a host that serves a double-blind review is told about the container
 * paperlint makes there, and what an uploaded zip holds. Pure.
 *
 * - `BlindMeta` is everything a command may say about the container: a title and a description. The
 *   author and the contact are not parameters at all; the adapter writes `Anonymous` for both, so
 *   no name can reach a field a reviewer sees.
 */

/**
 * What a blind container is told: a title and a description, and nothing about who made it. The
 * adapter reads these two fields only, so nothing else a caller holds reaches the host.
 */
export interface BlindMeta {
  readonly title: string;
  readonly description: string;
}

/** One entry of the uploaded zip: its path inside, and its bytes. */
export interface ZipEntry {
  readonly name: string;
  readonly bytes: Uint8Array;
}
