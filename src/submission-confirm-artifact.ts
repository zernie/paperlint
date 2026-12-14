/**
 * The artifact sends `submission-confirm` asks about: `paperlint artifact upload|link … --save`, read
 * by the CLI's own parser into what it writes, where, and how — `upload-create` (a container made in
 * a host's collection, then the upload), `upload-replace` (into a named container) or `link` (the
 * container's reviewer link, no file) — and the lines the person is asked about. The host's facts are
 * static: no request is made to read them.
 */
import { resolve } from "node:path";
import { callerPath } from "./caller-path.ts";
import { unscannedOf } from "./domain/blind-artifact.ts";
import { sha256Hex } from "./domain/sha256.ts";
import type { HostFacts } from "./ports/artifact-host.ts";
import type { Files } from "./ports/files.ts";
import type { ZipCodec } from "./ports/zip.ts";

/** What an artifact send does: make a container and upload, upload into a named one, or make its link. */
export type ArtifactAction = "upload-create" | "upload-replace" | "link";
export const ARTIFACT_ACTIONS: readonly ArtifactAction[] = [
  "upload-create",
  "upload-replace",
  "link",
];

/** One `artifact upload|link --save`: the paper (null for the current folder), the file, where it goes. */
export interface Upload {
  readonly paper: string | null;
  /** The file it uploads; null for a link, which uploads none. */
  readonly artifact: string | null;
  /** The host's name (`--to`), and what one container is called there. */
  readonly host: string;
  readonly unit: string;
  readonly action: ArtifactAction;
  /** The container (`--node`), or, for `upload-create`, the collection it is made in. */
  readonly target: string;
  /** The host serves a blind review: the question lists the entries the leak guard could not read. */
  readonly guarded: boolean;
}

/** The artifact commands that write to a host when they carry `--save`. */
const ARTIFACT_WRITES: ReadonlySet<string> = new Set(["upload", "link"]);

/**
 * Where a `paperlint artifact … upload|link … --save` stands in one command's words; -1 for none. The
 * CLI reads the subcommand wherever the flags leave it (`artifact --to osf upload …`), so any of them
 * after `artifact` counts here; `readUpload`, the CLI's own parser, then reads the words, and words
 * it cannot read cleanly are refused rather than let through.
 */
export const uploadAt = (l: {
  readonly args: readonly string[];
  hasFlag: (...names: readonly string[]) => boolean;
}): number =>
  l.hasFlag("save")
    ? l.args.findIndex(
        (x, i) =>
          x === "artifact" &&
          l.args.slice(i + 1).some((w) => ARTIFACT_WRITES.has(w)),
      )
    : -1;

export const NOT_UPLOADED =
  "Not run: this uploads the paper's artifact, or makes its link, on its host";
export const MIXED_LINE =
  "One command holds both an artifact send and a submission send: run them as two commands, each after its own yes.";

/** What to ask before an artifact send. */
export const HOW_TO_ASK_UPLOAD = [
  "Ask the person with AskUserQuestion first, then run this command again. In the question, give the paper folder (the full path), the artifact's file and sha256 (a link has none), and the to: and action: lines, as written above; name no other action.",
  'Options: "Yes, go ahead" and "No". One yes lets one send through.',
].join("\n");

/** What a yes to an artifact send names: the folder, the container, the host, the action, the sha256 (none for a link). */
export interface UploadNamed {
  readonly folder: string;
  readonly project: string;
  readonly host: string;
  readonly action: ArtifactAction;
  readonly sha?: string;
  /** The artifact's file as the command names it: an operand, never the action. */
  readonly file?: string;
}

/** `text` as a literal inside a regular expression. */
const literal = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** The pattern of `word` standing whole: no word character, dot or hyphen on either side. */
const wholeWord = (word: string): string =>
  `(?<![\\w.-])${literal(word)}(?![\\w.-])`;

/**
 * Whether a question names `word` (a folder, a project id) and not a longer one that starts with it
 * (`/w/paper` is not `/w/paper2` or `/w/paper.old`), nor one it ends: the whole word, case-sensitive.
 */
export const namesWhole = (question: string, word: string): boolean =>
  new RegExp(wholeWord(word), "u").test(question);

/** What a question about an artifact send carries besides its action: the folder, the container, the file. */
export interface Operands {
  readonly folder: string;
  readonly project?: string;
  readonly file?: string;
}

/**
 * The question without the operands it must carry, so an action word inside a path (`/w/link/p`) is
 * not read as an action. An operand that is itself an action word stays: removing it would remove
 * the action too, so such a question fails closed.
 */
