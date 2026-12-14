/**
 * What `paperlint artifact upload` does on a host that serves a blind review (`src/artifact-blind.ts`):
 * the dataset made first with its intent written, the zip wrapped, and the leak guard before any
 * request — against a fake host like Dataverse (`test/artifact-fixtures.ts`).
 */
import { omit } from "remeda";
import { expect, test } from "vitest";
import { memoryFiles } from "./adapters/memory/index.ts";
import { zipCodec } from "./adapters/zip/index.ts";
import { blindChecks, createContainer } from "./artifact-blind.ts";
import { callerPath } from "./caller-path.ts";
import { md5Hex } from "./domain/artifact-upload.ts";
import { err } from "./domain/result.ts";
import { sha256Hex } from "./domain/sha256.ts";
import {
  BLIND_PAPER,
  blindHost,
  CLEAN,
  CWD,
  HOST_AT,
  NOW,
  ON,
  runBlind,
  zipOf,
} from "../test/artifact-fixtures.ts";

const CREATE = { sub: "upload", operands: ["artifact.zip"] } as const;

test("upload to a host that makes datasets, no --node: the dry run names the collection, the blind metadata and the unscanned entries", async () => {
  const r = await runBlind(CREATE);
  // Guards: nothing asked of the host; the plan the person's yes will name.
  expect([r.code, r.asked, r.hostFile]).toEqual([0, [], null]);
  expect(r.out.slice(0, 4)).toEqual([
    `upload-create artifact.zip (${String(CLEAN.length)} bytes, sha256 ${sha256Hex(CLEAN)}) to dv collection root`,
    "  title: Reproduction artifact",
    "  author and contact: Anonymous",
    "  not scanned (binary): data.bin",
  ]);
  expect(r.out.at(-1)).toBe(
    "DRY RUN: nothing uploaded, nothing written. Run again with --save to upload.",
  );
});

test("upload-create --save: the intent, then the dataset, then the wrapped zip; the record and the host file", async () => {
  const r = await runBlind({ ...CREATE, save: true });
  // Guards: create before upload, the zip wrapped, the token printed nowhere.
  expect(r.asked).toEqual([
    "create Reproduction artifact | The reproduction artifact of a paper under double-blind review. secret-token",
    "upload 42 artifact.zip wrapped:true null secret-token",
  ]);
  expect(r.hostFile).toEqual({
    version: 1,
    host: "dv",
    datasetId: "42",
    persistentId: "doi:10.1/X",
  });
  expect(r.record).toEqual(
    expect.objectContaining({
      host: "dv",
      id: "77",
      sha256: sha256Hex(CLEAN),
      md5: md5Hex(CLEAN),
    }),
  );
  expect(r.out.join("\n")).not.toContain("secret-token");
  const failed = await runBlind({ ...CREATE, save: true }, BLIND_PAPER, {
    created: err({ kind: "unreachable", detail: "no answer in 600 s" }),
  });
  // Guards: a create that did not answer leaves the intent, and no upload is tried.
  expect([failed.code, failed.asked.length, failed.hostFile]).toEqual([
    2,
    1,
    { version: 1, host: "dv", intent: { nonce: "n1", startedAt: NOW } },
  ]);
  const again = await runBlind(
    { ...CREATE, save: true },
    { ...BLIND_PAPER, [HOST_AT]: JSON.stringify(failed.hostFile) },
  );
  // Guards: a rerun with an unresolved intent makes nothing, and says where to look.
  expect([again.code, again.asked]).toEqual([2, []]);
  expect(again.out.join("\n")).toContain(
    "look for it at https://dv.example/mydata",
  );
  const made = await runBlind(
    { ...CREATE, save: true },
    { ...BLIND_PAPER, [HOST_AT]: JSON.stringify(r.hostFile) },
  );
  // Guards: once the dataset exists, a create is refused and the --node to use is printed (never taken from the file).
  expect([made.code, made.asked, made.out.at(-1)]).toEqual([
    2,
    [],
    `ERR paperlint artifact: this paper's dataset is 42 (${HOST_AT}): run again with --node 42`,
  ]);
});

test("upload --save: a hash the host holds that differs from the inner zip's refuses the record", async () => {
  const r = await runBlind({ ...CREATE, save: true }, BLIND_PAPER, {
    md5: "0".repeat(32),
  });
  // Guards: md5 compared against the local md5 of the zip itself, not of the wrapper.
  expect([r.code, r.record, r.out.at(-1)]).toEqual([
    1,
    null,
    `ERR paperlint artifact: dv holds md5 ${"0".repeat(32)}, not the ${md5Hex(CLEAN)} sent; no record written`,
  ]);
});

test.each([
  [
    "a name in an entry's name",
    { "ada-example/run.sh": "x" },
    "in the entry name ada-example/run.sh",
  ],
  [
    "a name inside a text entry",
    { "LOG.txt": "home /u/Ada Example\n" },
    "in the entry LOG.txt",
  ],
  [
    "a .git folder",
    { ".git/config": "[core]" },
    "the entry .git/config is in a folder that records who made it",
  ],
])(
  "🔴 the leak guard refuses before any request: %s",
  async (_, extra, says) => {
    const tree = {
      ...BLIND_PAPER,
      [`${CWD}/artifact.zip`]: zipOf({ "README.md": "ok", ...extra }),
    };
    const r = await runBlind({ ...CREATE, save: true }, tree);
    // Guards: exit 2, the host never asked, nothing written, the place named.
    expect([r.code, r.asked, r.hostFile, r.record]).toEqual([
      2,
      [],
      null,
      null,
    ]);
    expect(r.out.join("\n")).toContain(says);
  },
);

