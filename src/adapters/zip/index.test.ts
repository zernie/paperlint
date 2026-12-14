/** The zip adapter: what it reads back from an archive it made, and what it refuses. */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { zipCodec } from "./index.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const here = fileURLToPath(new URL("./index.ts", import.meta.url));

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

test("wrap works and gives the same bytes west and east of UTC", () => {
  // A child process per zone: the zone a running process reads its dates in is fixed at its start.
  const wrapIn = (tz: string) =>
    spawnSync(
      process.execPath,
      [
        "-e",
        `import(${JSON.stringify(here)}).then((m) => process.stdout.write(Buffer.from(m.zipCodec.wrap("a.zip", new Uint8Array([1, 2]))).toString("hex")))`,
      ],
      { env: { ...process.env, TZ: tz }, encoding: "utf8" },
    );
  const west = wrapIn("America/New_York");
  const east = wrapIn("Asia/Tokyo");
  // Guards: no 1979 date west of UTC (fflate throws on it), and one archive whatever the zone.
  expect(west.stderr).toBe("");
  expect(west.stdout).not.toBe("");
  expect(west.stdout).toBe(east.stdout);
});

test("entries of bytes that are no zip: refused, saying so", () => {
  const r = zipCodec.entries(enc("not a zip"));
  // Guards: no throw, a reason.
  expect(r.ok).toBe(false);
  expect(r.ok ? "" : r.error).toMatch(/^not a zip archive it can read/u);
});
