/**
 * `artifact/host-file` — the host file `paperlint artifact upload` keeps (`submission/artifact-host.json`,
 * docs/artifact-upload.md) is one the command can read.
 *
 * On for every paper and silent for one without the file: it judges only a file that is there, with
 * the parser the command itself reads it with (`parseHostFile`, `src/domain/blind-artifact.ts`), so a
 * misspelt key or a hand edit that breaks the file is a finding at lint time, not a refusal at the next
 * upload. Reads one local file, never the network; reported once per paper, on the first line of
 * `PIPELINE-STATUS.md`, like the other artifact rules.
 */
import { basename, dirname, resolve } from "node:path";
import { callerPath } from "./caller-path.ts";
import { DEFAULT_HOST_FILE, parseHostFile } from "./domain/blind-artifact.ts";
import type { FolderRuleContext } from "./folder-venue-rule.ts";
import type { Files } from "./ports/files.ts";
import { rulePageUrl, type Finding } from "./venue-rules.ts";

/** The file the rule reports on: one per paper folder. */
const STATUS_FILE = "PIPELINE-STATUS.md";

export interface HostRuleDeps {
  readonly files: Files;
}

/** The rule's findings for the paper folder `dir`: none, or why its host file cannot be read. Never throws. */
export function hostFileFindings(
  dir: string,
  deps: HostRuleDeps,
): readonly Finding[] {
  const bytes = deps.files.readBytes(
    callerPath(resolve(dir, DEFAULT_HOST_FILE)),
  );
  if (bytes === null) return [];
  const f = parseHostFile(new TextDecoder().decode(bytes));
  return f.ok
    ? []
    : [
        {
          messageId: "badHostFile",
          data: { path: DEFAULT_HOST_FILE, why: f.error },
        },
      ];
}

const META = {
  type: "problem",
  docs: {
    description:
      "the host file paperlint artifact upload keeps (submission/artifact-host.json) is one it can read",
    url: rulePageUrl("artifact/host-file"),
  },
  schema: [],
  messages: {
    badHostFile:
      "the host file {{path}} cannot be read: {{why}} — `paperlint artifact upload` writes it and refuses to upload until it reads; correct the hand edit (its fields: docs/artifact-upload.md)",
  },
} as const;

/** The rule, as a rule of the `artifact` plugin. */
export function hostFileRule(deps: HostRuleDeps): {
  readonly meta: typeof META;
  create(c: FolderRuleContext): { root?: () => void };
} {
  return {
    meta: META,
    create(context) {
      if (basename(context.filename) !== STATUS_FILE) return {};
      return {
        root() {
          const at = context.sourceCode.getLocFromIndex(0);
          hostFileFindings(dirname(context.filename), deps).forEach((f) => {
            context.report({ loc: { start: at, end: at }, ...f });
          });
        },
      };
    },
  };
}
