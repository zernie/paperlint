/**
 * `paperlint artifact link` (`src/artifact-link.ts`): one anonymized reviewer link, made once,
 * recorded, never replaced, and what a reviewer is served searched for the authors — against a fake
 * host like Dataverse (`test/artifact-fixtures.ts`).
 */
import { expect, test } from "vitest";
import {
  BLIND_PAPER,
  blindHost,
  fakeHost,
  HOST_AT,
  HOSTED,
  LINK,
  PAPER,
  runBlind,
  runOver,
} from "../test/artifact-fixtures.ts";
import { ok } from "./domain/result.ts";

const LINK_IN = { sub: "link", node: "42" } as const;
const HOSTFILE = (extra: object = {}) => ({
  ...BLIND_PAPER,
  [HOST_AT]: JSON.stringify({
    version: 1,
    host: "dv",
    datasetId: "42",
    ...extra,
  }),
});

test("link without --save asks the host nothing; with it, makes one link, records it, and checks what a reviewer sees", async () => {
  const dry = await runBlind(LINK_IN, HOSTFILE());
  // Guards: the dry run performs no request at all (no read, no make).
  expect([dry.code, dry.asked]).toEqual([0, []]);
  const r = await runBlind({ ...LINK_IN, save: true }, HOSTFILE());
  // Guards: read (none there), make, then view the reviewer's side; the link recorded.
  expect(r.asked).toEqual(["link.read 42", "link.make 42", "link.view L1"]);
  expect(r.hostFile).toEqual({
    version: 1,
    host: "dv",
    datasetId: "42",
    reviewLink: LINK,
  });
  expect(r.code).toBe(0);
  const same = await runBlind(
    { ...LINK_IN, save: true },
    HOSTFILE({ reviewLink: LINK }),
    { current: LINK },
  );
  // Guards: the recorded link still there: printed, never made again.
  expect([same.code, same.asked]).toEqual([
    0,
    ["link.read 42", "link.view L1"],
  ]);
});

test("🔴 link: a changed or foreign link is refused, never replaced; a reviewer's view naming the authors is an error", async () => {
  const other = {
    link: "https://dv.example/previewurl.xhtml?token=Z",
    token: "Z",
  };
  const changed = await runBlind(
    { ...LINK_IN, save: true },
    HOSTFILE({ reviewLink: LINK }),
    { current: other },
  );
  // Guards: another token than the recorded one: refused, no make.
  expect([changed.code, changed.asked]).toEqual([1, ["link.read 42"]]);
  expect(changed.out.at(-1)).toContain(
    "the link changed outside paperlint; it may not be anonymized",
  );
  const foreign = await runBlind({ ...LINK_IN, save: true }, HOSTFILE(), {
    current: other,
  });
  // Guards: a link paperlint did not make: refused, no make.
  expect([foreign.code, foreign.asked]).toEqual([1, ["link.read 42"]]);
  const leaky = await runBlind({ ...LINK_IN, save: true }, HOSTFILE(), {
    view: '{"author":"Ada Example"}',
  });
  // Guards: the reviewer's view searched with the paper's identity.
  expect([leaky.code, leaky.out.at(-1)]).toEqual([
    1,
    'ERR paperlint artifact: THE REVIEWER\'S VIEW NAMES THE AUTHORS: "Ada Example". Do not send the link; fix the dataset first.',
  ]);
  const elsewhere = await runBlind(
    { ...LINK_IN, node: "43", save: true },
    HOSTFILE(),
  );
  // Guards: --node must be the dataset the host file names.
  expect([elsewhere.code, elsewhere.asked]).toEqual([2, []]);
  const noNode = await runBlind({ sub: "link" }, HOSTFILE());
  // Guards: no --node: refused, printing the one to use.
  expect(noNode.out.at(-1)).toBe(
    "ERR paperlint artifact: which dataset? pass --node <id> (this paper's: --node 42)",
  );
});

test("link with no host file yet: the link is made and the host file written with the dataset it is for", async () => {
  const r = await runBlind({ ...LINK_IN, save: true }, BLIND_PAPER);
  // Guards: the host file a link run writes names the host, the dataset and the link.
  expect([r.code, r.hostFile]).toEqual([
    0,
    { version: 1, host: "dv", datasetId: "42", reviewLink: LINK },
  ]);
});

test("link refuses to start, asking the host nothing: a host without reviewer links, a bad --node, another host's file, an unreadable host file, no identity", async () => {
  const hosts = (asked: string[]) => ({
    dv: blindHost({}, asked),
    h: fakeHost(ok(HOSTED), asked),
  });
  const osf = await runOver(
    { ...LINK_IN, to: "h", save: true },
    HOSTFILE(),
    hosts,
  );
  // Guards: only a host that serves a blind review makes a link, and the refusal names those that do.
  expect([osf.code, osf.asked, osf.out.at(-1)]).toEqual([
    2,
    [],
    "ERR paperlint artifact: name a host paperlint makes reviewer links on: --to dv",
  ]);
  const noTo = await runOver({ ...LINK_IN, save: true }, HOSTFILE(), hosts);
  // Guards: no --to is the same refusal.
  expect([noTo.code, noTo.asked]).toEqual([2, []]);
  const runs = await Promise.all([
    runBlind({ ...LINK_IN, node: "x1", save: true }, HOSTFILE()),
    runBlind(
      { ...LINK_IN, save: true },
      {
        ...BLIND_PAPER,
        [HOST_AT]: JSON.stringify({ version: 1, host: "osf", datasetId: "42" }),
      },
    ),
    runBlind({ ...LINK_IN, save: true }, { ...BLIND_PAPER, [HOST_AT]: "{" }),
    runBlind(
      { ...LINK_IN, save: true },
      { ...PAPER, [HOST_AT]: HOSTFILE()[HOST_AT] },
    ),
  ]);
  // Guards: each is a refusal before any request.
  expect(runs.map((r) => [r.code, r.asked])).toEqual(runs.map(() => [2, []]));
  // Guards: each refusal says which of the four it is.
  expect(runs.map((r) => r.out.at(-1))).toEqual([
    "ERR paperlint artifact: --node x1 is not a dataset id on dv",
    expect.stringContaining("is about osf dataset 42, not dv 42"),
    expect.stringContaining("cannot be read: it is not JSON"),
    expect.stringContaining('the paper declares no "identity"'),
  ]);
});

