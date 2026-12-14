/**
 * `effect` stays out of anything that only reads the adapter's facts, and so out of the hook. A
 * child Node runs with a resolve hook that throws on `effect`: importing the adapter and reading its
 * facts answers, and importing the CLI and judging a Dataverse send with `submission-confirm` reaches
 * its verdict; a request through the adapter throws (the control, so a guard that never fires cannot pass for a
 * clean import). Native import, as the shipped hook runs: vitest here runs without its module runner,
 * so `vi.mock` would not see the import.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { isRecord } from "../../domain/record.ts";
import { err } from "../../domain/result.ts";
import { dataverseHost } from "./index.ts";

const HOOKS = `export async function resolve(s, c, n) { if (s === "effect" || s.startsWith("effect/")) throw new Error("effect was loaded"); return n(s, c); }`;
const LOADER = `import { register } from "node:module"; register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(HOOKS)}`)});`;
const at = (p: string) =>
  JSON.stringify(fileURLToPath(new URL(p, import.meta.url)));

/** `script` in a child Node that cannot load effect: its stdout, or the line that names effect. */
function withoutEffect(script: string): string {
  try {
    return execFileSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(LOADER)}`,
        "--input-type=module",
        "-e",
        script,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (e) {
    const stderr = String(isRecord(e) ? e["stderr"] : e);
    return (
      stderr.split("\n").find((l) => l.includes("effect was loaded")) ?? stderr
    );
  }
}

test("🔴 importing the adapter and reading its facts loads no effect", () => {
  const out = withoutEffect(`
    const { dataverseHost } = await import(${at("./index.ts")});
    console.log(dataverseHost().unit);
  `);
  // Guards: the facts answer with effect unloadable; only a request may import it.
  expect(out).toBe("dataset\n");
});

test("🔴 the CLI and the submission-confirm hook on a dataverse upload load no effect", () => {
  const out = withoutEffect(`
    const { runHook } = await import(${at("../../cli.ts")});
    const out = [];
    const command = "npx paperlint artifact upload --to dataverse a.zip --node 42 --save";
    const code = await runHook("submission-confirm", {
      stdin: () => JSON.stringify({ tool_input: { command }, cwd: "/nowhere" }),
      out: (t) => out.push(t),
    });
    console.log(code, JSON.parse(out.join("")).hookSpecificOutput.permissionDecision);
  `);
  // Guards: the hook ran to its verdict (a refusal: no file there) with effect unloadable.
  expect(out).toBe("0 deny\n");
});

test("control: a request through the adapter does load effect", () => {
  const out = withoutEffect(`
    const { dataverseHost } = await import(${at("./index.ts")});
    await dataverseHost().read({ url: "u", file: "f", id: "1" }, null);
  `);
  // Guards: the resolve hook fires when effect is imported, so the test above can fail.
  expect(out).toContain("effect was loaded");
});

test("each request goes to the I/O module's own, with what it was given", async () => {
  const calls: string[] = [];
  const say =
    (name: string) =>
    (...args: readonly unknown[]) => {
      calls.push(`${name} ${JSON.stringify(args)}`);
      return Promise.resolve(err({ kind: "refused" as const, detail: name }));
    };
  const fake = {
    read: say("read"),
    upload: say("upload"),
    create: say("create"),
    link: {
      read: say("link.read"),
      make: say("link.make"),
      view: say("link.view"),
    },
  };
  // Guards: built with its own loader, the adapter loads nothing until a request (no effect here).
  expect(dataverseHost().unit).toBe("dataset");
  const h = dataverseHost(() => Promise.resolve(fake));
  const where = { url: "u", file: "f", id: "1" };
  const up = {
    target: "42",
    name: "a.zip",
    bytes: new Uint8Array(),
    replaces: null,
  };
  await h.read(where, "t");
  await h.upload(up, "t");
  await h.create?.({ title: "T", description: "D" }, "t");
  await h.link?.read("42", "t");
  await h.link?.make("42", "t");
  await h.link?.view("L");
  // Guards: every port method reaches its I/O counterpart, arguments unchanged.
  expect(calls).toEqual([
    `read [${JSON.stringify(where)},"t"]`,
    `upload [${JSON.stringify(up)},"t"]`,
    'create [{"title":"T","description":"D"},"t"]',
    'link.read ["42","t"]',
    'link.make ["42","t"]',
    'link.view ["L"]',
  ]);
});

test("the I/O module is loaded by the first request: a read with no file id answers without the network", async () => {
  // Guards: the default loader reaches the real module, whose read refuses before any request.
  expect(
    await dataverseHost().read({ url: "u", file: "f", id: null }, null),
  ).toEqual(
    err({ kind: "not-found", detail: "the record holds no file id to read" }),
  );
});
