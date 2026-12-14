/**
 * Harvard Dataverse's native API over Node's `fetch`, as the `ArtifactHost` port's requests. Loaded
 * only by a dynamic `import()` from `index.ts`, when a request is made: it is the one module of the
 * package that imports `effect`, and nothing it exports carries an Effect type — every function
 * ends in `run`, which hands back the port's plain `Result`.
 *
 * Requests (all measured on Harvard Dataverse 6.12.1 unless `cassette/README.md` says otherwise):
 *   create   POST /api/dataverses/harvard/datasets           author and contact always Anonymous
 *   upload   GET  /api/datasets/<id>                         the draft's files and persistent id
 *            POST /api/files/<recorded id>/replace           when the draft still holds that file
 *            POST /api/datasets/<id>/add                     else; the zip arrives wrapped, so the
 *                                                            host keeps it whole and hashes it
 *            GET  /api/files/<id from the answer>            the hashes read back
 *   link     GET  /api/datasets/<id>/previewUrl              404: none
 *            POST /api/datasets/<id>/previewUrl?anonymizedAccess=true
 *            GET  /api/datasets/privateUrlDatasetVersion/<link token>?returnOwners=true   no API key
 *
 * Only a GET is retried, once, on a timeout, a network failure or a 5xx. A write is never sent twice:
 * one that times out is followed by a GET of what it would have made, and reported from that.
 *
 * 🔴 THE TOKEN goes in the `X-Dataverse-key` header and nowhere else; any text the host sends back is
 * scrubbed of it before it reaches a message.
 */
import { Data, Effect } from "effect";
import type { BlindMeta } from "../../domain/blind-artifact.ts";
import { err, ok, type Result } from "../../domain/result.ts";
import { messageOf } from "../../domain/text.ts";
import type {
  ArtifactHost,
  HostFailure,
  Upload,
} from "../../ports/artifact-host.ts";
import { DATAVERSE, landingOf } from "./facts.ts";
import { datasetJson } from "./metadata.ts";
import {
  failureOf,
  fileNamed,
  hosted,
  parseCreated,
  parseDataset,
  parseFile,
  parseFiles,
  parseLink,
  reviewLinkOf,
  statusFailure,
  type DatasetData as Before,
  type FileMeta,
} from "./response.ts";

/** A request that gave no answer to use; `timedOut` when it may still have happened on the host. */
class Down extends Data.TaggedError("Down")<{
  readonly failure: HostFailure;
  readonly timedOut: boolean;
}> {}

/** Where the adapter talks and how long it waits; a test points it at itself. */
export interface Endpoint {
  readonly base: string;
  readonly readMs: number;
  readonly writeMs: number;
}

const PINNED: Endpoint = {
  base: DATAVERSE.base,
  readMs: 60_000,
  writeMs: 600_000,
};

interface Ctx {
  readonly e: Endpoint;
  readonly token: string | null;
}

/** Text the host sent, with the token taken out (an empty token never gets here: `lookUpToken` reads it as unset). */
const scrubber =
  (token: string | null) =>
  (text: string): string =>
    token === null ? text : text.replaceAll(token, "<token>");

const jsonOr = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const down = (detail: string, timedOut = false) =>
  new Down({ failure: { kind: "unreachable", detail }, timedOut });

/** The headers of a request: JSON back, JSON sent where the body is text, the token where there is one. */
const headersFor = (token: string | null, json: boolean) => ({
  Accept: "application/json",
  ...(json ? { "Content-Type": "application/json" } : {}),
  ...(token === null ? {} : { "X-Dataverse-key": token }),
});

