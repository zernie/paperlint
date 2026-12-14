/**
 * `paperlint artifact <sub> …` — which subcommand runs: `record` and `upload` are `artifact.ts`'s,
 * `link` and `show` their own modules'.
 */
import {
  fail,
  record,
  upload,
  type ArtifactDeps,
  type ArtifactInput,
} from "./artifact.ts";
import { link } from "./artifact-link.ts";
import { show } from "./artifact-show.ts";

/** `paperlint artifact <sub> …`; the exit code. */
export async function runArtifact(
  i: ArtifactInput,
  d: ArtifactDeps,
): Promise<number> {
  if (i.sub === "record") return record(i, d);
  if (i.sub === "upload") return upload(i, d);
  if (i.sub === "link") return link(i, d);
  if (i.sub === "show") return show(i, d);
  return fail(
    `${i.sub === undefined ? "no subcommand" : `unknown subcommand ${i.sub}`}: record | upload | link | show`,
    d,
  );
}
