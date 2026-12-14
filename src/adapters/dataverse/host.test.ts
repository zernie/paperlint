/**
 * The Dataverse adapter against a local HTTP server on 127.0.0.1 — no real Dataverse, no network.
 * The server answers with `cassette/` and records each request whole (method, path, the API key
 * header, the body), so the tests assert what Dataverse would receive.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import type { HostFailure } from "../../ports/artifact-host.ts";
import { dataverseIo, type Endpoint } from "./host.io.ts";

const cassette = (name: string): string =>
  readFileSync(new URL(`cassette/${name}`, import.meta.url), "utf8");

interface Reply {
  readonly status: number;
  readonly body: string;
  /** Answer only after this long: a request that times out. */
  readonly delayMs?: number;
}

const seen: { request: string; key: string | null; body: string }[] = [];
/** Each request's answers, in turn; the last one repeats. */
let routes: Readonly<Record<string, readonly Reply[]>> = {};
const server = createServer((req: IncomingMessage, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const request = `${req.method ?? ""} ${req.url ?? ""}`;
    const n = seen.filter((s) => s.request === request).length;
    const key = req.headers["x-dataverse-key"];
    seen.push({
      request,
      key: typeof key === "string" ? key : null,
      body: Buffer.concat(chunks).toString("latin1"),
    });
    const list = routes[request] ?? [{ status: 599, body: "{}" }];
    const r = list[Math.min(n, list.length - 1)] ?? { status: 599, body: "{}" };
    setTimeout(() => {
      if (res.destroyed) return;
      res.writeHead(r.status, { "content-type": "application/json" });
      res.end(r.body);
    }, r.delayMs ?? 0);
  });
});

let e: Endpoint;
beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const a: AddressInfo | string | null = server.address();
  e = {
    base: `http://127.0.0.1:${typeof a === "object" && a !== null ? String(a.port) : ""}`,
    readMs: 300,
    writeMs: 300,
  };
});
afterAll(
  () =>
    new Promise<void>((done) => {
      server.closeAllConnections();
      server.close(() => {
        done();
      });
    }),
);
beforeEach(() => {
  seen.length = 0;
});

const TOKEN = "tok-5ecret-0000";
const ok = (name: string, status = 200): Reply => ({
  status,
  body: cassette(name),
});
const MD5 = "3f395fbbb68716f38f5ff7fa9d740e3b";
const LANDING =
  "https://dataverse.harvard.edu/dataset.xhtml?persistentId=doi%3A10.7910%2FDVN%2FFAKE01";
const UP = {
  target: "11223344",
  name: "artifact.zip",
  bytes: new TextEncoder().encode("PK wrapped"),
  replaces: null,
};
const DS = "GET /api/datasets/11223344";
const ADD = "POST /api/datasets/11223344/add";

test("create: one POST to the harvard collection; author and contact Anonymous; the ids and the page back", async () => {
  routes = {
    "POST /api/dataverses/harvard/datasets": [ok("create-201.json", 201)],
  };
  const r = await dataverseIo(e).create(
    { title: "Reproduction artifact", description: "An artifact." },
    TOKEN,
  );
  // Guards: what the port hands back.
  expect(r).toEqual({
    ok: true,
    value: {
      target: "11223344",
      persistentId: "doi:10.7910/DVN/FAKE01",
      url: LANDING,
    },
  });
  // Guards: the token in its header only; no name but Anonymous in the metadata.
  expect(seen.map((s) => [s.request, s.key])).toEqual([
    ["POST /api/dataverses/harvard/datasets", TOKEN],
  ]);
  const body = seen[0]?.body ?? "";
  expect(body).toContain(
    '"authorName","multiple":false,"typeClass":"primitive","value":"Anonymous"',
  );
  expect(body).toContain('"value":"anonymous@example.com"');
});

test("upload into a draft without the recorded file: add, then the file read back by the id the add returned", async () => {
  routes = {
    [DS]: [ok("dataset-empty.json")],
    [ADD]: [ok("add-200.json")],
    "GET /api/files/900001": [ok("file-900001.json")],
  };
  const r = await dataverseIo(e).upload({ ...UP, replaces: "900001" }, TOKEN);
  // Guards: the hashes the host holds, the dataset's page; a recorded id the draft lacks is no replace.
  expect(r).toEqual({
    ok: true,
    value: { id: "900001", url: LANDING, md5: MD5, sha256: null },
  });
  expect(seen.map((s) => s.request)).toEqual([
    DS,
    ADD,
    "GET /api/files/900001",
  ]);
  // Guards: the multipart names the file as the inner zip.
  expect(seen[1]?.body).toContain('filename="artifact.zip"');
});

