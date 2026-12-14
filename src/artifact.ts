/**
 * `paperlint artifact record|upload|show` — write and read the upload record of a paper's
 * reproduction artifact (`src/domain/artifact-upload.ts`, docs/artifact-upload.md). All optional:
 * `artifact/upload-current` reads the record whoever wrote it.
 *
 *   record   any host, no network: hash the zip, snapshot the paper's numbers, write the record
 *   upload   the optional wrapper over a host's adapter (`--to osf|dataverse`): a DRY RUN unless
 *            `--save`; with it, upload, read the host's hashes back, write the same record. With no
 *            `--node`, a host that makes containers makes one first (`artifact-blind.ts`, which also
 *            holds the leak guard every upload to a host serving a blind review passes)
 *   link     one anonymized reviewer link (`artifact-link.ts`)
 *   show     the record, and — where the host's adapter reads hashes — `match yes|no` against it
 *
 * The numbers file is `--numbers`, else the `numbers` option of `artifact/upload-current` in the
 * paper's own `paperlint.json`; the record's path is that rule's `record` option, else the default.
 *
 * 🔴 THE TOKEN IS AN INPUT, AND ONLY AN INPUT: read from the environment through `env`, handed to the
 * adapter, never printed. Its variable is named the way `submission` names a site's
 * (`src/domain/portal-token.ts`); the site-less one is refused by name.
 */
import { basename, resolve } from "node:path";
import { blindChecks, createContainer } from "./artifact-blind.ts";
import { tokenFor } from "./artifact-token.ts";
import { callerPath } from "./caller-path.ts";
import {
  hashMismatches,
  md5Hex,
  parseUploadRecord,
  recordOf,
  RECORD_VERSION,
  uploadRecordText,
  type UploadRecord,
} from "./domain/artifact-upload.ts";
import { err, ok, type Result } from "./domain/result.ts";
import { sha256Hex } from "./domain/sha256.ts";
import type { ArtifactHost, HostedFile } from "./ports/artifact-host.ts";
import type { ZipCodec } from "./ports/zip.ts";
import {
  printedNumbers,
  uploadOptions,
  type UploadOptions,
  type UploadRuleDeps,
} from "./artifact-upload-rule.ts";

export interface ArtifactInput {
  readonly sub: string | undefined;
  /** The operands after the subcommand: the zip (record, upload), then the paper folder. */
  readonly operands: readonly string[];
  readonly url: string | null;
  readonly host: string | null;
  readonly to: string | null;
  readonly node: string | null;
  readonly numbers: string | null;
  readonly save: boolean;
}

export interface ArtifactDeps extends UploadRuleDeps {
  /** Every host with an adapter, by the name a record and `--to` use. */
  readonly hosts: Readonly<Record<string, ArtifactHost>>;
  readonly env: (name: string) => string | undefined;
  readonly now: () => string;
  /** A fresh random string: the intent a create writes first. */
  readonly nonce: () => string;
  readonly zip: ZipCodec;
  readonly cwd: string;
  readonly log: (line: string) => void;
  readonly err: (line: string) => void;
  /** The rule's entry (`[severity, options]`) as lint's config gives it for the paper in `dir`, or undefined. */
  readonly ruleEntry: (dir: string) => Promise<unknown>;
}

const RULE = "artifact/upload-current";

/**
 * The rule's options where lint turns it on for the paper in `dir`, as ESLint computes them for the
 * file the rule runs on (`ruleEntry`), so the commands and lint read one answer whatever shape the settings
 * take; the defaults when the rule is not on there.
 */
export async function paperUploadOptions(
  dir: string,
  deps: Pick<ArtifactDeps, "ruleEntry">,
): Promise<UploadOptions> {
  const entry = await deps.ruleEntry(dir);
  return uploadOptions(Array.isArray(entry) ? entry[1] : undefined);
}

/** What a record is written from: the zip, the paper, the record's path, the numbers now. */
interface Prepared {
  readonly zip: string;
  readonly bytes: Uint8Array;
  readonly paperDir: string;
  readonly recordPath: string;
  readonly numbers: Readonly<Record<string, string>>;
}

/** The numbers file's values for the paper `paperDir`, or the line that says why there are none. */
function numbersOf(
  paperDir: string,
  file: string | null,
  d: ArtifactDeps,
): Result<Readonly<Record<string, string>>, string> {
  if (file === null)
    return err(
      `which file holds the paper's numbers? pass --numbers <file> (relative to the paper), or turn ${RULE} on with its "numbers" option`,
    );
  const p = printedNumbers(paperDir, file, d);
  if (p.ok) return ok(Object.fromEntries(p.value.values));
  return err(
    p.error === "noNumbersFile"
      ? `no numbers file ${file} in ${paperDir}`
      : `the numbers file ${file} defines no macro without arguments (\\newcommand{\\key}{value})`,
  );
}

