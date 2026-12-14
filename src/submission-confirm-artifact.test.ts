/**
 * The artifact sends of the `submission-confirm` hook (`src/submission-confirm-artifact.ts`):
 * `paperlint artifact upload|link … --save` runs only after a yes naming the paper folder, the file's
 * sha256 (a link has none), the host, the container and the action — and no other action, so a yes
 * for one write never opens another. Read through the real shell parser and the CLI's own.
 */
import { zipSync } from "fflate";
import { describe, expect, test } from "vitest";
import { memoryFiles } from "./adapters/memory/index.ts";
import { dataverseHost } from "./adapters/dataverse/index.ts";
import { osfHost } from "./adapters/osf/index.ts";
import { sha256Hex } from "./domain/sha256.ts";
import { artifactSendOf } from "./submission-confirm-artifact.ts";
import {
  bash,
  payload,
  question,
  submissionConfirm,
  T,
} from "../test/confirm-fixtures.ts";
import { HEX } from "../test/submission-fixtures.ts";

const ZIP = new TextEncoder().encode("zip bytes");
const ZIP_SHA = sha256Hex(ZIP).slice(0, 12);
const UPLOAD =
  "npx paperlint artifact upload --to osf a.zip --node abcde papers/p --save";
const withZip = (lines: readonly string[], command = UPLOAD) =>
  submissionConfirm(
    payload(command),
    memoryFiles({ [T]: `${lines.join("\n")}\n`, "/w/a.zip": ZIP }),
  )?.hookSpecificOutput.permissionDecisionReason ?? null;

test("🔴 artifact upload --save, no yes: refused, naming the folder and the file's sha256 to ask about", () => {
  // Guards: the whole refusal an agent reads.
  expect(withZip([])).toBe(
    [
      "Not run: this uploads the paper's artifact, or makes its link, on its host, and the person has not said yes to it since the last send.",
      "paper folder: /w/papers/p",
      `artifact: a.zip, sha256 ${ZIP_SHA}`,
      "to: osf project abcde",
      "action: upload-replace",
      "Ask the person with AskUserQuestion first, then run this command again. In the question, give the paper folder (the full path), the artifact's file and sha256 (a link has none), and the to: and action: lines, as written above; name no other action.",
      'Options: "Yes, go ahead" and "No". One yes lets one send through.',
    ].join("\n"),
  );
});

test("artifact upload --save runs after a yes naming its folder, sha256 and project, once; the dry run is never gated", () => {
  const yes = question(
    "q1",
    `Upload a.zip (paper folder /w/papers/p, sha256 ${ZIP_SHA}) to osf project abcde (upload-replace)?`,
    "Yes, upload it",
  );
  // Guards: a yes lets it through.
  expect(withZip(yes)).toBe(null);
  // Guards: an earlier upload uses that yes up.
  expect(withZip([...yes, ...bash("b1", UPLOAD)])).toMatch(
    /^Not run: this uploads/u,
  );
  // Guards: without --save, and record/show, nothing is asked.
  expect(
    withZip([], "npx paperlint artifact upload --to osf a.zip papers/p"),
  ).toBe(null);
  expect(
    withZip(
      [],
      "npx paperlint artifact record a.zip --url https://x.org --save",
    ),
  ).toBe(null);
});

test("🔴 a yes to one project does not approve an upload to another", () => {
  const yes = question(
    "q1",
    `Upload a.zip (paper folder /w/papers/p, sha256 ${ZIP_SHA}) to osf project abcde (upload-replace)?`,
    "Yes, upload it",
  );
  const elsewhere = UPLOAD.replace("abcde", "zzzzz");
  // Guards: the same folder and file, another --node: the yes does not cover it.
  expect(withZip(yes, elsewhere)).toMatch(/^Not run: this uploads/u);
  // Guards: a longer id that starts with the approved one is another project too.
  expect(withZip(yes, UPLOAD.replace("abcde", "abcdef"))).toMatch(
    /^Not run: this uploads/u,
  );
});

test("artifact upload --save with a flag before the subcommand is a send too: refused without a yes, and it uses a yes up", () => {
  const before =
    "npx paperlint artifact --to osf upload a.zip --node abcde papers/p --save";
  // Guards: the CLI reads the subcommand wherever the flags put it, so the hook must too.
  expect(withZip([], before)).toMatch(/^Not run: this uploads/u);
  const yes = question(
    "q1",
    `Upload a.zip (paper folder /w/papers/p, sha256 ${ZIP_SHA}) to osf project abcde, upload-replace?`,
    "Yes, upload it",
  );
  // Guards: it runs on a yes, and an earlier one of its kind used that yes.
  expect(withZip(yes, before)).toBe(null);
  expect(withZip([...yes, ...bash("b1", before)])).toMatch(
    /^Not run: this uploads/u,
  );
});

