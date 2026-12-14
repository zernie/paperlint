/**
 * `paperlint artifact show [paper]` — the upload record, and, where the host's adapter reads hashes,
 * `match yes|no` against it: whether the host still holds the bytes the record names.
 */
import { resolve } from "node:path";
import {
  fail,
  paperUploadOptions,
  readRecord,
  type ArtifactDeps,
  type ArtifactInput,
} from "./artifact.ts";
import { tokenFor } from "./artifact-token.ts";
import type { UploadRecord } from "./domain/artifact-upload.ts";
import type { ArtifactHost, HostedFile } from "./ports/artifact-host.ts";

/** Each hash the record and the host both give, and whether they agree. */
const compared = (r: UploadRecord, f: HostedFile, h: ArtifactHost) =>
  h.can.hashes.flatMap((k) => {
    const mine = r[k];
    const theirs = f[k];
    return mine === undefined || theirs === null
      ? []
      : [{ k, theirs, same: mine === theirs }];
  });

/** The host's hashes of the recorded file, against the record's: `match yes|no`; the exit code. */
async function check(
  rec: UploadRecord,
  h: ArtifactHost,
  d: ArtifactDeps,
): Promise<number> {
  const token = tokenFor(h, d);
  const f = await h.read(
    { url: rec.url, file: rec.file, id: rec.id ?? null },
    token.ok ? token.value : null,
  );
  if (!f.ok)
    return fail(
      `could not read the file on ${rec.host} (${f.error.kind}): ${f.error.detail}`,
      d,
    );
  const c = compared(rec, f.value, h);
  c.forEach((x) => {
    d.log(`  host:   ${x.k} ${x.theirs}`);
  });
  if (c.length === 0) {
    d.log("match unknown: the record holds no hash the host gives");
    return 1;
  }
  const yes = c.every((x) => x.same);
  d.log(`match ${yes ? "yes" : "no"}`);
  return yes ? 0 : 1;
}

export async function show(i: ArtifactInput, d: ArtifactDeps): Promise<number> {
  const dir = resolve(d.cwd, i.operands[0] ?? ".");
  const r = readRecord(
    resolve(dir, (await paperUploadOptions(dir, d)).record),
    d,
  );
  if (!r.ok) return fail(r.error, d);
  const rec = r.value;
  d.log(`${rec.host} ${rec.url}`);
  d.log(
    `  ${rec.file}, uploaded ${rec.uploadedAt}, ${String(Object.keys(rec.numbers).length)} numbers`,
  );
  d.log(`  record: sha256 ${rec.sha256 ?? "—"} md5 ${rec.md5 ?? "—"}`);
  const h = d.hosts[rec.host];
  if (h !== undefined && h.can.hashes.length > 0) return check(rec, h, d);
  d.log(
    `paperlint cannot read hashes from ${rec.host}: the record's own are above; compare them on the host's page`,
  );
  return 0;
}