test("link: a dry run names the recorded link it would check and how to set a missing token; --save without one asks nothing", async () => {
  const host = (asked: string[]) => ({ dv: blindHost({}, asked) });
  const tree = HOSTFILE({ reviewLink: LINK });
  const dry = await runOver({ ...LINK_IN, to: "dv" }, tree, host);
  // Guards: the dry run says it checks the recorded link, prints how to set the token, and exits 0.
  expect([dry.code, dry.asked]).toEqual([0, []]);
  expect(dry.out.join("\n")).toContain(
    `still has the link paperlint made, ${LINK.link}`,
  );
  expect(dry.out.join("\n")).toContain("no token: H_TOKEN_H is not set");
  const saved = await runOver({ ...LINK_IN, to: "dv", save: true }, tree, host);
  // Guards: --save with no token is refused before any request.
  expect([saved.code, saved.asked]).toEqual([2, []]);
});

test("link: a host that fails a read, a make or the reviewer's view is an error; a failed make records nothing", async () => {
  const read = await runBlind({ ...LINK_IN, save: true }, HOSTFILE(), {
    linkFails: "read",
  });
  // Guards: an unreadable link state stops before any make.
  expect([read.code, read.asked]).toEqual([2, ["link.read 42"]]);
  const make = await runBlind({ ...LINK_IN, save: true }, HOSTFILE(), {
    linkFails: "make",
  });
  // Guards: a failed make writes no link into the host file.
  expect([make.code, make.hostFile]).toEqual([
    2,
    { version: 1, host: "dv", datasetId: "42" },
  ]);
  const view = await runBlind({ ...LINK_IN, save: true }, HOSTFILE(), {
    linkFails: "view",
  });
  // Guards: the link made is recorded, but an unread reviewer's view is not a pass.
  expect([view.code, view.hostFile]).toEqual([
    2,
    { version: 1, host: "dv", datasetId: "42", reviewLink: LINK },
  ]);
  expect(view.out.at(-1)).toContain(
    "check it in a private window before sending it",
  );
});

test("🔴 link: a recorded link the host no longer holds is refused, never made again", async () => {
  const gone = await runBlind(
    { ...LINK_IN, save: true },
    HOSTFILE({ reviewLink: LINK }),
    { current: null },
  );
  // Guards: the recorded link gone from the host: refused, no second make.
  expect([gone.code, gone.asked]).toEqual([1, ["link.read 42"]]);
  expect(gone.out.at(-1)).toContain(`Recorded: ${LINK.link}; now: none.`);
});

test("🔴 link: a create that never answered is refused, not overwritten by --node", async () => {
  const pending = {
    ...BLIND_PAPER,
    [HOST_AT]:
      '{"version":1,"host":"dv","intent":{"nonce":"n1","startedAt":"2026-12-14T07:00:00Z"}}',
  };
  const r = await runBlind({ ...LINK_IN, save: true }, pending);
  // Guards: an unresolved create stops the link before any request, and the host file keeps its intent.
  expect([r.code, r.asked, r.hostFile]).toEqual([
    2,
    [],
    {
      version: 1,
      host: "dv",
      intent: { nonce: "n1", startedAt: "2026-12-14T07:00:00Z" },
    },
  ]);
});

test("link and a host file with no dataset id: --node is taken, and printed when it is missing; another host's such file is refused", async () => {
  const bare = { ...BLIND_PAPER, [HOST_AT]: '{"version":1,"host":"dv"}' };
  const noNode = await runBlind({ sub: "link" }, BLIND_PAPER);
  // Guards: with no host file there is no dataset to suggest.
  expect(noNode.out.at(-1)).toBe(
    "ERR paperlint artifact: which dataset? pass --node <id>",
  );
  const r = await runBlind({ ...LINK_IN, save: true }, bare);
  // Guards: the dataset --node names is the one recorded with the link.
  expect([r.code, r.hostFile]).toEqual([
    0,
    { version: 1, host: "dv", datasetId: "42", reviewLink: LINK },
  ]);
  const osf = await runBlind(
    { ...LINK_IN, save: true },
    { ...BLIND_PAPER, [HOST_AT]: '{"version":1,"host":"osf"}' },
  );
  // Guards: a host file about another host is refused even with no dataset in it.
  expect([osf.code, osf.asked, osf.out.at(-1)]).toEqual([
    2,
    [],
    expect.stringContaining("is about osf dataset (none), not dv 42"),
  ]);
});