test("artifact upload --save of a file that is not there, or words that do not parse: refused, nothing to ask about", () => {
  // Guards: a missing file has no sha256 to ask about.
  expect(
    withZip(
      [],
      "npx paperlint artifact upload --to osf gone.zip --node abcde --save",
    ),
  ).toBe(
    [
      "Not run: this uploads the paper's artifact, or makes its link, on its host, and paperlint cannot find the file it uploads, so there is no sha256 to ask the person about.",
      "paper folder: /w",
      "artifact: gone.zip — NOT FOUND",
      "to: osf project abcde",
      "action: upload-replace",
      "Name the paper folder and the file plainly (no cd, no $…), run the dry run, and ask then.",
    ].join("\n"),
  );
  // Guards: an upload naming no file or no project, a stray operand, or an unknown flag is unresolved.
  [
    "artifact upload --node abcde --save",
    "artifact upload --to osf a.zip papers/p --save",
    "artifact upload a.zip --node abcde p extra --save",
    "artifact upload a.zip --node abcde --nope --save",
  ].forEach((c) => {
    expect(withZip([], `npx paperlint ${c}`)).toMatch(
      /could not resolve which PDF this send uploads/u,
    );
  });
});

const DVZIP = zipSync({
  "README.md": new TextEncoder().encode("run it"),
  "fig.png": new Uint8Array([0x89, 0xff]),
});
const DVZIP_SHA = sha256Hex(DVZIP).slice(0, 12);
const CREATE_DV =
  "npx paperlint artifact upload --to dataverse a.zip papers/p --save";
const REPLACE_DV =
  "npx paperlint artifact upload --to dataverse a.zip --node 42 papers/p --save";
const LINK_DV =
  "npx paperlint artifact link --to dataverse --node 42 papers/p --save";
const dv = (lines: readonly string[], command: string) =>
  submissionConfirm(
    payload(command),
    memoryFiles({ [T]: `${lines.join("\n")}\n`, "/w/a.zip": DVZIP }),
  )?.hookSpecificOutput.permissionDecisionReason ?? null;
const yesTo = (text: string) => question("q1", text, "Yes, go ahead");

test("🔴 dataverse upload-create: refused without a yes, naming the collection, the action and the entries not scanned; runs on its own yes", () => {
  // Guards: the create form resolves (it used to be 'cannot find the PDF'), and the lines an agent copies.
  expect(dv([], CREATE_DV)?.split("\n").slice(0, 6)).toEqual([
    "Not run: this uploads the paper's artifact, or makes its link, on its host, and the person has not said yes to it since the last send.",
    "paper folder: /w/papers/p",
    `artifact: a.zip, sha256 ${DVZIP_SHA}`,
    "to: dataverse collection harvard",
    "action: upload-create",
    "not scanned by the leak guard (binary): fig.png",
  ]);
  const yes = yesTo(
    `upload-create a.zip (sha256 ${DVZIP_SHA}, paper folder /w/papers/p) to dataverse collection harvard?`,
  );
  // Guards: a yes naming all of it opens it, once.
  expect(dv(yes, CREATE_DV)).toBe(null);
  expect(dv([...yes, ...bash("b1", CREATE_DV)], CREATE_DV)).toMatch(
    /^Not run: this uploads/u,
  );
});

test("🔴 a yes for one action, or one host, never opens another", () => {
  const upload = yesTo(
    `upload-replace a.zip (sha256 ${DVZIP_SHA}, paper folder /w/papers/p) to dataverse dataset 42?`,
  );
  // Guards: the upload's yes opens the upload, not the link to the same dataset.
  expect(dv(upload, REPLACE_DV)).toBe(null);
  expect(dv(upload, LINK_DV)).toMatch(/^Not run: this uploads/u);
  const link = yesTo(
    "link for dataverse dataset 42, paper folder /w/papers/p?",
  );
  // Guards: the link's yes opens the link, not an upload.
  expect(dv(link, LINK_DV)).toBe(null);
  expect(dv(link, REPLACE_DV)).toMatch(/^Not run: this uploads/u);
  const both = yesTo(
    `upload-replace a.zip (sha256 ${DVZIP_SHA}) and then link, dataverse dataset 42, paper folder /w/papers/p?`,
  );
  // Guards: a question naming two actions opens neither.
  expect(dv(both, REPLACE_DV)).toMatch(/^Not run/u);
  expect(dv(both, LINK_DV)).toMatch(/^Not run/u);
  const osf = yesTo(
    `upload-replace a.zip (sha256 ${DVZIP_SHA}, paper folder /w/papers/p) to osf project 42?`,
  );
  // Guards: a yes for --to osf does not open --to dataverse.
  expect(dv(osf, REPLACE_DV)).toMatch(/^Not run: this uploads/u);
});

