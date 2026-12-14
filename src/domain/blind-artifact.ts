/**
 * A BLIND ARTIFACT — what a host that serves a double-blind review is told, what paperlint keeps about
 * the container it made there, and the guard that runs before any byte leaves. Pure.
 *
 * - `BlindMeta` is everything a command may say about the container: a title and a description. The
 *   author and the contact are not parameters at all; the adapter writes `Anonymous` for both, so
 *   no name can reach a field a reviewer sees.
 * - The host file (default `submission/artifact-host.json`) holds the container's ids, the intent
 *   written before a create (so a create that timed out is never repeated blindly), and the reviewer
 *   link paperlint made, by its token: a link with another token was not made by paperlint.
 * - `guardArtifact` refuses an upload that names the authors, or holds what names them for sure.
 */
import { z } from "zod";
import { findLeaks } from "./anonymity.ts";
import { err, ok, type Result } from "./result.ts";

/**
 * What a blind container is told: a title and a description, and nothing about who made it. The
 * adapter reads these two fields only, so nothing else a caller holds reaches the host.
 */
export interface BlindMeta {
  readonly title: string;
  readonly description: string;
}

/** Where the host file is, relative to the paper. */
export const DEFAULT_HOST_FILE = "submission/artifact-host.json";

const HostFileSchema = z.strictObject({
  version: z.literal(1),
  host: z.string().min(1),
  /** Written before a create; dropped once the host answered with the container's ids. */
  intent: z
    .strictObject({ nonce: z.string().min(1), startedAt: z.iso.datetime() })
    .optional(),
  datasetId: z.string().regex(/^\d+$/u).optional(),
  persistentId: z.string().min(1).optional(),
  reviewLink: z
    .strictObject({ link: z.url(), token: z.string().min(1) })
    .optional(),
});
export type HostFile = Readonly<z.infer<typeof HostFileSchema>>;

/** The host file in `text`, or why it is not one. */
export function parseHostFile(text: string): Result<HostFile, string> {
  try {
    const r = HostFileSchema.safeParse(JSON.parse(text));
    return r.success
      ? ok(r.data)
      : err(
          r.error.issues
            .map((i) => `${i.path.join(".") || "the file"}: ${i.message}`)
            .join("; "),
        );
  } catch {
    return err("it is not JSON");
  }
}

/** The host file as its file holds it: two-space JSON, a final newline. */
export const hostFileText = (f: HostFile): string =>
  `${JSON.stringify(f, null, 2)}\n`;

/** One entry of the uploaded zip: its path inside, and its bytes. */
export interface ZipEntry {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** What the guard reads: the declared identity, what the host is told, the zip's name and entries. */
export interface GuardInput {
  readonly identity: readonly string[] | null;
  readonly meta: BlindMeta | null;
  readonly zipName: string;
  readonly entries: readonly ZipEntry[];
}

/** The guard's verdict: why it refuses (empty: it passes), and the entries it could not read as text. */
export interface GuardVerdict {
  readonly refusals: readonly string[];
  readonly unscanned: readonly string[];
}

/** Folders that carry who made a file (commit authors, Finder metadata, notebook state). */
const NAMING_FOLDERS: ReadonlySet<string> = new Set([
  ".git",
  "__MACOSX",
  ".ipynb_checkpoints",
]);

/** `bytes` as text when they are valid UTF-8; null when they are not (a binary entry). */
const textOf = (bytes: Uint8Array): string | null => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
};

/** Whether an entry is a folder: its name ends with a slash. */
const isFolder = (e: ZipEntry): boolean => e.name.endsWith("/");

/** The file entries that are not text, which no search can read: what the person is shown as not scanned. */
export const unscannedOf = (entries: readonly ZipEntry[]): readonly string[] =>
  entries
    .filter((e) => !isFolder(e) && textOf(e.bytes) === null)
    .map((e) => e.name);

/**
 * Whether the upload may go: no declared identity, a token in the title, description, the zip's own
 * name, an entry's name or the bytes of any entry that reads as text (whatever its size), or an
 * entry under a folder that records authors — each is a refusal. Binary entries cannot be searched;
 * they are listed, so the person sees what was not checked.
 */
export function guardArtifact(g: GuardInput): GuardVerdict {
  const unscanned = unscannedOf(g.entries);
  if (g.identity === null || g.identity.length === 0)
    return {
      refusals: [
        'the paper declares no "identity" (paperlint.json), so nothing can be checked for the authors\' names',
      ],
      unscanned,
    };
  const identity = g.identity;
  const at = (place: string, text: string): readonly string[] =>
    findLeaks(identity, [
      { place: { kind: "metadata", field: place }, text },
    ]).map((l) => `"${l.found}" (identity "${l.token}") in ${place}`);
  return {
    refusals: [...metaLeaks(g, at), ...entryLeaks(g.entries, at)],
    unscanned,
  };
}

/** Where a place's text names the authors, one line each. */
type Leaks = (place: string, text: string) => readonly string[];

/** The leaks in what the host is told: the title, the description, the zip's own name. */
const metaLeaks = (g: GuardInput, at: Leaks): readonly string[] => [
  ...(g.meta === null ? [] : at("the title", g.meta.title)),
  ...(g.meta === null ? [] : at("the description", g.meta.description)),
  ...at("the zip's name", g.zipName),
];

/** The leaks in the entries: their names, the text of each that reads as text, a folder that records authors. */
const entryLeaks = (
  entries: readonly ZipEntry[],
  at: Leaks,
): readonly string[] => [
  ...entries.flatMap((e) => at(`the entry name ${e.name}`, e.name)),
  ...entries.flatMap((e) => {
    const text = isFolder(e) ? null : textOf(e.bytes);
    return text === null ? [] : at(`the entry ${e.name}`, text);
  }),
  ...entries
    .filter((e) => e.name.split("/").some((x) => NAMING_FOLDERS.has(x)))
    .map((e) => `the entry ${e.name} is in a folder that records who made it`),
];