/** One request, no retry: its status and JSON body, or why there is none. */
const request = (
  c: Ctx,
  method: "GET" | "POST",
  path: string,
  body?: Readonly<FormData> | string,
) => {
  const ms = method === "GET" ? c.e.readMs : c.e.writeMs;
  const scrub = scrubber(c.token);
  const headers = headersFor(c.token, typeof body === "string");
  return Effect.tryPromise({
    try: async (signal) => {
      const r = await fetch(`${c.e.base}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal,
      });
      return { status: r.status, body: jsonOr(await r.text()) };
    },
    catch: (e) => down(scrub(messageOf(e))),
  }).pipe(
    Effect.timeoutOrElse({
      duration: ms,
      orElse: () =>
        Effect.fail(
          down(`no answer in ${String(ms / 1000)} s (${method} ${path})`, true),
        ),
    }),
  );
};

/** A GET: a 5xx is a failure too, and any of them is tried once more. */
const get = (c: Ctx, path: string) =>
  request(c, "GET", path).pipe(
    Effect.flatMap((a) =>
      a.status >= 500
        ? Effect.fail(
            new Down({
              failure: failureOf(a.status, a.body, scrubber(c.token)),
              timedOut: false,
            }),
          )
        : Effect.succeed(a),
    ),
    Effect.retry({ times: 1 }),
  );

/** A parsed answer into the effect's channels. */
const parsed = <T>(r: Readonly<Result<T, HostFailure>>) =>
  Effect.gen(function* () {
    if (!r.ok)
      return yield* Effect.fail(
        new Down({ failure: r.error, timedOut: false }),
      );
    return r.value;
  });

/** The effect, run, as the port's `Result`. */
const run = <T>(e: Readonly<Effect.Effect<T, Down>>) =>
  Effect.runPromise(
    e.pipe(
      Effect.match({
        onFailure: (d): Result<T, HostFailure> => err(d.failure),
        onSuccess: (v): Result<T, HostFailure> => ok(v),
      }),
    ),
  );

const seg = encodeURIComponent;

const dataset = (c: Ctx, target: string) =>
  get(c, `/api/datasets/${seg(target)}`).pipe(
    Effect.flatMap((a) => parsed(parseDataset(a, scrubber(c.token)))),
    Effect.map((d) => d.data),
  );

const fileById = (c: Ctx, id: string) =>
  get(c, `/api/files/${seg(id)}`).pipe(
    Effect.flatMap((a) => parsed(parseFile(a, scrubber(c.token)))),
    Effect.map((d) => d.data),
  );

const create = (c: Ctx, m: BlindMeta) =>
  request(
    c,
    "POST",
    `/api/dataverses/${DATAVERSE.collection}/datasets`,
    datasetJson(m),
  ).pipe(
    Effect.flatMap((a) => parsed(parseCreated(a, scrubber(c.token)))),
    Effect.map((d) => ({
      target: String(d.data.id),
      persistentId: d.data.persistentId,
      url: landingOf(d.data.persistentId),
    })),
  );

/** After a write that timed out: the new file called `name` the draft holds now, or a failure. */
const afterTimeout = (c: Ctx, u: Upload, before: Readonly<Before>) => {
  const had = new Set(before.latestVersion.files.map((f) => f.dataFile.id));
  return dataset(c, u.target).pipe(
    Effect.flatMap((now) => {
      const made = now.latestVersion.files.find(
        (f) => f.dataFile.filename === u.name && !had.has(f.dataFile.id),
      );
      return made === undefined
        ? Effect.fail(
            down(
              `the upload timed out, and dataset ${u.target} holds no new ${u.name}: nothing was written; run again`,
            ),
          )
        : Effect.succeed(made);
    }),
  );
};

/** The new file of the answer to a write: the one called `name`; else the host unpacked the archive. */
const named = (files: readonly FileMeta[], name: string) => {
  const f = fileNamed(files, name);
  return f === undefined
    ? Effect.fail(
        new Down({
          failure: {
            kind: "malformed",
            detail: `the host holds no file named ${name} after the upload: it unpacked the archive`,
          },
          timedOut: false,
        }),
      )
    : Effect.succeed(f);
};

/** The write: a replace of the recorded file while the draft holds it, else an add. */
const write = (c: Ctx, u: Upload, before: Readonly<Before>) => {
  const replaces = before.latestVersion.files.find(
    (f) => String(f.dataFile.id) === u.replaces,
  );
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(u.bytes)]), u.name);
  if (replaces !== undefined)
    form.append("jsonData", JSON.stringify({ forceReplace: true }));
  const path =
    replaces === undefined
      ? `/api/datasets/${seg(u.target)}/add`
      : `/api/files/${String(replaces.dataFile.id)}/replace`;
  return request(c, "POST", path, form).pipe(
    Effect.flatMap((a) => parsed(parseFiles(a, scrubber(c.token)))),
    Effect.flatMap((d) => named(d.data.files, u.name)),
    Effect.catch((d) =>
      d.timedOut ? afterTimeout(c, u, before) : Effect.fail(d),
    ),
  );
};

const upload = (c: Ctx, u: Upload) =>
  Effect.gen(function* () {
    const before = yield* dataset(c, u.target);
    const written = yield* write(c, u, before);
    const back = yield* fileById(c, String(written.dataFile.id));
    return hosted(back, landingOf(before.latestVersion.datasetPersistentId));
  });

const readLink = (c: Ctx, target: string) =>
  get(c, `/api/datasets/${seg(target)}/previewUrl`).pipe(
    Effect.flatMap((a) =>
      a.status === 404
        ? Effect.succeed(null)
        : parsed(parseLink(a, scrubber(c.token))).pipe(
            Effect.map((d) => reviewLinkOf(d.data)),
          ),
    ),
  );

const makeLink = (c: Ctx, target: string) =>
  request(
    c,
    "POST",
    `/api/datasets/${seg(target)}/previewUrl?anonymizedAccess=true`,
  ).pipe(
    Effect.flatMap((a) => parsed(parseLink(a, scrubber(c.token)))),
    Effect.map((d) => reviewLinkOf(d.data)),
    // A timed-out make is never answered by a read: a link found there may be one someone made
    // without anonymizedAccess, and nothing in the read says which (Codex on paperlint#749).
    Effect.catch((d) =>
      d.timedOut
        ? Effect.fail(
            down(
              `making the link timed out: whether dataset ${target} now has one is unknown, and a link found there may not be anonymized. Remove any preview link on the dataset's page, then run again`,
            ),
          )
        : Effect.fail(d),
    ),
  );

/** What a reviewer with the link is served: the version's JSON as text, read with no API key. */
const view = (c: Ctx, linkToken: string) =>
  get(
    { ...c, token: null },
    `/api/datasets/privateUrlDatasetVersion/${seg(linkToken)}?returnOwners=true`,
  ).pipe(
    Effect.flatMap((a) => {
      const bad = statusFailure(a.status, a.body, scrubber(linkToken));
      return bad === null
        ? Effect.succeed(JSON.stringify(a.body))
        : Effect.fail(new Down({ failure: bad, timedOut: false }));
    }),
  );

/** The port's requests against `e` (Harvard's, unless a test points it at itself). */
export const dataverseIo = (
  e: Endpoint = PINNED,
): Pick<ArtifactHost, "read" | "upload"> &
  Required<Pick<ArtifactHost, "create" | "link">> => ({
  read: (where, token) =>
    where.id === null
      ? Promise.resolve(
          err({
            kind: "not-found",
            detail: "the record holds no file id to read",
          }),
        )
      : run(
          fileById({ e, token }, where.id).pipe(
            Effect.map((m) => hosted(m, where.url)),
          ),
        ),
  upload: (u, token) => run(upload({ e, token }, u)),
  create: (m, token) => run(create({ e, token }, m)),
  link: {
    read: (target, token) => run(readLink({ e, token }, target)),
    make: (target, token) => run(makeLink({ e, token }, target)),
    view: (linkToken) => run(view({ e, token: null }, linkToken)),
  },
});
