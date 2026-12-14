/**
 * What `paperlint artifact upload` does on top of a plain upload when the host serves a blind review
 * (`can.reviewLink`) or makes the container itself (`can.create`): the leak guard before any byte
 * leaves, the host file (`submission/artifact-host.json`), and a create that writes its intent first,
 * so one that timed out is never repeated blindly. The upload itself is `artifact.ts`'s.
 */
import { basename, resolve } from "node:path";
import type { ArtifactDeps } from "./artifact.ts";
import { callerPath } from "./caller-path.ts";
import {
  DEFAULT_HOST_FILE,
  guardArtifact,
  hostFileText,
  parseHostFile,
  type BlindMeta,
  type HostFile,
} from "./domain/blind-artifact.ts";
import { err, ok, type Result } from "./domain/result.ts";
import { readPaperSettings } from "./paper-settings.ts";
import type { ArtifactHost, HostFailure } from "./ports/artifact-host.ts";

/** Everything a blind container is told: fixed, so no text of the author's reaches the host. */
export const BLIND_META: BlindMeta = {
  title: "Reproduction artifact",
  description:
    "The reproduction artifact of a paper under double-blind review.",
};

/** The host file of the paper in `paperDir`. */
export const hostFilePath = (paperDir: string): string =>
  resolve(paperDir, DEFAULT_HOST_FILE);

/** The host file at `path`: null when there is none; why, when it cannot be read. */
export function readHostFile(
  path: string,
  d: Pick<ArtifactDeps, "files">,
): Result<HostFile | null, string> {
  const bytes = d.files.readBytes(callerPath(path));
  if (bytes === null) return ok(null);
  const f = parseHostFile(new TextDecoder().decode(bytes));
  return f.ok ? f : err(`${path} cannot be read: ${f.error}`);
}

export function writeHostFile(
  path: string,
  f: HostFile,
  d: Pick<ArtifactDeps, "files" | "log">,
): void {
  d.files.writeAtomic(
    callerPath(path),
    new TextEncoder().encode(hostFileText(f)),
  );
  d.log(`wrote ${path}`);
}

/** The paper's declared identity, as `anonymity/identity` reads it; null when none or unreadable. */
export const identityOf = (
  paperDir: string,
  d: Pick<ArtifactDeps, "files">,
): readonly string[] | null => {
  const s = readPaperSettings(d.files, paperDir);
  return s.ok ? (s.value?.identity ?? null) : null;
};

/** Why a create cannot start: the paper's container exists, or an earlier create may have made it. */
function createBlocked(hf: HostFile | null, path: string, h: ArtifactHost) {
  if (hf?.datasetId !== undefined)
    return `this paper's ${h.unit} is ${hf.datasetId} (${path}): run again with --node ${hf.datasetId}`;
  if (hf?.intent === undefined) return null;
  return [
    `an earlier create started ${hf.intent.startedAt} and never heard back (${path}): the draft may exist, so none is made again.`,
    `  look for it at ${h.drafts ?? "the host"}; if it is there, write its id into ${path} as "datasetId" and delete "intent";`,
    `  if it is not, delete ${path}. Then run again.`,
  ].join("\n");
}

/** What a blind upload is about to send: the host, the zip, the paper, and whether it makes the container. */
export interface BlindUpload {
  readonly host: ArtifactHost;
  readonly zip: string;
  readonly bytes: Uint8Array;
  readonly paperDir: string;
  readonly creates: boolean;
}

/**
 * Before a byte leaves: no create where the paper's container exists or may exist; then, on a host
 * that serves a blind review, the leak guard. The lines to print, or why it stops.
 */
export function blindChecks(
  u: BlindUpload,
  d: Pick<ArtifactDeps, "files" | "zip">,
): Result<readonly string[], string> {
  const hf = readHostFile(hostFilePath(u.paperDir), d);
  if (!hf.ok) return hf;
  const blocked = u.creates
    ? createBlocked(hf.value, hostFilePath(u.paperDir), u.host)
    : null;
  if (blocked !== null) return err(blocked);
  if (u.host.can.unpacks && u.bytes.length > d.zip.maxWrap)
    return err(
      `${basename(u.zip)} is ${String(u.bytes.length)} bytes, more than the ${String(d.zip.maxWrap)} paperlint wraps (no zip64): upload it by hand, then run \`paperlint artifact record\``,
    );
  return u.host.can.reviewLink ? guarded(u, d) : ok([]);
}

/** The leak guard over the zip and what the host is told: the lines to print, or the refusals. */
function guarded(
  u: BlindUpload,
  d: Pick<ArtifactDeps, "files" | "zip">,
): Result<readonly string[], string> {
  const entries = d.zip.entries(u.bytes);
  if (!entries.ok) return err(`${basename(u.zip)}: ${entries.error}`);
  const v = guardArtifact({
    identity: identityOf(u.paperDir, d),
    meta: u.creates ? BLIND_META : null,
    zipName: basename(u.zip),
    entries: entries.value,
  });
  if (v.refusals.length > 0)
    return err(
      [
        "the leak guard refuses this upload:",
        ...v.refusals.map((r) => `  ${r}`),
      ].join("\n"),
    );
  const meta = u.creates
    ? [`  title: ${BLIND_META.title}`, "  author and contact: Anonymous"]
    : [];
  const binary = v.unscanned.length === 0 ? "none" : v.unscanned.join(", ");
  return ok([...meta, `  not scanned (binary): ${binary}`]);
}

/** Why a create failed, and that the host file keeps its intent. */
const createFailed = (
  h: ArtifactHost,
  path: string,
  e: HostFailure | undefined,
): string =>
  [
    `making the ${h.unit} failed (${e?.kind ?? "refused"}): ${e?.detail ?? "this host makes none"}`,
    `  ${path} keeps the intent, so a rerun makes no second draft; it says what to check.`,
  ].join("\n");

/** A container about to be made: on which host (by its name), for the paper in `paperDir`. */
export interface Making {
  readonly host: ArtifactHost;
  readonly name: string;
  readonly paperDir: string;
}

/**
 * Make the container: the intent written first, the ids right after the host answers. The new
 * container's id, or the lines that say why there is none and what the host file now holds.
 */
export async function createContainer(
  m: Making,
  token: string,
  d: Pick<ArtifactDeps, "files" | "log" | "now" | "nonce">,
): Promise<Result<string, string>> {
  const path = hostFilePath(m.paperDir);
  const base = { version: 1, host: m.name } as const;
  writeHostFile(
    path,
    { ...base, intent: { nonce: d.nonce(), startedAt: d.now() } },
    d,
  );
  const made = await m.host.create?.(BLIND_META, token);
  if (made === undefined || !made.ok)
    return err(createFailed(m.host, path, made?.error));
  const c = made.value;
  writeHostFile(
    path,
    { ...base, datasetId: c.target, persistentId: c.persistentId },
    d,
  );
  d.log(
    `made ${m.host.unit} ${c.target} (${c.persistentId}); later uploads and the link name it: --node ${c.target}`,
  );
  return ok(c.target);
}
