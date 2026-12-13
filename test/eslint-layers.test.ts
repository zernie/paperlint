/**
 * The layer configuration, linted on a fixture tree: real files under `test/fixtures/layers/src/`,
 * one per case, each declaring on line 1 the rule ids it must produce (`// expect: <ids>`) or that
 * it must produce none (`// expect: clean`). The configuration is the repository's own
 * `eslint.config.mjs`, with only the layer block re-rooted at the fixture — so a change to the real
 * layer rules is what this test sees.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "vitest";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import config, { layerBoundaries } from "../eslint.config.mjs";
import { isRecord } from "../src/domain/record.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "fixtures", "layers");

/**
 * The real configuration, with the block that carries the boundaries plugin re-rooted at `root`, and
 * the type-aware parser fed `root`'s own tsconfig: the fixture's program, not the whole repository's,
 * whose size (every dependency's types) is what this test would otherwise time.
 */
const configRootedAt = (root: string) =>
  config.map((block) => {
    if (block.plugins && "boundaries" in block.plugins)
      return layerBoundaries(root);
    const options = block.languageOptions?.parserOptions;
    return isRecord(options) && "project" in options
      ? {
          ...block,
          languageOptions: {
            ...block.languageOptions,
            parserOptions: {
              ...options,
              project: "./tsconfig.json",
              tsconfigRootDir: root,
            },
          },
        }
      : block;
  });

/** What a fixture file's first line says it must produce. */
function expected(file: string): string[] {
  const first = readFileSync(file, "utf8").split("\n", 1)[0] ?? "";
  const m = /^\/\/ expect: (.+)$/.exec(first);
  assert.ok(
    m,
    `${file}: line 1 must be "// expect: <rule ids>" or "// expect: clean"`,
  );
  const ids = (m[1] ?? "").trim();
  return ids === "clean" ? [] : ids.split(/\s+/).sort();
}

// The configuration is type-aware (strictTypeChecked): ESLint builds a TypeScript program before
// the first file. With the whole repository's program it reached 31.7 s under coverage on CI
// (2026-12-13, past the 30 s limit); `configRootedAt` now builds the fixture's alone.
test(
  "every fixture file produces exactly the rule ids its first line expects",
  { timeout: 30_000 },
  async () => {
    const eslint = new ESLint({
      cwd: FIXTURE,
      overrideConfigFile: true,
      overrideConfig: configRootedAt(FIXTURE),
    });
    const results = await eslint.lintFiles(["src"]);
    // Guards: a glob that matched nothing lints nothing and reports clean — the fixture must be seen.
    assert.ok(
      results.length >= 26,
      `linted ${String(results.length)} fixture files`,
    );
    for (const r of results) {
      const got = [
        ...new Set(r.messages.map((x) => x.ruleId ?? "(fatal)")),
      ].sort();
      assert.deepEqual(
        got,
        expected(r.filePath),
        `${relative(FIXTURE, r.filePath)}: ${r.messages.map((x) => x.message).join(" | ")}`,
      );
    }
  },
);
