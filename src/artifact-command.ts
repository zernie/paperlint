/**
 * `paperlint artifact <sub> …` — which subcommand runs: `record` and `upload` are `artifact.ts`'s,
 * `show` its own module's.
 */
import {
  fail,
  record,
  upload,
  type ArtifactDeps,
  type ArtifactInput,
} from "./artifact.ts";
import { show } from "./artifact-show.ts";

/** `paperlint artifact <sub> …`; the exit code. */
export async function runArtifact(
  i: ArtifactInput,
  d: ArtifactDeps,
): Promise<number> {
  if (i.sub === "record") return record(i, d);
  if (i.sub === "upload") return upload(i, d);
  if (i.sub === "show") return show(i, d);
  return fail(
    `${i.sub === undefined ? "no subcommand" : `unknown subcommand ${i.sub}`}: record | upload | show`,
    d,
  );
}