test("upload into a draft that holds the recorded file: replace it, forceReplace; the new id read back", async () => {
  routes = {
    [DS]: [ok("dataset-one-file.json")],
    "POST /api/files/900001/replace": [ok("replace-200.json")],
    "GET /api/files/900002": [ok("file-900002.json")],
  };
  const r = await dataverseIo(e).upload({ ...UP, replaces: "900001" }, TOKEN);
  // Guards: the new file's id, matched by the id the replace returned.
  expect(r.ok ? r.value.id : r.error).toBe("900002");
  expect(seen[1]?.body).toContain('{"forceReplace":true}');
});

test("an answer that unpacked the archive, a refused token, a 5xx on a write: failures, the token in none", async () => {
  routes = {
    [DS]: [ok("dataset-empty.json")],
    [ADD]: [ok("add-unpacked.json")],
  };
  // Guards: no file named as sent is a failure, not a guess at another file.
  expect(await dataverseIo(e).upload(UP, TOKEN)).toEqual({
    ok: false,
    error: {
      kind: "malformed",
      detail:
        "the host holds no file named artifact.zip after the upload: it unpacked the archive",
    },
  });
  routes = {
    [DS]: [
      {
        status: 401,
        body: JSON.stringify({
          status: "ERROR",
          message: `Bad API key ${TOKEN}`,
        }),
      },
    ],
  };
  const refused = await dataverseIo(e).upload(UP, TOKEN);
  // Guards: status and message only, and an echoed token scrubbed.
  expect(refused).toEqual({
    ok: false,
    error: {
      kind: "refused",
      detail:
        "HTTP 401: Bad API key <token> (Dataverse refused the token, or it lacks the permission)",
    },
  });
  routes = {
    [DS]: [ok("dataset-empty.json")],
    [ADD]: [{ status: 503, body: "{}" }],
  };
  seen.length = 0;
  const failed = await dataverseIo(e).upload(UP, TOKEN);
  // Guards: a write is never sent twice.
  expect([failed.ok, seen.filter((s) => s.request === ADD).length]).toEqual([
    false,
    1,
  ]);
});

test("a GET is retried once on a 5xx or a timeout; then it fails", async () => {
  routes = {
    "GET /api/files/900001": [
      { status: 502, body: "{}" },
      ok("file-900001.json"),
    ],
  };
  const where = { url: LANDING, file: "artifact.zip", id: "900001" };
  // Guards: one 502, then the answer.
  expect((await dataverseIo(e).read(where, TOKEN)).ok).toBe(true);
  expect(seen.length).toBe(2);
  routes = {
    "GET /api/files/900001": [{ ...ok("file-900001.json"), delayMs: 1000 }],
  };
  seen.length = 0;
  const slow = await dataverseIo(e).read(where, TOKEN);
  // Guards: two tries, then "no answer".
  expect([slow.ok ? "" : slow.error.detail, seen.length]).toEqual([
    "no answer in 0.3 s (GET /api/files/900001)",
    2,
  ]);
});

test("an add that times out is not sent again: the draft is read, and a new file of the name is taken as the upload", async () => {
  routes = {
    [DS]: [ok("dataset-empty.json"), ok("dataset-one-file.json")],
    [ADD]: [{ ...ok("add-200.json"), delayMs: 1000 }],
    "GET /api/files/900001": [ok("file-900001.json")],
  };
  const r = await dataverseIo(e).upload(UP, TOKEN);
  // Guards: one add, then the state read back.
  expect(r.ok ? r.value.id : r.error).toBe("900001");
  expect(seen.map((s) => s.request)).toEqual([
    DS,
    ADD,
    DS,
    "GET /api/files/900001",
  ]);
  routes = {
    [DS]: [ok("dataset-empty.json")],
    [ADD]: [{ ...ok("add-200.json"), delayMs: 1000 }],
  };
  seen.length = 0;
  const lost = await dataverseIo(e).upload(UP, TOKEN);
  // Guards: no new file: a failure that says nothing was written.
  expect(lost.ok ? "" : lost.error.detail).toBe(
    "the upload timed out, and dataset 11223344 holds no new artifact.zip: nothing was written; run again",
  );
});

