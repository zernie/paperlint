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
import { findLeaks } from "./anonymity.ts";
import { isRecord } from "./record.ts";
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

/** What paperlint keeps about the container it made on a host. */
export interface HostFile {
  readonly version: 1;
  readonly host: string;
  /** Written before a create; dropped once the host answered with the container's ids. */
  readonly intent?: { readonly nonce: string; readonly startedAt: string };
  readonly datasetId?: string;
  readonly persistentId?: string;
  readonly reviewLink?: { readonly link: string; readonly token: string };
}

type Fields = Readonly<Record<string, unknown>>;
/** One rule over the parsed file: null when it holds, else the refusal, naming the field. */
type Check = (o: Fields) => string | null;

const nonEmpty = (v: unknown): boolean => typeof v === "string" && v.length > 0;

/** `o` has no key outside `keys`. */
const onlyKeys =
  (keys: readonly string[], where: string): Check =>
  (o) => {
    const stray = Object.keys(o).find((k) => !keys.includes(k));
    return stray === undefined ? null : `${where}Unrecognized key: "${stray}"`;
  };

/** `o[key]`, when present, passes `valid`. */
const optional =
  (key: string, valid: (v: unknown) => boolean, expected: string): Check =>
  (o) =>
    o[key] === undefined || valid(o[key])
      ? null
      : `${key}: expected ${expected}`;

/** The first refusal among `checks`, or null. */
const firstProblem = (o: Fields, checks: readonly Check[]): string | null =>
  checks.map((c) => c(o)).find((p) => p !== null) ?? null;

/** An object of exactly `fields`, each a non-empty string passing its own test. */
const objectOf =
  (fields: Readonly<Record<string, (v: string) => boolean>>) =>
  (v: unknown): boolean =>
    isRecord(v) &&
    firstProblem(v, [onlyKeys(Object.keys(fields), "")]) === null &&
    Object.entries(fields).every(
      ([k, valid]) => nonEmpty(v[k]) && valid(String(v[k])),
    );

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/u;
const DIGITS = /^\d+$/u;
const any = (): boolean => true;

const HOST_FILE_CHECKS: readonly Check[] = [
  onlyKeys(
    ["version", "host", "intent", "datasetId", "persistentId", "reviewLink"],
    "the file: ",
  ),
  (o) => (o["version"] === 1 ? null : "version: expected 1"),
  (o) => (nonEmpty(o["host"]) ? null : "host: expected a non-empty string"),
  optional(
    "intent",
    objectOf({ nonce: any, startedAt: (t) => ISO_INSTANT.test(t) }),
    "{ nonce, startedAt } with startedAt an ISO instant in UTC",
  ),
  optional(
    "datasetId",
    (v) => typeof v === "string" && DIGITS.test(v),
    "digits",
  ),
  optional("persistentId", nonEmpty, "a non-empty string"),
  optional(
    "reviewLink",
    objectOf({ link: (t) => URL.canParse(t), token: any }),
    "{ link, token } with link a URL",
  ),
];

/** Why `v` is not a host file, or null when it is one. */
const hostFileProblem = (v: unknown): string | null =>
  isRecord(v)
    ? firstProblem(v, HOST_FILE_CHECKS)
    : "the file: expected an object";

const isHostFile = (v: unknown): v is HostFile => hostFileProblem(v) === null;

/** `source` as JSON, or the refusal. */
function jsonOf(source: string): Result<unknown, string> {
  try {
    return ok(JSON.parse(source));
  } catch {
    return err("it is not JSON");
  }
}

/** The host file in `source`, or why it is not one. */
export function parseHostFile(source: string): Result<HostFile, string> {
  const json = jsonOf(source);
  if (!json.ok) return json;
  // Not a host file: `hostFileProblem` names the first refusal.
  return isHostFile(json.value)
    ? ok(json.value)
    : err(String(hostFileProblem(json.value)));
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