test.each(["link", "upload-create", "upload"])(
  "🔴 a folder with %s in its path: the upload yes still opens it, and an action named outside the path still opens neither",
  (word) => {
    const at = `papers/${word}/p`;
    const files = { "/w/a.zip": DVZIP, [`/w/papers/${word}/a.zip`]: DVZIP };
    const run = (lines: readonly string[], command: string) =>
      submissionConfirm(
        payload(command),
        memoryFiles({ [T]: `${lines.join("\n")}\n`, ...files }),
      )?.hookSpecificOutput.permissionDecisionReason ?? null;
    const replace = REPLACE_DV.replace("papers/p", at);
    const link = LINK_DV.replace("papers/p", at);
    const folder = `/w/${at}`;
    const upload = yesTo(
      `upload-replace papers/${word}/a.zip (sha256 ${DVZIP_SHA}, paper folder ${folder}) to dataverse dataset 42?`,
    );
    // Guards: an action word inside the folder or the file's path is not the action the question names.
    expect(
      run(upload, replace.replace(" a.zip ", ` papers/${word}/a.zip `)),
    ).toBe(null);
    // Guards: the upload's yes still does not open the link to the same dataset.
    expect(run(upload, link)).toMatch(/^Not run: this uploads/u);
    const both = yesTo(
      `upload-replace a.zip (sha256 ${DVZIP_SHA}) and then link, dataverse dataset 42, paper folder ${folder}?`,
    );
    // Guards: a question naming two actions outside the path opens neither.
    expect(run(both, replace)).toMatch(/^Not run/u);
    expect(run(both, link)).toMatch(/^Not run/u);
  },
);

test.each([
  "npx paperlint artifact link --to dataverse --node 42 papers/p",
  "npx paperlint artifact upload --to dataverse a.zip papers/p",
  "npx paperlint artifact show papers/p",
  'git commit -m "artifact link --save"',
])("silent, it writes nothing: %s", (command) => {
  // Guards: foreign commands and dry runs pass without a question.
  expect(dv([], command)).toBe(null);
});

test("🔴 one command holding an artifact send and a submission send is refused, whatever was said yes to", () => {
  const mixed =
    "npx paperlint artifact upload --to osf a.zip --node abcde submission update --save";
  const yes = [
    ...yesTo(
      `upload-replace a.zip (sha256 ${ZIP_SHA}) osf project abcde, paper folder /w`,
    ),
    ...question(
      "q2",
      `Send /w/paper.pdf (paper folder /w, sha256 ${HEX.slice(0, 12)})?`,
      "Yes, send it",
    ),
  ];
  // Guards: neither kind wins the leaf; it is blocked and says to split it.
  expect(dv(yes, mixed)).toBe(
    [
      "Not run: this sends the paper to the venue's portal",
      "One command holds both an artifact send and a submission send: run them as two commands, each after its own yes.",
    ].join("\n"),
  );
});

test.each([
  [
    "a zip of text entries only",
    zipSync({ "a.txt": new TextEncoder().encode("x") }),
    "none",
  ],
  [
    "bytes that are no zip",
    new TextEncoder().encode("not a zip"),
    "cannot be read",
  ],
])("the question's not-scanned line for %s", (_, bytes, says) => {
  const reason =
    submissionConfirm(
      payload(CREATE_DV),
      memoryFiles({ [T]: "\n", "/w/a.zip": bytes }),
    )?.hookSpecificOutput.permissionDecisionReason ?? "";
  const line = reason.split("\n").find((l) => l.startsWith("not scanned"));
  // Guards: the person is told what the leak guard could not read, even when that is nothing or all of it.
  expect(line).toContain(says);
});

describe("artifactSendOf: what the CLI's parsed words send", () => {
  const hosts = { dataverse: dataverseHost(), osf: osfHost() };
  const words = (
    paths: readonly string[],
    to: string,
    node: string | null = "42",
  ) => artifactSendOf({ clean: true, paths, to, node }, hosts);

  test("a link without a paper operand is the current folder's", () => {
    // Guards: the paper defaults to the folder the command runs in, as the CLI reads it.
    expect(words(["link"], "dataverse")).toEqual(
      expect.objectContaining({
        action: "link",
        paper: null,
        artifact: null,
        target: "42",
      }),
    );
  });

  test("🔴 words that write nothing paperlint knows are no send: a link on a host without reviewer links, another subcommand", () => {
    // Guards: null, so the hook refuses them as unresolved rather than letting them through.
    expect(words(["link", "papers/p"], "osf")).toBe(null);
    expect(words(["show", "papers/p"], "dataverse")).toBe(null);
  });
});