/** The zip and the paper's numbers, or the line that says why there are none. */
async function prepare(
  i: ArtifactInput,
  d: ArtifactDeps,
): Promise<Result<Prepared, string>> {
  const [zipArg, dirArg] = i.operands;
  if (zipArg === undefined)
    return err(
      `name the uploaded file: paperlint artifact ${String(i.sub)} <zip> …`,
    );
  const zip = resolve(d.cwd, zipArg);
  const bytes = d.files.readBytes(callerPath(zip));
  if (bytes === null) return err(`no file ${zipArg}`);
  const paperDir = resolve(d.cwd, dirArg ?? ".");
  const o = await paperUploadOptions(paperDir, d);
  const numbers = numbersOf(paperDir, i.numbers ?? o.numbers, d);
  if (!numbers.ok) return numbers;
  const recordPath = resolve(paperDir, o.record);
  return ok({ zip, bytes, paperDir, recordPath, numbers: numbers.value });
}

/** A record paperlint writes: it always holds both hashes of the bytes it read here. */
type LocalRecord = UploadRecord & {
  readonly sha256: string;
  readonly md5: string;
};

/** Write the record, or say why it is not one (a bad `--url`), and what was written. */
function write(r: LocalRecord, p: Prepared, d: ArtifactDeps): number {
  const valid = recordOf(r);
  if (!valid.ok) {
    d.err(`paperlint artifact: not written — ${valid.error}`);
    return 2;
  }
  d.files.writeAtomic(
    callerPath(p.recordPath),
    new TextEncoder().encode(uploadRecordText(valid.value)),
  );
  d.log(`wrote ${p.recordPath}`);
  d.log(`  ${r.host} ${r.url}`);
  d.log(`  ${r.file} sha256 ${r.sha256} md5 ${r.md5}`);
  d.log(
    `  ${String(Object.keys(r.numbers).length)} numbers from the numbers file, as they are now`,
  );
  return 0;
}

/** The record of `p` uploaded to `url` on `host`, now. */
const recordFor = (
  p: Prepared,
  host: string,
  url: string,
  d: ArtifactDeps,
): LocalRecord => ({
  version: RECORD_VERSION,
  host,
  url,
  file: basename(p.zip),
  sha256: sha256Hex(p.bytes),
  md5: md5Hex(p.bytes),
  uploadedAt: d.now(),
  numbers: p.numbers,
});

/** The name of the host whose adapter recognises `url`, else `other`. */
const hostNamed = (url: string, d: ArtifactDeps): string =>
  Object.entries(d.hosts).find(([, h]) => h.targetOf(url) !== null)?.[0] ??
  "other";

async function record(i: ArtifactInput, d: ArtifactDeps): Promise<number> {
  const p = await prepare(i, d);
  if (!p.ok) return fail(p.error, d);
  if (i.url === null) return fail("where is it? pass --url <url>", d);
  return write(
    recordFor(p.value, i.host ?? hostNamed(i.url, d), i.url, d),
    p.value,
    d,
  );
}

/** Say why, and the exit code of a command that could not start. */
export const fail = (why: string, d: ArtifactDeps): number => {
  d.err(`paperlint artifact: ${why}`);
  return 2;
};

/** The host `--to` names, if paperlint has an adapter for it that uploads. */
function uploader(
  i: ArtifactInput,
  d: ArtifactDeps,
): Result<ArtifactHost, string> {
  const h = i.to === null ? undefined : d.hosts[i.to];
  return h?.can.upload === true
    ? ok(h)
    : err(
        `name a host paperlint uploads to: --to ${Object.keys(d.hosts).join(" | ")} (for any other host, upload it yourself and run \`paperlint artifact record <zip> --url <url>\`)`,
      );
}

/** An upload ready to go: the host, the zip and numbers, the project (null: made first), the zip's sha256. */
interface Plan {
  readonly name: string;
  readonly host: ArtifactHost;
  readonly p: Prepared;
  readonly target: string | null;
  readonly sha: string;
  /** The file id the record holds on this host: the adapter replaces it where the project still holds it. */
  readonly replaces: string | null;
}

/** The container an upload goes to: `--node`, else (on a host that makes none) the record's; null: made first. */
function targetOf(
  i: ArtifactInput,
  h: ArtifactHost,
  old: Result<UploadRecord, string>,
): Result<string | null, string> {
  if (i.node !== null)
    return h.validTarget(i.node)
      ? ok(i.node)
      : err(`--node ${i.node} is not a ${h.unit} id on ${String(i.to)}`);
  if (h.can.create) return ok(null);
  const fromRecord = old.ok ? h.targetOf(old.value.url) : null;
  return fromRecord === null
    ? err("which project? pass --node <id> (the project's id in its url)")
    : ok(fromRecord);
}