test("link: none (404) is null; make asks for an anonymized one; the reviewer's view is read with no API key", async () => {
  const P = "/api/datasets/11223344/previewUrl";
  const LINK_TOKEN = "0a1b2c3d-1111-2222-3333-444455556666";
  routes = {
    [`GET ${P}`]: [ok("preview-404.json", 404)],
    [`POST ${P}?anonymizedAccess=true`]: [ok("preview-200.json")],
    [`GET /api/datasets/privateUrlDatasetVersion/${LINK_TOKEN}?returnOwners=true`]:
      [ok("private-version.json")],
  };
  const io = dataverseIo(e);
  // Guards: no link is an answer, not a failure.
  expect(await io.link.read("11223344", TOKEN)).toEqual({
    ok: true,
    value: null,
  });
  const made = await io.link.make("11223344", TOKEN);
  expect(made).toEqual({
    ok: true,
    value: {
      link: `https://dataverse.harvard.edu/previewurl.xhtml?token=${LINK_TOKEN}`,
      token: LINK_TOKEN,
    },
  });
  const view = await io.link.view(LINK_TOKEN);
  // Guards: the view is the JSON a reviewer gets, fetched without the account's key.
  expect(view.ok ? view.value : "").toContain('"Anonymous"');
  expect(seen.at(-1)?.key).toBe(null);
});

test("link: an existing one is read back; a make that times out fails, never adopting a link it cannot vouch for", async () => {
  const [P, POST] = [
    "/api/datasets/11223344/previewUrl",
    "POST /api/datasets/11223344/previewUrl?anonymizedAccess=true",
  ];
  const slow = { ...ok("preview-200.json"), delayMs: 1000 };
  routes = { [`GET ${P}`]: [ok("preview-200.json")], [POST]: [slow] };
  const io = dataverseIo(e);
  const there = await io.link.read("11223344", TOKEN);
  expect(there.ok && there.value !== null).toBe(true);
  const made = await io.link.make("11223344", TOKEN);
  // Guards: a link the dataset holds after a timed-out make may be someone else's, not anonymized: refused.
  expect(made.ok ? "" : made.error.detail).toBe(
    "making the link timed out: whether dataset 11223344 now has one is unknown, and a link found there may not be anonymized. Remove any preview link on the dataset's page, then run again",
  );
  // Guards: one POST in all, and no read after it.
  expect(seen.filter((s) => s.request.startsWith("POST")).length).toBe(1);
  expect(seen.at(-1)?.request).toBe(POST);
  routes = { [POST]: [ok("error-401.json", 403)] };
  const refused = await io.link.make("11223344", TOKEN);
  // Guards: a refused make is reported as it is, with no read after it.
  expect([refused.ok, seen.at(-1)?.request]).toEqual([false, POST]);
});

test("what fails before an answer can be used: no file id, a refused view, an answer that is not JSON, no host", async () => {
  const io = dataverseIo(e);
  const at = (id: string | null) => ({ url: LANDING, file: "a.zip", id });
  const why = (
    r: Readonly<{ ok: true } | { ok: false; error: HostFailure }>,
  ) => (r.ok ? "" : `${r.error.kind}: ${r.error.detail}`);
  const L = "/api/datasets/privateUrlDatasetVersion/L1?returnOwners=true";
  routes = {
    [`GET ${L}`]: [ok("preview-404.json", 404)],
    "GET /api/files/7": [{ status: 200, body: "<html>" }],
    "GET /api/files/8": [ok("error-401.json", 404)],
  };
  // Guards: a record with no file id asks the host nothing.
  expect(why(await io.read(at(null), TOKEN))).toMatch(/^not-found/u);
  expect(seen).toEqual([]);
  // Guards: a refused view; a 200 that is not JSON; a public read (no token) with the host's message.
  expect([
    why(await io.link.view("L1")),
    why(await io.read(at("7"), TOKEN)),
    why(await io.read(at("8"), null)),
  ]).toEqual([
    "not-found: HTTP 404: Private URL not found for dataset id 11223344",
    "malformed: HTTP 200: the answer is not a file",
    "not-found: HTTP 404: Bad API key",
  ]);
  const gone = dataverseIo({ ...e, base: "http://127.0.0.1:1" });
  // Guards: no host at all is unreachable.
  expect(why(await gone.read(at("7"), TOKEN))).toMatch(/^unreachable/u);
});

test("🔴 the token is in no cassette (an echoed one is scrubbed from answers, above)", () => {
  const dir = new URL("cassette/", import.meta.url);
  // Guards: the cassettes carry no token of any test.
  expect(
    readdirSync(dir).filter((f) =>
      readFileSync(new URL(f, dir), "utf8").includes(TOKEN),
    ),
  ).toEqual([]);
});
