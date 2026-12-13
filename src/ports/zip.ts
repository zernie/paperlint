/**
 * A zip archive, read and made — what `paperlint artifact upload` needs to guard an artifact's entries
 * and to wrap it for a host that would otherwise unpack it. Shaped by those two uses, not by a zip
 * library's API; the adapter is `src/adapters/zip/`.
 */
import type { ZipEntry } from "../domain/blind-artifact.ts";
import type { Result } from "../domain/result.ts";

export interface ZipCodec {
  /** Every entry of the archive, folders included, with its bytes; why not when it is no zip. */
  readonly entries: (bytes: Uint8Array) => Result<readonly ZipEntry[], string>;
  /** An archive holding `bytes` as its one entry `name`, stored (not compressed), with a fixed date. */
  readonly wrap: (name: string, bytes: Uint8Array) => Uint8Array;
  /** The most bytes `wrap` takes: its archive has no zip64 records. */
  readonly maxWrap: number;
}
