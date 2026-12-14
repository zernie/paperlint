/** The host file's schema, and the leak guard's two halves. */
import { expect, test } from "vitest";
import {
  guardArtifact,
  hostFileText,
  parseHostFile,
  unscannedOf,
} from "./blind-artifact.ts";

const enc = (t: string) => new TextEncoder().encode(t);

test("the host file: its text reads back; a stray key, a non-numeric id or no JSON is refused, saying where", () => {
  const f = { version: 1, host: "dataverse", datasetId: "42" } as const;
  // Guards: round trip.
  expect(parseHostFile(hostFileText(f))).toEqual({ ok: true, value: f });
  expect(parseHostFile('{"version":1,"host":"x","doi":"d"}')).toEqual({
    ok: false,
    error: 'the file: Unrecognized key: "doi"',
  });
  expect(parseHostFile('{"version":1,"host":"x","datasetId":"doi:1"}').ok).toBe(
    false,
  );
  expect(parseHostFile("{")).toEqual({ ok: false, error: "it is not JSON" });
});

test("the host file: every field is checked, and the refusal names the field it is about", () => {
  const full = {
    version: 1,
    host: "dataverse",
    intent: { nonce: "n1", startedAt: "2026-12-14T07:00:00.000Z" },
    datasetId: "42",
    persistentId: "doi:10.1/X",
    reviewLink: { link: "https://example.org/r?token=t", token: "t" },
  } as const;
  // Guards: a file holding every optional field reads back whole.
  expect(parseHostFile(hostFileText(full))).toEqual({ ok: true, value: full });
  const refused: readonly (readonly [string, unknown])[] = [
    ["the file", []],
    ["version", { ...full, version: 2 }],
    ["host", { ...full, host: "" }],
    ["intent", { ...full, intent: { nonce: "n1", startedAt: "yesterday" } }],
    [
      "intent",
      {
        ...full,
        intent: { nonce: "n1", startedAt: "2026-12-14T07:00:00Z", by: "x" },
      },
    ],
    ["intent", { ...full, intent: "n1" }],
    ["datasetId", { ...full, datasetId: 42 }],
    ["persistentId", { ...full, persistentId: "" }],
    ["reviewLink", { ...full, reviewLink: { link: "not a url", token: "t" } }],
    [
      "reviewLink",
      { ...full, reviewLink: { link: "https://example.org/r", token: "" } },
    ],
  ];
  for (const [field, value] of refused) {
    const r = parseHostFile(JSON.stringify(value));
    // Guards: each broken field is refused, and the refusal starts with that field's name.
    expect(r.ok ? "accepted" : r.error.split(":")[0]).toBe(field);
  }
});

test("the guard is silent on a clean artifact and lists what it could not read", () => {
  const v = guardArtifact({
    identity: ["Ada Example"],
    meta: { title: "Artifact", description: "Code and data." },
    zipName: "artifact.zip",
    entries: [
      { name: "src/", bytes: new Uint8Array() },
      { name: "src/run.py", bytes: enc("print('Canada')") },
      { name: "fig.png", bytes: new Uint8Array([0xff, 0xd8]) },
    ],
  });
  // Guards: no refusal on clean text ('Ada' inside 'Canada' is no match); binaries listed, folders not.
  expect(v).toEqual({ refusals: [], unscanned: ["fig.png"] });
  expect(unscannedOf([{ name: "d/", bytes: new Uint8Array() }])).toEqual([]);
});

test("the guard fires on a name in the zip's own name, in the title, and on a declared identity that is empty", () => {
  const base = { meta: null, entries: [] };
  // Guards: the zip's own name is searched.
  expect(
    guardArtifact({
      ...base,
      identity: ["Ada Example"],
      zipName: "ada-example.zip",
    }).refusals,
  ).toEqual(['"ada-example" (identity "Ada Example") in the zip\'s name']);
  expect(
    guardArtifact({
      ...base,
      identity: ["Ada Example"],
      zipName: "a.zip",
      meta: { title: "A. Example's tool", description: "x" },
    }).refusals,
  ).toEqual(['"A. Example" (identity "Ada Example") in the title']);
  // Guards: an empty list is a refusal, not a pass from an empty filter.
  expect(
    guardArtifact({ ...base, identity: [], zipName: "a.zip" }).refusals,
  ).toHaveLength(1);
});
