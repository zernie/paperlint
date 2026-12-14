/**
 * `artifact/host-file` (`src/artifact-host-rule.ts`) over files in memory: absent, well formed, and
 * each way the file can be wrong. Through real ESLint and the CLI, in `src/rule-cases.test.ts`.
 */
import { expect, test } from "vitest";
import { memoryFiles } from "./adapters/memory/index.ts";
import { hostFileFindings, hostFileRule } from "./artifact-host-rule.ts";
import { hostFileText } from "./domain/blind-artifact.ts";

const DIR = "/work/papers/p";
const AT = `${DIR}/submission/artifact-host.json`;

const findings = (files: Readonly<Record<string, string>>) =>
  hostFileFindings(DIR, { files: memoryFiles(files) });

test("no host file: silent, a paper that never uploaded through paperlint owes nothing", () => {
  // Guards: the rule is on for every paper and judges only a file that is there.
  expect(findings({})).toEqual([]);
});

test("a host file as `paperlint artifact upload` writes it: silent", () => {
  // Guards: the clean half — a file the command wrote passes.
  const text = hostFileText({
    version: 1,
    host: "dataverse",
    datasetId: "42",
    persistentId: "doi:10.5072/FK2/ABC",
    reviewLink: { link: "https://demo.dataverse.org/x", token: "t" },
  });
  expect(findings({ [AT]: text })).toEqual([]);
});

test("🔴 a misspelt key: named, so it does not read as not set", () => {
  // Guards: an unknown key is a finding, with the key the parser names.
  expect(
    findings({
      [AT]: '{ "version": 1, "host": "dataverse", "datasetID": "42" }',
    }),
  ).toEqual([
    {
      messageId: "badHostFile",
      data: {
        path: "submission/artifact-host.json",
        why: 'the file: Unrecognized key: "datasetID"',
      },
    },
  ]);
});

test("🔴 not JSON: a finding, not a throw", () => {
  // Guards: an unreadable file is reported, and the rule never throws.
  expect(findings({ [AT]: "{ version: 1" })).toEqual([
    {
      messageId: "badHostFile",
      data: { path: "submission/artifact-host.json", why: "it is not JSON" },
    },
  ]);
});

/** The messages the rule reports on the paper's `file`, its host file broken. */
const reported = (file: string): string[] => {
  const out: string[] = [];
  hostFileRule({ files: memoryFiles({ [AT]: "{" }) })
    .create({
      filename: `${DIR}/${file}`,
      sourceCode: { getLocFromIndex: () => ({ line: 1, column: 0 }) },
      report: (d) => {
        out.push(d.messageId);
      },
    })
    .root?.();
  return out;
};

test("reported once, on PIPELINE-STATUS.md only", () => {
  // Guards: one finding per paper, on the file the artifact rules report on; any other file is silent.
  expect(reported("PIPELINE-STATUS.md")).toEqual(["badHostFile"]);
  expect(reported("paper.tex")).toEqual([]);
});
