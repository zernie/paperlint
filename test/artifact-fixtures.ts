/**
 * What the `paperlint artifact` tests share: a made-up paper over in-memory files, a recording fake
 * host (`fakeHost`, like OSF) and one like Dataverse (`blindHost`: it makes datasets and links and
 * unpacks zips), and the command run with its output, the requests and the files it wrote captured.
 */
import { zipSync } from "fflate";
import { latexReader } from "../src/adapters/latex/index.ts";
import { memoryFiles } from "../src/adapters/memory/index.ts";
import { sourcesCodec } from "../src/adapters/sources-record/index.ts";
import { zipCodec } from "../src/adapters/zip/index.ts";
import type { ArtifactInput } from "../src/artifact.ts";
import { runArtifact } from "../src/artifact-command.ts";
import { callerPath } from "../src/caller-path.ts";
import { md5Hex, type UploadRecord } from "../src/domain/artifact-upload.ts";
import { isRecord } from "../src/domain/record.ts";
import { err, ok } from "../src/domain/result.ts";
import { sha256Hex } from "../src/domain/sha256.ts";
import type {
  ArtifactHost,
  HostedFile,
  ReviewLink,
} from "../src/ports/artifact-host.ts";

export const CWD = "/work/papers/p";
export const ZIP = new TextEncoder().encode("artifact bytes\n");
export const SHA = sha256Hex(ZIP);
export const MD5 = md5Hex(ZIP);
export const NOW = "2026-11-21T10:00:00.000Z";
export const ON = JSON.stringify({
  rules: { "artifact/upload-current": ["warn", { numbers: "numbersdef.tex" }] },
});
export type Tree = Readonly<Record<string, string | Uint8Array>>;
export const PAPER: Tree = {
  [`${CWD}/artifact.zip`]: ZIP,
  [`${CWD}/numbersdef.tex`]: "\\newcommand{\\nRepos}{64}\n",
  [`${CWD}/paperlint.json`]: ON,
};
export const RECORD_AT = `${CWD}/submission/artifact-upload.json`;
export const HOST_AT = `${CWD}/submission/artifact-host.json`;
export const HOSTED: HostedFile = {
  id: "f1",
  url: "https://h.example/f1",
  sha256: SHA,
  md5: MD5,
};
export const RECORD: UploadRecord = {
  version: 1,
  host: "other",
  url: "https://example.org/a.zip",
  file: "artifact.zip",
  sha256: SHA,
  md5: MD5,
  uploadedAt: NOW,
  numbers: { nRepos: "64" },
};

/** What the fake host can do, unless a test says otherwise: upload, like OSF. */
export const CAN: ArtifactHost["can"] = {
  upload: true,
  create: false,
  reviewLink: false,
  unpacks: false,
  hashes: ["sha256", "md5"],
};
export type Held = Awaited<ReturnType<ArtifactHost["read"]>>;

/** A host that holds `held`, recording what it was asked. */
export function fakeHost(
  held: Held,
  asked: string[],
  can: ArtifactHost["can"] = CAN,
): ArtifactHost {
  return {
    can,
    drafts: null,
    collection: null,
    unit: "project",
    validTarget: (n) => n !== "bad id",
    token: {
      variable: "H_TOKEN_H",
      siteLess: "H_TOKEN",
      help: "h.example/tokens",
    },
    targetOf: (url) => (url.startsWith("https://h.example/") ? "proj" : null),
    read: (where, token) => {
      asked.push(`read ${where.file} ${String(where.id)} ${String(token)}`);
      return Promise.resolve(held);
    },
    upload: (u, token) => {
      asked.push(
        `upload ${u.target} ${u.name} ${String(u.bytes.length)} ${String(u.replaces)} ${token}`,
      );
      return Promise.resolve(held);
    },
  };
}

export const input = (i: Partial<ArtifactInput>): ArtifactInput => ({
  sub: undefined,
  operands: [],
  url: null,
  host: null,
  to: null,
  node: null,
  numbers: null,
  save: false,
  ...i,
});

/** The file as JSON, or its text when it is not JSON (a broken one planted by a test). */
export const jsonOrText = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

/** `artifact/upload-current` in a paperlint.json's `rules` object; undefined for anything else. */
const entryIn = (text: string | Uint8Array | undefined): unknown => {
  const json = typeof text === "string" ? jsonOrText(text) : undefined;
  const rules = isRecord(json) ? json["rules"] : undefined;
  return isRecord(rules) ? rules["artifact/upload-current"] : undefined;
};