test("🔴 the leak guard refuses a paper that declares no identity, and upload-replace is guarded too", async () => {
  const tree = { ...BLIND_PAPER, [`${CWD}/paperlint.json`]: ON };
  const r = await runBlind({ ...CREATE, node: "42", save: true }, tree);
  // Guards: an empty identity is a refusal, not a pass from an empty filter.
  expect([r.code, r.asked]).toEqual([2, []]);
  expect(r.out.join("\n")).toContain('declares no "identity"');
});

test("a zip too large to wrap is refused before any request, on a host that unpacks", () => {
  const host = blindHost({}, []);
  const u = {
    host,
    zip: `${CWD}/artifact.zip`,
    bytes: CLEAN,
    paperDir: CWD,
    creates: false,
  };
  const files = memoryFiles(BLIND_PAPER);
  const small = { ...zipCodec, maxWrap: CLEAN.length - 1 };
  // Guards: one byte over the codec's limit refuses, and names the way around.
  expect(blindChecks(u, { files, zip: small })).toEqual(
    err(
      expect.stringContaining(
        "upload it by hand, then run `paperlint artifact record`",
      ),
    ),
  );
  // Guards: at the limit it passes on to the leak guard.
  expect(
    blindChecks(u, { files, zip: { ...small, maxWrap: CLEAN.length } }).ok,
  ).toBe(true);
});

/** What `blindChecks` reads for a blind upload of `bytes` from the paper in `tree`. */
const check = (
  tree: Readonly<Record<string, string | Uint8Array>>,
  o: {
    readonly bytes?: Uint8Array;
    readonly creates?: boolean;
    readonly drafts?: string | null;
  } = {},
) =>
  blindChecks(
    {
      host: {
        ...blindHost({}, []),
        drafts: o.drafts === undefined ? "https://dv.example/mydata" : o.drafts,
      },
      zip: `${CWD}/artifact.zip`,
      bytes: o.bytes ?? CLEAN,
      paperDir: CWD,
      creates: o.creates ?? false,
    },
    { files: memoryFiles(tree), zip: zipCodec },
  );

test("a host file that does not parse stops the upload, naming the file", () => {
  const r = check(
    { ...BLIND_PAPER, [HOST_AT]: "{ not json" },
    { creates: true },
  );
  // Guards: no guess at what the broken file meant; the person is pointed at it.
  expect(r).toEqual(err(expect.stringContaining(HOST_AT)));
});

test("an earlier create that never heard back, on a host with no drafts page: refused all the same", () => {
  const intent = JSON.stringify({
    version: 1,
    host: "dv",
    intent: { nonce: "n0", startedAt: NOW },
  });
  const r = check(
    { ...BLIND_PAPER, [HOST_AT]: intent },
    { creates: true, drafts: null },
  );
  // Guards: the missing drafts page does not let a second create through, and prints no "null".
  expect(r.ok).toBe(false);
  expect(r.ok ? "" : r.error).not.toContain("null");
  // Guards: an upload into a named dataset is not blocked by the intent.
  expect(check({ ...BLIND_PAPER, [HOST_AT]: intent }).ok).toBe(true);
});

const NO_SETTINGS = Object.fromEntries(
  Object.entries(BLIND_PAPER).filter(([k]) => k !== `${CWD}/paperlint.json`),
);

test.each([
  ["broken", { ...BLIND_PAPER, [`${CWD}/paperlint.json`]: "{ not json" }],
  ["missing", NO_SETTINGS],
])(
  "🔴 a paperlint.json that is %s declares no identity: the leak guard refuses",
  (_, tree) => {
    // Guards: an unreadable identity is a refusal, never a pass from an empty filter.
    expect(check(tree)).toEqual(
      err(expect.stringContaining('declares no "identity"')),
    );
  },
);

test("bytes that are no zip are refused on a host that serves a blind review: nothing to scan", () => {
  const r = check(BLIND_PAPER, {
    bytes: new TextEncoder().encode("not a zip"),
  });
  // Guards: an archive the guard cannot open is refused, not waved through, and names the zip.
  expect(r).toEqual(err(expect.stringContaining("artifact.zip")));
});

test("a zip of text entries only: every entry scanned, none listed as unscanned", () => {
  const r = check(BLIND_PAPER, { bytes: zipOf({ "README.md": "run make\n" }) });
  // Guards: it passes, and the unscanned list names no entry.
  expect(r.ok).toBe(true);
  expect(r.ok ? r.value.at(-1) : "").not.toContain("README.md");
});

test("a host that declares create but has no create call: the intent stays, no dataset is recorded", async () => {
  const files = memoryFiles(BLIND_PAPER);
  const noCreate = omit(blindHost({}, []), ["create"]);
  const out: string[] = [];
  const r = await createContainer(
    { host: noCreate, name: "dv", paperDir: CWD },
    "t",
    { files, log: (l) => out.push(l), now: () => NOW, nonce: () => "n1" },
  );
  const held = files.readBytes(callerPath(HOST_AT));
  // Guards: an error, and the host file holds only the intent, so a rerun makes no second draft.
  expect(r.ok).toBe(false);
  expect(
    JSON.parse(new TextDecoder().decode(held ?? new Uint8Array())),
  ).toEqual({
    version: 1,
    host: "dv",
    intent: { nonce: "n1", startedAt: NOW },
  });
});
