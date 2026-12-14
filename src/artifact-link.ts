/**
 * `paperlint artifact link --to <host> --node <id> [paper] [--save]` — the one anonymized reviewer
 * link of a host that serves a blind review (`can.reviewLink`). Made once and recorded in the paper's
 * host file; never replaced: a link the host holds that paperlint did not make, or one that changed,
 * is refused, since nothing says it hides the authors. After making or finding it, what a reviewer is
 * served is searched for the paper's declared identity.
 */
import { resolve } from "node:path";
import { fail, type ArtifactDeps, type ArtifactInput } from "./artifact.ts";
import { tokenFor } from "./artifact-token.ts";
import {
  hostFilePath,
  identityOf,
  readHostFile,
  writeHostFile,
} from "./artifact-blind.ts";
import { findLeaks } from "./domain/anonymity.ts";
import type { HostFile } from "./domain/blind-artifact.ts";
import { err, ok, type Result } from "./domain/result.ts";
import type {
  ArtifactHost,
  LinkPort,
  ReviewLink,
} from "./ports/artifact-host.ts";

/** What a saved link run works on. */
interface LinkRun {
  readonly host: ArtifactHost;
  readonly port: LinkPort;
  readonly name: string;
  readonly node: string;
  readonly path: string;
  readonly hf: HostFile | null;
  readonly identity: readonly string[];
}

/** The host `--to` names and its link port, if paperlint makes reviewer links on it. */
function linker(
  i: ArtifactInput,
  d: ArtifactDeps,
): Result<{ readonly host: ArtifactHost; readonly port: LinkPort }, string> {
  const host = i.to === null ? undefined : d.hosts[i.to];
  if (host?.can.reviewLink === true && host.link !== undefined)
    return ok({ host, port: host.link });
  const names = Object.entries(d.hosts).flatMap(([n, x]) =>
    x.can.reviewLink ? [n] : [],
  );
  return err(
    `name a host paperlint makes reviewer links on: --to ${names.join(" | ")}`,
  );
}

/** What a reviewer is served, searched for the paper's identity: 0 when none of it is there. */
async function viewChecked(
  c: LinkRun,
  linkToken: string,
  d: ArtifactDeps,
): Promise<number> {
  const v = await c.port.view(linkToken);
  if (!v.ok)
    return fail(
      `the link is made, but what a reviewer sees could not be read (${v.error.detail}): check it in a private window before sending it`,
      d,
    );
  const place = { kind: "metadata", field: "the reviewer's view" } as const;
  const leaks = findLeaks(c.identity, [{ place, text: v.value }]);
  if (leaks.length === 0) {
    d.log(
      `a reviewer with the link sees none of the paper's ${String(c.identity.length)} identity strings`,
    );
    return 0;
  }
  const found = leaks.map((l) => `"${l.found}"`).join(", ");
  d.err(
    `paperlint artifact: THE REVIEWER'S VIEW NAMES THE AUTHORS: ${found}. Do not send the link; fix the ${c.host.unit} first.`,
  );
  return 1;
}

/** A create the host file records as started and never answered: a link now would hide it. */
const pendingCreate = (
  hf: HostFile | null,
  unit: string,
  name: string,
  path: string,
): string | null =>
  hf?.intent === undefined || hf.datasetId !== undefined
    ? null
    : `${path} records a ${unit} create started ${hf.intent.startedAt} that never answered: find it on ${name} and record it before making a link`;

/** The host file at `path`, refused while it records a create that never answered. */
function settledHostFile(
  path: string,
  d: ArtifactDeps,
  unit: string,
  name: string,
): Result<HostFile | null, string> {
  const hf = readHostFile(path, d);
  if (!hf.ok) return hf;
  const pending = pendingCreate(hf.value, unit, name, path);
  return pending === null ? hf : err(pending);
}