/** What the plan prints before anything is sent, or why it stops there (the blind checks). */
function planLines(
  x: Plan,
  d: ArtifactDeps,
): Result<readonly string[], string> {
  const creates = x.target === null;
  const to = creates
    ? `collection ${String(x.host.collection)}`
    : `${x.host.unit} ${x.target}`;
  const blind = blindChecks({ ...x.p, host: x.host, creates }, d);
  if (!blind.ok) return blind;
  return ok([
    `upload-${creates ? "create" : "replace"} ${basename(x.p.zip)} (${String(x.p.bytes.length)} bytes, sha256 ${x.sha}) to ${x.name} ${to}`,
    ...blind.value,
    `then write ${x.p.recordPath} with the host's hashes and ${String(Object.keys(x.p.numbers).length)} numbers`,
  ]);
}

/** The upload `i` asks for, printed, or why it cannot be made. */
async function plan(
  i: ArtifactInput,
  d: ArtifactDeps,
): Promise<Result<Plan, string>> {
  const h = uploader(i, d);
  if (!h.ok) return h;
  const p = await prepare(i, d);
  if (!p.ok) return p;
  const old = readRecord(p.value.recordPath, d);
  const target = targetOf(i, h.value, old);
  if (!target.ok) return target;
  const name = String(i.to);
  const x: Plan = {
    name,
    host: h.value,
    p: p.value,
    target: target.value,
    sha: sha256Hex(p.value.bytes),
    replaces: old.ok && old.value.host === name ? (old.value.id ?? null) : null,
  };
  const lines = planLines(x, d);
  if (!lines.ok) return lines;
  lines.value.forEach((l) => {
    d.log(l);
  });
  return ok(x);
}

/** Upload with `token` (to a project made first when none is named), check what the host holds, write the record. */
async function send(x: Plan, token: string, d: ArtifactDeps): Promise<number> {
  const { p } = x;
  const made =
    x.target === null
      ? await createContainer({ ...x, paperDir: p.paperDir }, token, d)
      : ok(x.target);
  if (!made.ok) return fail(made.error, d);
  const name = basename(p.zip);
  const bytes = x.host.can.unpacks ? d.zip.wrap(name, p.bytes) : p.bytes;
  const up = await x.host.upload(
    { target: made.value, name, bytes, replaces: x.replaces },
    token,
  );
  if (!up.ok)
    return fail(`upload failed (${up.error.kind}): ${up.error.detail}`, d);
  const local = { sha256: x.sha, md5: md5Hex(p.bytes) };
  const wrong = hashMismatches(local, up.value);
  const lines = (wrong ?? [null]).map((k) =>
    k === null
      ? `${x.name} gave back no hash paperlint can compare`
      : `${x.name} holds ${k} ${String(up.value[k])}, not the ${local[k]} sent`,
  );
  lines.forEach((l) => {
    d.err(`paperlint artifact: ${l}; no record written`);
  });
  if (lines.length > 0) return 1;
  const r = recordFor(p, x.name, up.value.url, d);
  return write(hostedRecord(r, up.value), p, d);
}

async function upload(i: ArtifactInput, d: ArtifactDeps): Promise<number> {
  const x = await plan(i, d);
  if (!x.ok) return fail(x.error, d);
  const token = tokenFor(x.value.host, d);
  // The person's yes names the project (`submission-confirm`), so `--save` takes it from the command
  // line only, never from the record: the project the yes was given for is the one uploaded to.
  if (i.save && i.node === null && x.value.target !== null)
    return fail(
      `--save uploads only to a project named with --node: run again with --save --node ${x.value.target}`,
      d,
    );
  if (i.save)
    return token.ok
      ? send(x.value, token.value, d)
      : fail(token.error.join("\n"), d);
  d.log(
    token.ok
      ? `token: ${x.value.host.token.variable} is set`
      : token.error.join("\n"),
  );
  const node = x.value.target === null ? "" : ` --node ${x.value.target}`;
  d.log(
    `DRY RUN: nothing uploaded, nothing written. Run again with --save${node} to upload.`,
  );
  return 0;
}

/** The record with the host's own id; its hashes equal the local ones (checked), which stand for any it lacks. */
const hostedRecord = (r: LocalRecord, f: HostedFile): LocalRecord => ({
  ...r,
  id: f.id,
});

/** The record at `path`, or why there is none to read. */
export function readRecord(
  path: string,
  d: ArtifactDeps,
): Result<UploadRecord, string> {
  const bytes = d.files.readBytes(callerPath(path));
  if (bytes === null)
    return err(
      `no upload record ${path}: write one with \`paperlint artifact record <zip> --url <url>\``,
    );
  const r = parseUploadRecord(new TextDecoder().decode(bytes));
  return r.ok ? r : err(`the upload record ${path} cannot be read: ${r.error}`);
}

export { record, upload };