const withoutOperands = (question: string, o: Operands): string =>
  [o.folder, o.project, o.file].reduce<string>(
    (q, w) =>
      w === undefined || ARTIFACT_ACTIONS.some((a) => a === w)
        ? q
        : q.replace(new RegExp(wholeWord(w), "gu"), " "),
    question,
  );

/** Whether a question names `action` and none of the other artifact actions, outside its operands. */
export const namesOnlyAction = (
  question: string,
  o: Operands,
  action: ArtifactAction,
): boolean => {
  const asked = withoutOperands(question, o);
  return ARTIFACT_ACTIONS.every((a) => namesWhole(asked, a) === (a === action));
};

/** The entries the leak guard does not read, as one line for the person. */
function unscannedLine(
  zip: Pick<ZipCodec, "entries">,
  bytes: Uint8Array,
): string {
  const e = zip.entries(bytes);
  const names = e.ok
    ? unscannedOf(e.value).join(", ") || "none"
    : "the zip cannot be read";
  return `not scanned by the leak guard (binary): ${names}`;
}

/** One artifact send, described: the paper, the file and its sha256 (none for a link), where, and what. */
export function describeUpload(
  u: Upload,
  cwd: string,
  deps: { readonly files: Files; readonly zip: Pick<ZipCodec, "entries"> },
  shaShown: number,
): { readonly named: UploadNamed | null; readonly lines: readonly string[] } {
  const folder = resolve(cwd, u.paper ?? ".");
  const key = { folder, project: u.target, host: u.host, action: u.action };
  const where = u.action === "upload-create" ? "collection" : u.unit;
  const tail = [`to: ${u.host} ${where} ${u.target}`, `action: ${u.action}`];
  if (u.artifact === null)
    return { named: key, lines: [`paper folder: ${folder}`, ...tail] };
  const bytes = deps.files.readBytes(callerPath(resolve(cwd, u.artifact)));
  const sha = bytes === null ? null : sha256Hex(bytes).slice(0, shaShown);
  const guard =
    u.guarded && bytes !== null ? [unscannedLine(deps.zip, bytes)] : [];
  return {
    named: sha === null ? null : { ...key, sha, file: u.artifact },
    lines: [
      `paper folder: ${folder}`,
      `artifact: ${u.artifact}${sha === null ? " — NOT FOUND" : `, sha256 ${sha}`}`,
      ...tail,
      ...guard,
    ],
  };
}

/** The words after `artifact` as the CLI's parser read them: clean (no unknown flag, no missing value), the operands, `--to`, `--node`. */
export interface ArtifactWords {
  readonly clean: boolean;
  readonly paths: readonly string[];
  readonly to: string | null;
  readonly node: string | null;
}

/** Where an upload goes: into `--node`, or — with none, on a host that makes containers — a new one in its collection. */
function uploadInto(a: ArtifactWords, h: HostFacts) {
  if (a.node !== null)
    return { action: "upload-replace", target: a.node } as const;
  return h.collection !== null && h.can.create
    ? ({ action: "upload-create", target: h.collection } as const)
    : null;
}

/**
 * The send the parsed words make: an upload (the file, the paper, the host, and the container) or a
 * link (no file) — or null when they would not run cleanly. `--save` writes only to a container named
 * on the command line, or makes one (`artifact.ts`).
 */
export function artifactSendOf(
  a: ArtifactWords,
  hosts: Readonly<Record<string, HostFacts>>,
): Upload | null {
  const h = a.to === null ? undefined : hosts[a.to];
  if (!a.clean || h === undefined || a.to === null) return null;
  const [sub, ...ops] = a.paths;
  const base = { host: a.to, unit: h.unit, guarded: h.can.reviewLink };
  if (sub === "link") return linkOf(ops, a.node, h, base);
  return sub === "upload" ? uploadOf(ops, a, h, base) : null;
}

/** An upload's send: the file and the paper (the operands), where it goes; null when it cannot run. */
function uploadOf(
  ops: readonly string[],
  a: ArtifactWords,
  h: HostFacts,
  base: Pick<Upload, "host" | "unit" | "guarded">,
): Upload | null {
  const [file, paper, ...rest] = ops;
  const into = uploadInto(a, h);
  if (file === undefined || rest.length > 0 || into === null) return null;
  return { ...base, ...into, paper: paper ?? null, artifact: file };
}

/** A link's send: the paper (the one operand), the container (`--node`); null on a host that makes none. */
function linkOf(
  ops: readonly string[],
  node: string | null,
  h: HostFacts,
  base: Pick<Upload, "host" | "unit" | "guarded">,
): Upload | null {
  const [paper, ...rest] = ops;
  if (rest.length > 0 || node === null || !h.can.reviewLink) return null;
  return {
    ...base,
    paper: paper ?? null,
    artifact: null,
    action: "link",
    target: node,
  };
}