/** The container `--node` names, checked against the host file's: or why it is not the one. */
function nodeOf(
  i: ArtifactInput,
  host: ArtifactHost,
  hf: HostFile | null,
  path: string,
): Result<string, string> {
  const name = String(i.to);
  const known = hf?.datasetId;
  if (i.node === null)
    return err(
      `which ${host.unit}? pass --node <id>${known === undefined ? "" : ` (this paper's: --node ${known})`}`,
    );
  if (!host.validTarget(i.node))
    return err(`--node ${i.node} is not a ${host.unit} id on ${name}`);
  const other =
    hf !== null && (hf.host !== name || (known ?? i.node) !== i.node);
  return other
    ? err(
        `${path} is about ${hf.host} ${host.unit} ${known ?? "(none)"}, not ${name} ${i.node}`,
      )
    : ok(i.node);
}

/** The run `i` asks for, or why it cannot start: the host, the container, the host file, the identity. */
function linkRun(i: ArtifactInput, d: ArtifactDeps): Result<LinkRun, string> {
  const h = linker(i, d);
  if (!h.ok) return h;
  const paperDir = resolve(d.cwd, i.operands[0] ?? ".");
  const path = hostFilePath(paperDir);
  const hf = settledHostFile(path, d, h.value.host.unit, String(i.to));
  if (!hf.ok) return hf;
  const node = nodeOf(i, h.value.host, hf.value, path);
  if (!node.ok) return node;
  const identity = identityOf(paperDir, d);
  if (identity === null || identity.length === 0)
    return err(
      'the paper declares no "identity" (paperlint.json), so what a reviewer sees cannot be checked for the authors\' names',
    );
  const name = String(i.to);
  return ok({
    ...h.value,
    name,
    node: node.value,
    path,
    hf: hf.value,
    identity,
  });
}

/** `artifact link --to <host> --node <id> [paper] [--save]`: one anonymized reviewer link, never replaced. */
export async function link(i: ArtifactInput, d: ArtifactDeps): Promise<number> {
  const r = linkRun(i, d);
  if (!r.ok) return fail(r.error, d);
  const { host, name, node, path } = r.value;
  const recorded = r.value.hf?.reviewLink ?? null;
  d.log(
    recorded === null
      ? `link: make one anonymized reviewer link for ${name} ${host.unit} ${node}, then record it in ${path}`
      : `link: check that ${name} ${host.unit} ${node} still has the link paperlint made, ${recorded.link}`,
  );
  const token = tokenFor(host, d);
  if (i.save)
    return token.ok
      ? linkSaved(r.value, token.value, d)
      : fail(token.error.join("\n"), d);
  d.log(
    token.ok ? `token: ${host.token.variable} is set` : token.error.join("\n"),
  );
  d.log(
    `DRY RUN: nothing asked of ${name}, nothing written. Run again with --save.`,
  );
  return 0;
}

/** Why the host's link is not the one to use, or null when it is (or there is none and none recorded). */
function linkConflict(c: LinkRun, current: ReviewLink | null): string | null {
  const recorded = c.hf?.reviewLink ?? null;
  if (recorded !== null && current?.token !== recorded.token)
    return `the link changed outside paperlint; it may not be anonymized. Recorded: ${recorded.link}; now: ${current?.link ?? "none"}. Not replaced: check the ${c.host.unit}'s page.`;
  if (recorded === null && current !== null)
    return `${c.name} ${c.host.unit} ${c.node} has a link paperlint did not make (${current.link}); it may not be anonymized. Remove it on the ${c.host.unit}'s page, then run again.`;
  return null;
}

/** The link's state on the host against the one recorded: print it, make it, or refuse. */
async function linkSaved(
  c: LinkRun,
  token: string,
  d: ArtifactDeps,
): Promise<number> {
  const now = await c.port.read(c.node, token);
  if (!now.ok)
    return fail(
      `could not read the ${c.host.unit}'s link: ${now.error.detail}`,
      d,
    );
  const conflict = linkConflict(c, now.value);
  if (conflict !== null) {
    d.err(`paperlint artifact: ${conflict}`);
    return 1;
  }
  const recorded = c.hf?.reviewLink ?? null;
  if (recorded === null) return made(c, token, d);
  d.log(`the recorded link is still the ${c.host.unit}'s: ${recorded.link}`);
  return viewChecked(c, recorded.token, d);
}

/** Make the link, record it, and check what a reviewer sees. */
async function made(
  c: LinkRun,
  token: string,
  d: ArtifactDeps,
): Promise<number> {
  const m = await c.port.make(c.node, token);
  if (!m.ok) return fail(`making the link failed: ${m.error.detail}`, d);
  const base = c.hf ?? { version: 1, host: c.name };
  writeHostFile(c.path, { ...base, datasetId: c.node, reviewLink: m.value }, d);
  d.log(`made the anonymized reviewer link: ${m.value.link}`);
  return viewChecked(c, m.value.token, d);
}
