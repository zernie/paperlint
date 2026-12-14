/**
 * What the `submission-confirm` hook tests share: the hook over in-memory files with the CLI's own
 * parsers, a Bash payload, and transcript entries in the shape Claude Code writes — the assistant's
 * `tool_use`, and the user entry with the matching `tool_result` and `toolUseResult.answers`
 * (question text → option).
 */
import { leafCommandsNormalized as shellLeaves } from "vigiles/hook";
import { zipCodec } from "../src/adapters/zip/index.ts";
import { submissionSend, uploadSend } from "../src/cli.ts";
import { ok } from "../src/domain/result.ts";
import { submissionLint } from "../src/domain/submission-lint.ts";
import { presetsDir } from "../src/package-dirs.ts";
import type { Files } from "../src/ports/files.ts";
import {
  submissionConfirm as confirmWith,
  type ConfirmDeps,
} from "../src/submission-confirm-hook.ts";
import { withPresets } from "./submission-fixtures.ts";

/** The portal hosts the project declares, in these tests: one venue on its own domain. */
export const HOSTS = ["submit.example-venue.org", "conference.org"];

/** The hook over `fs` (the shipped presets readable beside it), the project declaring `HOSTS`. */
export const submissionConfirm = (
  stdin: string,
  fs: Files,
  more: Partial<ConfirmDeps> = {},
) =>
  confirmWith(stdin, {
    files: withPresets(fs),
    venuesDir: presetsDir(),
    portalHosts: () => HOSTS,
    shellLeaves,
    readSend: submissionSend,
    readUpload: uploadSend,
    zip: zipCodec,
    lintPaper: () => ok(submissionLint([], null)),
    ...more,
  });

/** The session's transcript, in every test that does not give its own. */
export const T = "/t/session.jsonl";

export const payload = (
  command: string,
  cwd = "/w",
  more: object = { transcript_path: T, tool_use_id: "now" },
): string =>
  JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd, ...more });

/** The assistant asks one AskUserQuestion; with an answer, the person's reply follows. */
export const question = (
  id: string,
  text: string,
  answer?: unknown,
): string[] => {
  const questions = [
    {
      question: text,
      header: "Send",
      multiSelect: false,
      options: [
        { label: "Yes, send it", description: "Send this PDF." },
        { label: "No", description: "Do not send." },
      ],
    },
  ];
  return [
    JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Asking first." },
          {
            type: "tool_use",
            id,
            name: "AskUserQuestion",
            input: { questions },
          },
        ],
      },
    }),
    ...(answer === undefined
      ? []
      : [
          JSON.stringify({
            type: "user",
            message: {
              role: "user",
              content: [
                { type: "tool_result", tool_use_id: id, content: "answered" },
              ],
            },
            toolUseResult: { questions, answers: { [text]: answer } },
          }),
        ]),
  ];
};

/** The assistant runs a Bash command. */
export const bash = (id: string, command: unknown): string[] => [
  JSON.stringify({
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "tool_use", id, name: "Bash", input: { command } }],
    },
  }),
];
