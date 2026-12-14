/**
 * Zip archives, as the `ZipCodec` port, through fflate (pure JavaScript, no dependencies). Pure: it
 * works on bytes in memory and touches no disk.
 */
import { unzipSync, zipSync } from "fflate";
import { messageOf } from "../../domain/text.ts";
import { err, ok } from "../../domain/result.ts";
import type { ZipCodec } from "../../ports/zip.ts";

/**
 * The date every wrapped entry carries, so the same bytes wrap to the same archive. Built from local
 * calendar fields: a zip header stores a local date and fflate reads it with local getters, so a UTC
 * instant would fall in 1979 west of UTC, where fflate refuses any year before 1980.
 */
const FIXED = new Date(1980, 0, 1, 0, 0, 0);

export const zipCodec: ZipCodec = {
  entries: (bytes) => {
    try {
      return ok(
        Object.entries(unzipSync(bytes)).map(([name, b]) => ({
          name,
          bytes: b,
        })),
      );
    } catch (e) {
      return err(`not a zip archive it can read (${messageOf(e)})`);
    }
  },
  wrap: (name, bytes) =>
    zipSync({ [name]: [bytes, { level: 0, mtime: FIXED }] }),
  maxWrap: 2 * 1024 ** 3,
};
