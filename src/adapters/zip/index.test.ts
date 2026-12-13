/** The zip adapter: what it reads back from an archive it made, and what it refuses. */
import { expect, test } from "vitest";
import { zipCodec } from "./index.ts";

const enc = (s: string) => new TextEncoder().encode(s);

test("wrap stores the bytes whole under the name; entries reads them back; the same input wraps the same", () => {
  const inner = enc("PK inner zip bytes");
  const outer = zipCodec.wrap("artifact.zip", inner);
  // Guards: the one entry, its name and its bytes, as the host will unpack them.
  expect(zipCodec.entries(outer)).toEqual({
    ok: true,
    value: [{ name: "artifact.zip", bytes: inner }],
  });
  // Guards: a fixed date, so a rerun sends the same archive.
  expect(zipCodec.wrap("artifact.zip", inner)).toEqual(outer);
});

test("entries of bytes that are no zip: refused, saying so", () => {
  const r = zipCodec.entries(enc("not a zip"));
  // Guards: no throw, a reason.
  expect(r.ok).toBe(false);
  expect(r.ok ? "" : r.error).toMatch(/^not a zip archive it can read/u);
});