/** `paperlint artifact` over `tree` with `hosts` (built with the list requests go to): code, output, requests, files written. */
export async function runOver(
  i: Partial<ArtifactInput>,
  tree: Tree,
  hosts: (asked: string[]) => Readonly<Record<string, ArtifactHost>>,
  env: Readonly<Record<string, string>> = {},
) {
  const files = memoryFiles(tree);
  const out: string[] = [];
  const asked: string[] = [];
  const code = await runArtifact(input(i), {
    files,
    codec: sourcesCodec,
    latex: latexReader,
    hosts: hosts(asked),
    // The rule's entry as lint's config would give it: here, from the paper's own `rules` object.
    ruleEntry: (dir) => Promise.resolve(entryIn(tree[`${dir}/paperlint.json`])),
    env: (n) => env[n],
    now: () => NOW,
    nonce: () => "n1",
    zip: zipCodec,
    cwd: CWD,
    log: (l) => out.push(l),
    err: (l) => out.push(`ERR ${l}`),
  });
  const read = (p: string) => {
    const x = files.readBytes(callerPath(p));
    return x === null ? null : jsonOrText(new TextDecoder().decode(x));
  };
  return { code, out, asked, record: read(RECORD_AT), hostFile: read(HOST_AT) };
}

/** A zip of `entries`, text or bytes. */
export const zipOf = (entries: Tree): Uint8Array =>
  zipSync(
    Object.fromEntries(
      Object.entries(entries).map(([n, b]) => [
        n,
        typeof b === "string" ? new TextEncoder().encode(b) : b,
      ]),
    ),
  );
export const CLEAN = zipOf({
  "README.md": "run make\n",
  "data.bin": new Uint8Array([0xff, 0xfe]),
});
export const BLIND_PAPER: Tree = {
  ...PAPER,
  [`${CWD}/artifact.zip`]: CLEAN,
  [`${CWD}/paperlint.json`]: JSON.stringify({
    identity: ["Ada Example"],
    rules: {
      "artifact/upload-current": ["warn", { numbers: "numbersdef.tex" }],
    },
  }),
};
export const LINK: ReviewLink = {
  link: "https://dv.example/previewurl.xhtml?token=L1",
  token: "L1",
};

/** What the blind fake host answers; each defaults to a success. */
export interface Blind {
  readonly created?: Awaited<ReturnType<NonNullable<ArtifactHost["create"]>>>;
  /** The link the dataset holds now; none by default. */
  readonly current?: ReviewLink | null;
  /** What a reviewer with the link is served; no identity string by default. */
  readonly view?: string;
  /** The one link call that fails (the host refuses it); none by default. */
  readonly linkFails?: "read" | "make" | "view";
  /** The md5 the host gives back for the upload; the inner zip's by default. */
  readonly md5?: string;
}

/** The link port of the blind fake host, every call recorded. */
const linkPort = (
  b: Blind,
  asked: string[],
): NonNullable<ArtifactHost["link"]> => {
  const answer = <T>(call: NonNullable<Blind["linkFails"]>, value: T) =>
    Promise.resolve(
      b.linkFails === call
        ? err({ kind: "refused" as const, detail: `${call} refused` })
        : ok(value),
    );
  return {
    read: (t) => {
      asked.push(`link.read ${t}`);
      return answer("read", b.current ?? null);
    },
    make: (t) => {
      asked.push(`link.make ${t}`);
      return answer("make", LINK);
    },
    view: (lt) => {
      asked.push(`link.view ${lt}`);
      return answer("view", b.view ?? '{"authors":"Anonymous"}');
    },
  };
};

/** A host like Dataverse: makes datasets and links, unpacks zips; every call recorded. */
export function blindHost(b: Blind, asked: string[]): ArtifactHost {
  const can = {
    ...CAN,
    create: true,
    reviewLink: true,
    unpacks: true,
    hashes: ["md5"],
  } as const;
  const created = ok({
    target: "42",
    persistentId: "doi:10.1/X",
    url: "https://dv.example/ds",
  });
  return {
    ...fakeHost(ok(HOSTED), asked, can),
    unit: "dataset",
    collection: "root",
    drafts: "https://dv.example/mydata",
    validTarget: (n) => /^\d+$/u.test(n),
    upload: (u, token) => {
      const inner = zipCodec.entries(u.bytes);
      const wrapped = inner.ok && inner.value.length === 1;
      asked.push(
        `upload ${u.target} ${u.name} wrapped:${String(wrapped)} ${String(u.replaces)} ${token}`,
      );
      const md5 = b.md5 ?? md5Hex(CLEAN);
      return Promise.resolve(
        ok({ id: "77", url: "https://dv.example/ds", sha256: null, md5 }),
      );
    },
    create: (m, token) => {
      asked.push(`create ${m.title} | ${m.description} ${token}`);
      return Promise.resolve(b.created ?? created);
    },
    link: linkPort(b, asked),
  };
}

/** `paperlint artifact … --to dv` against the blind fake host, with its token set. */
export const runBlind = (
  i: Partial<ArtifactInput>,
  tree: Tree = BLIND_PAPER,
  b: Blind = {},
) =>
  runOver({ to: "dv", ...i }, tree, (asked) => ({ dv: blindHost(b, asked) }), {
    H_TOKEN_H: "secret-token",
  });
