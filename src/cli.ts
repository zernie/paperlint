#!/usr/bin/env node
/**
 * `paperlint lint [paths…]` — run every rule over the corpus of papers.
 *
 * 🔴 WHY THIS UTILITY EXISTS. Before it, "installation" meant: install the package AND WRITE BY
 * HAND sixty lines of ESLint flat config, listing ten rules, three languages and four `files`
 * blocks. That is, the tool dumped its own implementation onto the user: to count the bytes of a
 * pdf you first had to learn what `language: "tex/latex"` is. The rules still run under ESLint —
 * but that is INTERNAL machinery, and you no longer need to know it in order to run them.
 *
 * Two entry points into the tool, and both are whole now:
 *     npx paperlint lint                ← here
 *     uses: ./node_modules/paperlint    ← action.yml, after `npm ci`
 *
 * ⚠️ THE BOUNDARY THIS UTILITY HAS NO RIGHT TO ERASE: the consumer's data stays with the consumer.
 * Where the papers are and the project's own rule blocks — that is about ONE corpus, so it lives in
 * the consumer's own `paperlint.json`, at the project root and in each paper.
 *
 * 🔴 WHY THE COMMAND IS CALLED `lint` AND NOT `check`. It does exactly what everyone else calls by
 * that word: reads files, changes nothing, prints findings, exits non-zero. `check` is taken in the
 * ecosystem by another meaning — `cargo check`, `tsc --noEmit`, `npm run check` — it means "build,
 * but do not emit the artifact", that is, half of a BUILD. A package whose paper build comes first
 * has no right to occupy that word with a linter. `check` stays as an alias and prints what
 * replaced it: silently breaking someone else's workflow is worse than asking them to fix a line.
 */
import { ESLint, type Linter } from "eslint";
import {
  readFileSync,
  readdirSync,
  existsSync,
  realpathSync,
  statSync,
} from "node:fs";
import { absolutePath } from "./domain/paths.ts";
import { isOk } from "./domain/result.ts";
import { stripVTControlCharacters } from "node:util";
import { fileURLToPath } from "node:url";
import { join, dirname, resolve, relative, basename, sep } from "node:path";
import json from "@eslint/json";
import markdown from "@eslint/markdown";
import { z } from "zod";
// Types come from consumer.d.mts beside it.
import { isMain } from "../skills/paper-pipeline/scripts/consumer.mjs";
import { presetsDir } from "./package-dirs.ts";
export { isMain };
import type { Args, PaperlintConfig, ConfigRead } from "./types.ts";
import {
  checkStructure,
  formatStructure,
  asEslintResults,
} from "./structure.ts";
import { buildPapers, papersIn, anyFailed, remedyFor, MAIN } from "./build.ts";
import {
  FRAGMENT_FILES,
  includeBlocks,
  paperBodies,
  type PaperBody,
} from "./paper-includes.ts";
import { hasAtLeast } from "remeda";
import { refusalOf } from "./unowned-file.ts";
import { ruleTimes, timingLines } from "./lint-timing.ts";
import { prepareEngine } from "./build-engine.ts";
import { cacheRoot, cachedTree, runToolchain } from "./toolchain.ts";
import { banalInstaller, parseBanalSettings } from "./adapters/banal/index.ts";
import { bibReader } from "./adapters/bibtex/index.ts";
import { curlDownload } from "./adapters/curl/index.ts";
import { latexReader } from "./adapters/latex/index.ts";
import {
  hostDirs,
  nodeAdapters,
  nodeFiles,
  nodeListDir,
  nodeListTree,
  nodeCopyFile,
  nodeMoveFile,
} from "./adapters/node/index.ts";
import { probeVideo } from "./adapters/mp4box/index.ts";
import { imageSize } from "./adapters/png/index.ts";
import { captions } from "./adapters/srt/index.ts";
import { TALK_RULE_LEVELS, talkRules } from "./talk-rules.ts";
import {
  ANONYMITY_RULE_LEVELS,
  anonymityRules,
  PAGE_LIMIT_RULE_LEVELS,
  pageLimitRules,
  VENUE_RULE_LEVELS,
  venueRules,
} from "./venue-rules.ts";
import {
  FORMAT_RULE_LEVELS,
  formatRules,
  CYCLE_PORT_RULE_LEVELS,
  cyclePortRules,
  TEX_VENUE_RULE_LEVELS,
  texVenueRules,
} from "./tex-venue-rules.ts";
import { claimProvenanceRule } from "./claim-provenance.ts";
import { termDefinitionRules } from "./term-definition-rules.ts";
import { registerRule } from "./register.ts";
import { registerBandRules } from "./register-bands.ts";
import { headingCaseRule } from "./heading-case.ts";
import {
  maxParagraphNumbersRule,
  maxParagraphWordsRule,
  maxSentenceWordsRule,
  maxCaptionWordsRule,
} from "./readability.ts";
import {
  paperRules,
  identityField,
  stringFields,
  type PaperSettings,
} from "./paper-settings.ts";
import { referenceRules, REFERENCE_RULE_LEVELS } from "./reference-rules.ts";
import { SOURCES_RULE_LEVELS, sourcesRules } from "./sources-rules.ts";
import { sourcesRecorder } from "./sources-record.ts";
import { sourcesCodec } from "./adapters/sources-record/index.ts";
import { texOutput } from "./adapters/tex-output/index.ts";
import { BIB_RULE_LEVELS, bibRules } from "./bib-rules.ts";
import { bibliographyReader } from "./references.ts";
import { onlineReferences } from "./adapters/references/index.ts";
import { hotcrpSite } from "./adapters/hotcrp/index.ts";
import { runSubmission, submissionSections } from "./submission.ts";
import {
  LINT_FORMAT,
  isEmptyLintSet,
  lintExitCode,
  lintResultFor,
  lintText,
  printLintResults,
  submissionLinter,
} from "./adapters/eslint/index.ts";
export { lintText } from "./adapters/eslint/index.ts";
import type { PortalKind, SupportedPortal } from "./domain/submission.ts";
import type { PortalSite } from "./ports/submission-portal.ts";
import type { CheckReferences } from "./ports/check-references.ts";
import {
  ANY_PAPER,
  corpusFiles,
  narrowToOwners,
  ownedPatterns,
  paperFiles,
  papersScope,
  rootSettingsFile,
  ruleOwners,
  scopeToOwned,
} from "./paper-files.ts";
import type { PaperScope } from "./paper-files.ts";
import { stageBlocks } from "./settled-paper.ts";
import {
  paperPreset,
  settingsProblemLine,
  presetProblemText,
  resolvePreset,
  resolveShipped,
  bareSeriesText,
  shippedPresets,
  shippedSpec,
  shippedFolderNames,
  SHIPPED_PREFIX,
  type PaperPreset,
  type Preset,
  type PresetTemplate,
} from "./presets.ts";
import type { ToolInstaller } from "./ports/tool-installer.ts";
import {
  mergeRequirements,
  declaredUnion,
  requirementsFor,
  NO_REQUIREMENTS,
  type TexRequirements,
} from "./tex-requirements.ts";
import { doctor } from "./doctor.ts";
import { installedPluginVersion } from "./plugin-offer.ts";
import {
  askOnTerminal,
  askOrDefault,
  CANCELLED_CODE,
  CANCELLED_LINE,
  init,
  processInteractivity,
} from "./init.ts";
import {
  newPaper,
  reportNewPaper,
  STATUS_FILE,
  type VenueSetting,
} from "./new-paper.ts";
// The one source for the consumer's config key lives in lib/ (the ESLint rules and the skill scripts
// import it too). It is imported compiled, from dist/, the one path that resolves the same from src/
// and from dist/ — see CONTRIBUTING.md.
import {
  CONFIG_FILE,
  PAPERS_DIR_FIELD,
  PAPER_ONLY_KEYS,
  SETTINGS_KEYS,
  findProjectRoot,
} from "#lib/paper-config";
import {
  parseRuleBlocks,
  parseRuleEntries,
  shippedRuleIds,
  unknownKeys,
  type Parsed,
  type ConfigBlock,
  type RuleBlock,
  type RuleEntry,
} from "./rules-config.ts";
export { init };
export { nextSteps } from "./init.ts";

import paperStages from "#eslint-rules/paper-stages";
import preregCoverage from "#eslint-rules/prereg-coverage";
import { CYCLE_RULE_LEVELS, cycleRules } from "./cycle-rules.ts";
import { EDITION_RULE_LEVELS, editionRules } from "./edition-rule.ts";
import { ARTIFACT_RULE_LEVELS, artifactRules } from "./artifact-rules.ts";
import { artifactUploadRules } from "./artifact-upload-rule.ts";
import { runArtifact } from "./artifact-command.ts";
import { osfHost } from "./adapters/osf/index.ts";
import { dataverseHost } from "./adapters/dataverse/index.ts";
import { zipCodec } from "./adapters/zip/index.ts";
import type { ArtifactHost } from "./ports/artifact-host.ts";
import { changesRules } from "./changes-rule.ts";
import { latexDiff, withTexBin } from "./adapters/latexdiff/index.ts";
import { runVersions } from "./versions-command.ts";
import { parseYaml } from "./adapters/yaml/index.ts";
import {
  PRIOR_REVIEWS_RULE_LEVELS,
  priorReviewsRules,
} from "./prior-reviews-rule.ts";
import {
  DRAFT_RULE_LEVELS,
  draftRules,
  submittedFrozenRules,
  VERSION_STATUS_RULE_LEVELS,
  versionLayoutRules,
} from "./version-rules.ts";
import {
  FOLDER_VENUE_RULE_LEVELS,
  folderVenueRules,
} from "./folder-venue-rule.ts";
import {
  FOLDER_LAYOUT_RULE_LEVELS,
  folderLayoutRules,
} from "./folder-layout-rule.ts";
import { folderLayoutHook } from "./folder-layout-hook.ts";
import { inCorpus, papersDirOf, papersRoots, toPaths } from "./papers-roots.ts";
import { CORPUS_RECORD_RULE_LEVELS } from "./corpus-record-rule.ts";
import { corpusJsonRules, corpusRecords } from "./corpus-json-rules.ts";
import {
  CORPUS_LAYOUT_RULE_LEVELS,
  corpusLayoutRules,
} from "./corpus-layout-rule.ts";
import { CORPORA_DIR } from "./domain/corpus-record.ts";
import { CORPUS_RECORD } from "./domain/venue-corpus.ts";
import { venueCorpusCodec } from "./adapters/venue-corpus/index.ts";
import { paperFolderOf, writtenPath } from "./domain/paper-folder.ts";
import { papersReached, type PaperTree } from "./domain/paper-dirs.ts";
import {
  NOTICE_HOOKS,
  collector,
  lintLine,
  mergeNotice,
  noticeText,
  notYetTold,
  recordTold,
  hookNotRunningText,
} from "./hooks-notice.ts";
import { unwiredHooks } from "./hooks-settings.ts";
import { RETIRED_HOOKS, retiredWired } from "./retired-hooks.ts";
import {
  linkSkills,
  locatePackage,
  unlinkedSkills,
  type LinkReport,
} from "./link-skills.ts";
import { projectInstall } from "./adapters/package-manager/index.ts";
import type { ProjectInstall } from "./ports/project-install.ts";
import { claudeCode } from "./adapters/claude-code/index.ts";
import type { ClaudeCode } from "./ports/claude-code.ts";
import {
  selfInstallStep,
  versionOf,
  type SelfInstallDeps,
} from "./self-install.ts";
import {
  lintEditedHook,
  type LintResult,
  type PaperLinter,
} from "./lint-edited-hook.ts";
import {
  submissionConfirm,
  UNREADABLE_INPUT,
  type Send,
} from "./submission-confirm-hook.ts";
import { artifactSendOf, type Upload } from "./submission-confirm-artifact.ts";
import { leafCommandsNormalized } from "vigiles/hook";
import {
  REPRO_LAYOUT_RULE_LEVELS,
  reproLayoutRules,
} from "./repro-layout-rule.ts";
import {
  STUDY_REGISTRY_RULE_LEVELS,
  studyRegistryRules,
} from "./study-registry-rule.ts";
import { studyRegistryCodec } from "./adapters/study-registry/index.ts";
import { nodeListEntries, spawnProcess } from "./adapters/node/index.ts";
import { gitHistory } from "./adapters/git/index.ts";
import {
  ORDER_RULE_LEVELS,
  outputsBeforeDecisionRules,
} from "./outputs-before-decision-rule.ts";
import { runStudies } from "./studies.ts";
import { RESULT_RULE_LEVELS, studyResultRules } from "./study-result-rule.ts";
import typography from "#eslint-rules/paper-typography";
import texBuild from "#eslint-rules/tex-build";
import reviewFrontmatter from "#eslint-rules/review-frontmatter";
import siblingFrontmatter from "#eslint-rules/sibling-frontmatter";
import pdfRules from "#eslint-rules/pdf-last-page-balance";
import { messageOf } from "./domain/text.ts";
import { editionsOf } from "./domain/edition.ts";
import { isRecord } from "./domain/record.ts";
import { ESCAPE_HATCH } from "./domain/paper-layout.ts";

/** The shipped venue presets, read from the package's venues directory — the one list. */
const SHIPPED_VENUES = (): string[] => shippedPresets(presetsDir());

const USAGE = `paperlint — machine-checkable gates for a paper kept in git

  npx paperlint init [dir]            set the project up: detect the papers directory, declare it
                                      in package.json, link the skills, wire the hooks into
                                      .claude/settings.json, offer the CI step, report what is missing
  npx paperlint new <name> [--venue <preset>] [--kind <kind>]
                                      create <papers>/<name>/ from the template; never overwrites,
                                      on an existing folder adds only the missing files, then lints it.
                                      A <name> that names a venue (aisec-2026) is refused: name the
                                      paper after the work
  npx paperlint lint [paths…]         run every rule over your papers
  npx paperlint build <paper> | --all
                                      compile paper.tex to paper.pdf: pdflatex and bibtex, rerun until
                                      the references settle. Prints the plan first; a build.sh in the
                                      paper directory is ignored (--dry-run: print the plan only).
                                      Compiles with paperlint's TeX Live, else one on PATH that has every
                                      package the venue declares; on a terminal it offers to install
                                      one, without a terminal it stops and names \`npx paperlint toolchain\`.
                                      Then checks the references online (the cited works exist, titles
                                      and authors match) into _build/references.json — never failing
                                      the build: without network it records "not checked"
  npx paperlint toolchain [--check]   install TeX Live with every package the venue presets declare
                                      into ~/.cache/paperlint/texlive (PAPERLINT_TEXLIVE_DIR overrides); a second
                                      run does nothing. --check: report what is missing, change nothing
  npx paperlint doctor                say what is actually wired — and what only LOOKS wired
  npx paperlint submission new [paper] [--abstract <file>] [--save] [--allow-lint-errors <reason>]
                                      create the paper's submission on the venue's portal: the title
                                      and abstract from the build, the authors from paperlint.json,
                                      the PDF. A DRY RUN unless --save; a save records the new id in
                                      paperlint.json. Prints the venue check first, as update does
  npx paperlint submission show [paper]
                                      the paper's submission on the venue's portal: status, title,
                                      type, topics, abstract length, the PDF the portal holds, and
                                      whether it is the local paper.pdf (sha256); flags a title,
                                      abstract or authors that are not the paper's
  npx paperlint submission update [paper] [--pdf <file>] [--abstract <file>] [--submit] [--save]
                                      [--allow-lint-errors <reason>]
                                      send the PDF (default: the paper's own), the paper's title
                                      and abstract each when the portal holds another (--abstract:
                                      that file's text instead), or "submitted". A DRY RUN unless --save: the portal checks the
                                      change and keeps nothing. First prints what the venue rules find
                                      in that exact PDF, as lint does; --save refuses a PDF the last
                                      build did not measure (exit 2)
  npx paperlint submission topics [paper]
                                      the topics the venue's portal offers, against the ones its
                                      preset records; exit 1 when they differ
  npx paperlint artifact record <zip> --url <url> [--host <name>] [--numbers <file>] [paper]
                                      write the upload record (submission/artifact-upload.json): the
                                      zip's sha256 and md5, and the numbers the paper prints now. Any
                                      host, no network; artifact/upload-current reads it
  npx paperlint artifact upload|link --to osf|dataverse [<zip>] [--node <id>] [paper] [--save]
                                      upload the zip and write the same record with the host's own
                                      hashes (dataverse, no --node: an anonymous draft first), or make
                                      the one anonymized reviewer link (dataverse). DRY RUN unless --save
  npx paperlint artifact show [paper] the record, and match yes/no against the hashes the host holds
                                      now, where its adapter reads them (osf, dataverse)
  npx paperlint versions [show|lock|migrate|approve|diff] [paper]
                                      the paper's frozen versions, one folder per attempt:
                                      versions/<cycle>/<stage>.{pdf,tex}. show (the default): each
                                      version and its state — under review, historical, camera-ready
                                      base, final — and how far paper.tex has moved. lock: record the
                                      files in versions/lock.json (submission --save does it for what
                                      it sends). migrate: move the stages: list's dated files into
                                      their cycles' folders, write the lock, drop the list.
                                      approve: freeze paper.tex as versions/<cycle>/approved.tex
                                      (the text you accept) and lock it. diff: latexdiff of the
                                      newest approved.tex against paper.tex, written to
                                      _build/diff/diff.tex, and the sentences that are gone
  npx paperlint studies new <paper-dir> "<title>" [--kind <kind>]
                                      register a study: the next id in repro/studies.json, the folder
                                      repro/<id>-<slug>/ with its README.md and plan.json (a template),
                                      the row (status designing, today's date, its plan), and the
                                      index in repro/README.md regenerated
  npx paperlint studies index <paper-dir>
                                      regenerate the index in repro/README.md from repro/studies.json
  npx paperlint studies gate <paper-dir> <id>
                                      may the study's run start? For a study decided before its run
                                      (the default mode), exit 0 only once its decision file is
                                      committed as it stands, printing the commit and date; else exit
                                      1 saying why. A runner calls it first: gate … && ./run.sh
  npx paperlint hook <name>           run an editor hook (.claude/settings.json calls this)
  npx paperlint --help

init:
  --yes, -y           ask nothing, take every default. Without a terminal on stdin AND stdout,
                      or with CI set, nothing is asked either
  --no-hooks          do not wire the hooks (the default without a human is to wire them)
  --plugin            turn on the Claude Code plugin (the skills and hooks) without asking, with
                      or without a terminal. Without a human and without this flag, init turns
                      nothing on and prints one line saying so
  --no-plugin         never ask about the plugin, never turn it on
  --paper <name>      create this paper too (without a human, the only way init creates one)

new:
  --venue <preset>    the venue preset, written as "extends" into the paper's paperlint.json:
                      a shipped one (${SHIPPED_VENUES().join(", ")}), or a path to your
                      own preset starting with ./ or ../, relative to where you run the command.
                      On a terminal without --venue, new asks; "none" leaves it unset
  --kind <kind>       the paper's kind at that venue (its page limit), e.g. short — one of the
                      preset's kinds; needs --venue
  --allow-venue-name  create the folder even though its name names a venue (a whole word such as
                      "realm" can be the work's own). Without it such a name is refused: a rejected
                      paper moves to another venue and keeps its folder

studies:
  --kind <kind>       new: measurement (the default), spike, tooling, data, artifact or salvage.
                      A study's status, result and in_paper are edited in repro/studies.json, its
                      plan in its plan.json; the rule repro/study-registered checks them
                      (docs/rules/repro/study-registered.md). A measurement's plan declares its
                      mode: decide_before_run (written by new) or exploratory;
                      repro/outputs-before-decision checks the order in git
                      (docs/design/study-modes.md)

submission:
  The venue preset declares the portal — "portal": { "kind": "hotcrp", "url": "<site>" } — and the
  paper's paperlint.json its submission there — "submission": { "id": <number> }, written by new
  — and, for new, its "authors": [{ "name", "email", "affiliation"? }]. Its "fields" answer the
  form's own fields the preset records in "submission_fields" ({ "topics": [...], "pc_conflicts":
  { "<pc email>": "<type>" }, … }); new and update send them, checked first. The token comes only from
  the environment: HOTCRP_TOKEN_HOTCRP_COM for every *.hotcrp.com site (an "All sites" token),
  HOTCRP_TOKEN_<subdomain> to override it for one site, e.g. HOTCRP_TOKEN_MSR2027; a self-hosted
  install only HOTCRP_TOKEN_<host and path>, e.g. HOTCRP_TOKEN_AIDC_SUBMIT_ACSAC_ORG for
  aidc.submit.acsac.org, never the hotcrp.com one (HotCRP: Account settings →
  Developer). A plain HOTCRP_TOKEN is not read.
  [paper]             the paper's folder; default the current directory
  --pdf <file>        the PDF to compare (show) or send (update) instead of the paper's own
  --abstract <file>   new, update: a plain-text file whose text is sent as the abstract
  --submit            update: mark the submission submitted
  --allow-lint-errors <reason>  permit reported lint errors on a submission --save
  --save              new, update: really create or change the submission. Without it, nothing
                      is saved

lint:
  npx paperlint lint [paths…] [--fix] [--config <file.json>] [--json]

  <paths…>            where your papers live, e.g. papers. Optional ONLY because the declaration
                      names it — one of the two must name the scope. There is no default
                      of ".": linting whatever happens to be in the checkout is how a green
                      report over a scope nobody chose gets produced.
  --fix               write every fix the rules offer (section signs, leading zeros, figure
                      references), then report what is left
  --config <file>     read the settings from this file instead of the discovered one
  --json              machine-readable findings on stdout, nothing else on it
  --max-warnings <n>  fail when warnings exceed n. Default -1: warnings never fail, because
                      most findings here are advisory and a gate that fails on advice gets muted

settings — paperlint.json, at two levels, one schema. Both are optional.

  paperlint.json (the project root, beside package.json) — found by walking up from the
  current directory. \`--config\` names another file of the same shape.

    {
      "papersDir": "papers",
      "rules": [ { "files": ["papers/my-paper/**"],
                   "rules": { "pdf/last-page-balance": "error" } } ]
    }

  "papersDir" defaults to "papers". "extends", "kind" and "pdf" here are defaults for every
  paper. "papersDir", "structure" and the skills' keys are allowed only here.

  <papersDir>/<paper>/paperlint.json — one paper, merged over the root file:

    { "extends": "paperlint:aisec-2026", "kind": "research", "rules": { "pdf/last-page-balance": "error" } }

  "extends" names a venue preset: paperlint:<name> (shipped: ${SHIPPED_VENUES().join(", ")})
  or ./path.jsonc, relative to the paperlint.json. npm presets are not supported yet.

  cycles and deadlines — a paper's attempts at venues, oldest first, instead of "extends",
  "kind" and "submission" (those are then the current attempt's, and refused beside "cycles"):

    { "cycles": [ { "id": "msr-2027", "venue": { "kind": "preset", "extends": "paperlint:msr-2027" },
                    "kind": "technical", "opened": "2026-10-05",
                    "deadlines": [ { "what": "submission",
                                     "observed": [ { "at": "2026-10-23 AoE", "source": "call",
                                                     "url": "<the call>", "read": "2026-10-05" } ] } ] } ] }

  A venue preset carries the portal's deadlines, read and dated; the package updates them and
  your dependency update brings them. A paper adds what the call says ("source": "call") and,
  for a deadline moved by the chairs, "override": { "at", "reason", "evidence" } — evidence a
  file in the paper folder. The override wins; otherwise the earlier reading binds. "what":
  registration (the call's abstract), submission (the full paper), resubmission, notification,
  camera-ready. A venue without a preset: "venue": { "kind": "named", "name", "url" }, every
  deadline typed from its call. Lint never reads the clock: it checks the record, not the time
  left. docs/configuration.md#the-papers-cycles

  "rules" is { "<rule>": "<severity>" } for every paper file in scope, or ESLint flat-config
  blocks (files, ignores, rules) with globs relative to that file. Order, later wins: paperlint's
  own, the venue preset's, the root file's, the paper's. Optional rules (off unless turned on):
  pdf/last-page-balance. The venue rules (pdf/fresh, pdf/profile, pdf/fonts, pdf/geometry,
  pdf/body-size, pdf/measured, format/page-limit, format/layout-override, anonymity/identity) are
  on for every paper with a venue preset; set one to "off" to skip it. The talk rules (talk/*) judge
  the finished talk files of a paper whose paperlint.json declares "talk" (docs/talk.md). An
  unknown key, in either file, is an error.
`;

/** What reads the build's record of a paper: the disk, and the schema its text is parsed with. */
const RECORD_DEPS = { files: nodeFiles, codec: sourcesCodec };

/** What reads the bibliography the last build recorded: the record, and the readers of its databases and blocks. */
const RECORDED_DEPS = { ...RECORD_DEPS, latex: latexReader, bib: bibReader };

/** What the rules over a paper.tex read with: the paper's disk and LaTeX reader, the build's record, and the shipped presets. */
const TEX_RULE_DEPS = {
  ...RECORD_DEPS,
  latex: latexReader,
  venuesDir: presetsDir(),
};

/** The register band rules, `tex/heading-case` and `tex/max-paragraph-words` (off until a project turns it on): the rules of the `tex` plugin that read a paper's words. */
const REGISTER_AND_CASE_RULES = {
  ...registerBandRules(TEX_RULE_DEPS),
  "heading-case": headingCaseRule(TEX_RULE_DEPS),
  "max-paragraph-words": maxParagraphWordsRule(TEX_RULE_DEPS),
  "max-paragraph-numbers": maxParagraphNumbersRule(TEX_RULE_DEPS),
  "max-sentence-words": maxSentenceWordsRule(TEX_RULE_DEPS),
  "max-caption-words": maxCaptionWordsRule(TEX_RULE_DEPS),
  ...termDefinitionRules(TEX_RULE_DEPS),
};

/**
 * The paper's attempts (`cycles` in paperlint.json), judged on `PIPELINE-STATUS.md`: the record itself
 * and its evidence (src/cycle-rules.ts), and that each version sent was frozen (src/version-rules.ts).
 * The `cycle` plugin's other rule, `port-done`, reads `paper.tex` (src/tex-venue-rules.ts).
 */
/** The markdown language with YAML frontmatter: what every markdown block of the config lints as. */
const MARKDOWN_WITH_FRONTMATTER = {
  language: "markdown/gfm",
  languageOptions: { frontmatter: "yaml" },
};

/** The instant a freeze or a lock records, ISO 8601 (versions/lock.json). */
const isoNow = (): string => new Date().toISOString();

const CYCLE_STATUS_RULES = {
  ...cycleRules({ files: nodeFiles, venuesDir: presetsDir() }),
  ...submittedFrozenRules({ files: nodeFiles, listDir: nodeListDir }),
};

/**
 * The `cycle` plugin's rules on `paper.tex`: the port declared done, the draft against its frozen
 * source, and the reviewers' points of the rejection before the open attempt, answered.
 */
const CYCLE_PAPER_RULES = {
  ...cyclePortRules(TEX_RULE_DEPS),
  ...draftRules(TEX_RULE_DEPS),
  ...priorReviewsRules({ ...TEX_RULE_DEPS, yaml: parseYaml }),
  ...changesRules({ ...TEX_RULE_DEPS, yaml: parseYaml }),
};
const CYCLE_PAPER_RULE_LEVELS = {
  ...CYCLE_PORT_RULE_LEVELS,
  ...DRAFT_RULE_LEVELS,
  ...PRIOR_REVIEWS_RULE_LEVELS,
};
/** The levels of the `cycle` and `versions` rules on `PIPELINE-STATUS.md`. */
const STATUS_CYCLE_RULE_LEVELS = {
  ...CYCLE_RULE_LEVELS,
  ...VERSION_STATUS_RULE_LEVELS,
};

/** The rules of the files `paper.tex` includes, each read on its own as a fragment (#144). */
const FRAGMENT_RULES = {
  "future-promise": texBuild["future-promise"],
  "heading-case": REGISTER_AND_CASE_RULES["heading-case"],
};

/** `names` of this process's environment, and nothing else of it. */
const envOf =
  (names: readonly string[]) =>
  (env: Readonly<NodeJS.ProcessEnv>): Readonly<Record<string, string>> =>
    Object.fromEntries(
      Object.entries(env).filter(
        (e): e is [string, string] =>
          names.includes(e[0]) && e[1] !== undefined,
      ),
    );

/** The environment git runs in: PATH, and HOME for its configuration. */
const gitEnv = envOf(["PATH", "HOME"]);

/** git's history, as the decide-first rule and the gate read it. */
const GIT = gitHistory(spawnProcess(), gitEnv(process.env));

/** What the two layout rules read with: the disk and its directory listings. */
const LAYOUT_RULE_DEPS = { files: nodeFiles, listDir: nodeListDir };

/** What `repro/study-registered` and `paperlint studies` read with: the layout's, and the registry's parser. */
const STUDY_RULE_DEPS = {
  ...LAYOUT_RULE_DEPS,
  entries: nodeListEntries,
  codec: studyRegistryCodec,
};

/** The `repro` plugin's rules, on every `PIPELINE-STATUS.md`: the layout of `repro/`, and its study registry. */
const REPRO_RULES = {
  ...reproLayoutRules(LAYOUT_RULE_DEPS),
  ...studyRegistryRules(STUDY_RULE_DEPS),
  ...outputsBeforeDecisionRules({ ...STUDY_RULE_DEPS, git: GIT }),
  ...studyResultRules(STUDY_RULE_DEPS),
};
const REPRO_RULE_LEVELS = {
  ...REPRO_LAYOUT_RULE_LEVELS,
  ...STUDY_REGISTRY_RULE_LEVELS,
  ...ORDER_RULE_LEVELS,
  ...RESULT_RULE_LEVELS,
};

/** Today in this machine's time zone, `YYYY-MM-DD`: the date `paperlint studies new` registers a study on. */
const today = (now = new Date()): string =>
  [
    String(now.getFullYear()),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");

/** What `artifact/upload-current` and `paperlint artifact record` read with. */
const UPLOAD_RULE_DEPS = {
  files: nodeFiles,
  codec: sourcesCodec,
  latex: latexReader,
};

/**
 * The `artifact` plugin: required-files and promised on for every paper, silent for one whose
 * paperlint.json declares no `artifact`; upload-current on for no paper until its options turn it on.
 */
const ARTIFACT_PLUGIN_RULES = {
  ...artifactRules({ files: nodeFiles, listTree: nodeListTree }),
  ...artifactUploadRules(UPLOAD_RULE_DEPS),
};

/** What the talk rules read with: the disk, the shipped presets, and the three media readers. */
const TALK_RULE_DEPS = {
  files: nodeFiles,
  venuesDir: presetsDir(),
  media: { probeVideo, imageSize, captions },
  listDir: nodeListDir,
};

/**
 * A venue corpus, `<papers-root>/venues/<venue>/`, reached through its `papers.json`, linted with
 * ESLint's JSON language so `corpus/record` reports at the field (docs/design/venue-corpus.md,
 * decision 4); and the root `paperlint.json`, where `corpus/allowed-files-only` reports a corpus that
 * has no `papers.json`. The JSON language reaches no other file: these blocks alone name it. Each
 * registers only the rules it turns on, so a consumer's `corpus/record` never reaches the root file.
 */
const corpusBlocks = (papers: PaperScope): readonly ConfigBlock[] => {
  const layout = corpusLayoutRules({
    files: nodeFiles,
    listDir: nodeListDir,
    roots: papers.kind === "papers" ? papers.roots : [],
  });
  // `corpus/licence` is registered with them and on for no corpus: `"warn"` in the root paperlint.json turns it on.
  const record = corpusJsonRules({
    entries: nodeListEntries,
    codec: venueCorpusCodec,
  });
  return [
    {
      files: corpusFiles(papers, CORPUS_RECORD),
      plugins: { json, corpus: { rules: { ...record, ...layout } } },
      language: "json/json",
      rules: { ...CORPUS_RECORD_RULE_LEVELS, ...CORPUS_LAYOUT_RULE_LEVELS },
    },
    {
      files: rootSettingsFile(papers),
      plugins: { json, corpus: { rules: layout } },
      language: "json/json",
      rules: CORPUS_LAYOUT_RULE_LEVELS,
    },
  ];
};

/** The config the user would otherwise write by hand. The data comes from `opts`, the mechanism is here. */
export function buildConfig(
  opts: PaperlintConfig = {},
  texLanguage: unknown,
  // The papers whose own files the blocks claim (`PaperScope`): any folder for the config's shape,
  // the real papers for `paperlint lint`, so a copy kept inside one is claimed by no block (#582).
  papers: PaperScope = ANY_PAPER,
): ConfigBlock[] {
  const own = (glob: string): readonly string[] => paperFiles(papers, glob);
  const paperRules = { ...typography.rules };
  // The reference rules judge `_build/references.json`, and only on `paper.tex`.
  const texPaperRules = {
    ...paperRules,
    ...referenceRules(RECORDED_DEPS),
    ...sourcesRules(RECORD_DEPS),
  };
  // The typography rules (each fixes what it reports, `--fix`), `tex/claim-provenance`,
  // `tex/register` and the register bands are registered here and on for no file: they flag the
  // writing, not what the venue decides, so they are in the opt-in set `paperlint:writing`
  // (src/rule-sets.ts).
  const md = MARKDOWN_WITH_FRONTMATTER;

  const cfg: ConfigBlock[] = [
    // 🔴 THE PROJECT'S PAPER TEMPLATE IS NOT A PAPER. `paperlint new` reads `<papers>/.template/`, and
    // its files carry every marker a paper does. Flat config does NOT ignore dot-directories by
    // default (only `node_modules/` and `.git/`), so without this block `paperlint lint` would lint the
    // template as a paper — and a richer template with placeholder stages would fail the run.
    // The same for a paper's `extra/`: the layout promises it is never judged, and an archived
    // snapshot there carries a paper's markers too, so its folder read as a paper root with strays.
    { ignores: ["**/.template/", `**/${ESCAPE_HATCH}/`] },
    // The `pdf` plugin is registered for EVERY file. A consumer's block (`rules`, appended below)
    // may name its rules for a glob that also matches markdown files; with the plugin defined only
    // beside `paper.tex`, ESLint would refuse those files with "could not find plugin". Every rule
    // in it acts on `paper.tex` only. `last-page-balance` is on for no file (optional); the venue
    // rules are on for every `paper.tex`, in the block below.
    {
      plugins: {
        pdf: {
          rules: {
            ...pdfRules.rules,
            ...venueRules({ files: nodeFiles, venuesDir: presetsDir() }),
          },
        },
        anonymity: {
          rules: anonymityRules({ files: nodeFiles, venuesDir: presetsDir() }),
        },
      },
    },
    {
      files: own("PIPELINE-STATUS.md"),
      // Every paper folder has one: the rules about the folder itself (its stages, its frozen
      // sources, its name) are judged here, once per paper.
      plugins: {
        markdown,
        paper: {
          rules: {
            ...paperStages.rules,
            ...folderVenueRules({ files: nodeFiles, venuesDir: presetsDir() }),
            ...editionRules({
              files: nodeFiles,
              venuesDir: presetsDir(),
              now: isoNow,
            }),
            ...folderLayoutRules(LAYOUT_RULE_DEPS),
          },
        },
        repro: { rules: REPRO_RULES },
        artifact: { rules: ARTIFACT_PLUGIN_RULES },
        // Registered, on for no paper: `"study/declare-sample": "error"` in paperlint.json turns it on.
        study: { rules: preregCoverage.rules },
        cycle: { rules: CYCLE_STATUS_RULES },
        versions: { rules: versionLayoutRules(LAYOUT_RULE_DEPS) },
      },
      ...md,
      rules: {
        "paper/stages": "error",
        "paper/source": "error",
        ...FOLDER_VENUE_RULE_LEVELS,
        ...EDITION_RULE_LEVELS,
        ...ARTIFACT_RULE_LEVELS,
        ...FOLDER_LAYOUT_RULE_LEVELS,
        ...REPRO_RULE_LEVELS,
        ...STATUS_CYCLE_RULE_LEVELS,
      },
    },
    ...corpusBlocks(papers),
    {
      files: own("reviews/*.md"),
      plugins: { markdown, review: reviewFrontmatter },
      ...md,
      // A review's frontmatter is a record, validated by paperlint's JSON Schema
      // (eslint-rules/review-frontmatter.mjs).
      rules: { "review/frontmatter": "error" },
    },
    {
      // A sibling card says how much of the competing paper was read (`read:`). The cards are
      // written by this package's analyze-sibling-paper skill; its README is an index, not a card.
      files: own("siblings/*.md"),
      ignores: ["**/siblings/README.md"],
      plugins: { markdown, sibling: siblingFrontmatter },
      ...md,
      rules: { "sibling/frontmatter": "warn" },
    },
  ];

  // `.tex` only if the language loaded: it pulls in the LaTeX parser, and dying because of it on a
  // corpus without a single `.tex` would be refusing to work where work is possible.
  if (texLanguage)
    cfg.push({
      files: own("paper.tex"),
      plugins: {
        tex: {
          languages: { latex: texLanguage },
          rules: {
            ...texBuild,
            ...texVenueRules(TEX_RULE_DEPS),
            "claim-provenance": claimProvenanceRule(TEX_RULE_DEPS),
            register: registerRule(TEX_RULE_DEPS),
            ...REGISTER_AND_CASE_RULES,
          },
        },
        paper: { rules: texPaperRules },
        bib: { rules: bibRules(RECORDED_DEPS) },
        talk: { rules: talkRules(TALK_RULE_DEPS) },
        format: {
          rules: {
            ...formatRules(TEX_RULE_DEPS),
            ...pageLimitRules({ files: nodeFiles, venuesDir: presetsDir() }),
          },
        },
        cycle: { rules: CYCLE_PAPER_RULES },
      },
      language: "tex/latex",
      rules: {
        ...REFERENCE_RULE_LEVELS,
        ...SOURCES_RULE_LEVELS,
        ...BIB_RULE_LEVELS,
        "tex/future-promise": "warn",
        "tex/acm-frontmatter-override": "error",
        // Silent for a paper whose paperlint.json names no venue (src/venue-rules.ts).
        ...VENUE_RULE_LEVELS,
        ...ANONYMITY_RULE_LEVELS,
        ...TEX_VENUE_RULE_LEVELS,
        ...FORMAT_RULE_LEVELS,
        ...PAGE_LIMIT_RULE_LEVELS,
        ...CYCLE_PAPER_RULE_LEVELS,
        // Silent for a paper that declares no `talk` (src/talk-rules.ts), but talk/undeclared.
        ...TALK_RULE_LEVELS,
      },
    });
  // THE FILES A paper.tex INCLUDES FROM ITS BODY, each read on its own and reported at its own path
  // (#144). The block claims every `.tex` but `paper.tex` — yet it is left out of the scope below, so
  // it reaches only the files `paperlint lint` un-ignores by name for each paper (src/paper-includes.ts):
  // a frozen version or a macro file is never enumerated. The rules are the ones that read a file as
  // a fragment (no `document` environment: all of it is body); the whole-paper rules stay on
  // `paper.tex`, which reads its includes itself (src/tex-paper.ts).
  const fragments: readonly ConfigBlock[] = texLanguage
    ? [
        {
          files: [...FRAGMENT_FILES],
          ignores: ["**/paper.tex"],
          plugins: {
            tex: {
              languages: { latex: texLanguage },
              rules: FRAGMENT_RULES,
            },
            paper: {
              rules: {
                "section-word": typography.rules["section-word"],
                "leading-zero": typography.rules["leading-zero"],
                "figure-ref-style": typography.rules["figure-ref-style"],
              },
            },
          },
          language: "tex/latex",
          // The typography rules are registered here so the writing set reaches a body file too;
          // like on `paper.tex`, they are on only where a `rules` setting turns them on.
          rules: { "tex/future-promise": "warn" },
        },
      ]
    : [];
  // 🔴 ONLY THE FILES THESE BLOCKS CLAIM ARE LINTED (src/paper-files.ts). Without this block ESLint's
  // built-in defaults lint every .js/.mjs/.cjs under the papers directory — a paper's vendored
  // `repro/` code failed the run with 74 parse errors and not one finding on a paper file. It goes
  // FIRST: the `.template/` ignore below must come after its directory un-ignore to win.
  const owners = ruleOwners([...cfg, ...fragments]);
  cfg.unshift(scopeToOwned(ownedPatterns(cfg)));
  // The consumer's own blocks, LAST, so a later block wins — ESLint's rule. Parsed by
  // `readConfig`; each carries the settings file's directory as its `basePath`. Each is split so a
  // rule reaches only the files its plugin is registered for: `paper` is a different plugin beside
  // PIPELINE-STATUS.md than beside paper.tex, and ESLint throws on a rule its plugin lacks.
  cfg.push(
    ...fragments,
    ...(opts.rules ?? []).flatMap((b) => narrowToOwners(b, owners, papers)),
  );
  // With no paper to claim, an own block's `files` is empty, and ESLint refuses an empty `files`: the
  // block goes, and nothing is linted, which the run then says (#582).
  return cfg.filter((b) => b.files === undefined || b.files.length > 0);
}

/**
 * paperlint's blocks as ESLint's config type — the one place the two meet. ESLint types a plugin's
 * rule as one that runs on ANY language; paperlint's run on the language they were written for, so
 * no static proof that a block fits exists (`ConfigBlock`, rules-config.ts). ESLint checks every block
 * when it loads the config and throws on one it cannot use; what is left to check here is that each
 * is an object.
 */
const isEslintBlock = (b: unknown): b is Linter.Config =>
  typeof b === "object" && b !== null;

export function eslintConfig(blocks: readonly ConfigBlock[]): Linter.Config[] {
  const loose: readonly unknown[] = blocks;
  return loose.filter(isEslintBlock);
}

/**
 * The rule ids a consumer may name in `rules`: every rule paperlint's own config defines, read off that
 * config rather than listed again. `@eslint/markdown` and `@eslint/json` are a dependency's plugins,
 * not paperlint's.
 */
export const SHIPPED_RULES: ReadonlySet<string> = shippedRuleIds(
  buildConfig({}, { sentinel: "tex language" }),
  [markdown, json],
);

/** A plugin as `rulePlugins` gives it: its rules, and for `tex` the LaTeX language when given. */
export interface RulePlugin {
  readonly rules?: Readonly<Record<string, unknown>>;
  readonly languages?: Readonly<Record<string, unknown>>;
}

/**
 * Every plugin paperlint's config registers, ONE object per name, read off that config. In it one
 * name is bound to different objects in different blocks (`paper` beside `PIPELINE-STATUS.md` is
 * not `paper` beside `paper.tex`); here their rules are merged, so a config that lints any paper
 * file knows every rule id. `@eslint/markdown` and `@eslint/json` are a dependency's plugins and are left out. The LaTeX
 * language rides on `tex` when `texLanguage` is given, and that is how a consumer registers it: a
 * second `tex` plugin of its own is refused by ESLint ("Cannot redefine plugin "tex"", measured
 * with and without the language here). Without it, `tex` carries rules only.
 */
export function rulePlugins(texLanguage?: unknown): Record<string, RulePlugin> {
  const out: Record<string, { rules: Record<string, unknown> }> = {};
  for (const block of buildConfig({}, texLanguage ?? { sentinel: "tex" }))
    for (const [name, plugin] of Object.entries(block.plugins ?? {}))
      if (plugin !== markdown && plugin !== json)
        out[name] = { rules: { ...out[name]?.rules, ...plugin.rules } };
  if (out["tex"] && texLanguage !== undefined)
    return {
      ...out,
      tex: { ...out["tex"], languages: { latex: texLanguage } },
    };
  return out;
}

/**
 * A flat-config fragment for a consumer's OWN ESLint run over paper files (#104): every rule
 * paperlint ships, registered and turned off. Without it a `% eslint-disable-next-line
 * paper/leading-zero -- why` — the documented escape hatch — fails that run with "Definition for
 * rule 'paper/leading-zero' was not found". Off, because `paperlint lint` is where they run.
 *
 * The second block is not optional, and it is measured: a directive naming a rule that is off
 * suppresses nothing, so ESLint reports it as an unused directive (a warning by default, an error
 * under `reportUnusedDisableDirectives: "error"`). On the files paperlint lints that report is
 * switched off in THIS run — `paperlint lint` still reports a directive that silences nothing.
 */
export function rulesOff(texLanguage?: unknown): Linter.Config[] {
  return eslintConfig([
    {
      name: "paperlint/rules-off",
      plugins: rulePlugins(texLanguage),
      rules: Object.fromEntries([...SHIPPED_RULES].map((id) => [id, "off"])),
    },
    {
      name: "paperlint/rules-off/directives",
      files: PAPER_FILE_PATTERNS,
      linterOptions: { reportUnusedDisableDirectives: "off" },
    },
  ]);
}

/** Whether a rule entry (`"error"`, `2`, `["warn", {…}]`) turns the rule on. */
const isOn = (entry: unknown): boolean => {
  const sev: unknown = Array.isArray(entry) ? entry[0] : entry;
  return sev !== undefined && sev !== "off" && sev !== 0;
};

/**
 * Rules paperlint ships and turns on for no file itself — the ones a consumer opts into with `rules`.
 * Derived: every shipped rule that no block of paperlint's own config names.
 */
export const OPTIONAL_RULES: ReadonlySet<string> = new Set(
  [...SHIPPED_RULES].filter(
    (id) =>
      !buildConfig({}, { sentinel: "tex language" }).some((b) =>
        isOn(b.rules?.[id]),
      ),
  ),
);

/**
 * 🔴 AN OPTIONAL RULE THAT IS ON AND REACHES NO PAPER IS A GREEN ZERO. A `files` glob that matches
 * nothing — a typo, a path relative to the wrong directory — leaves the rule never invoked, and a
 * rule that never runs reports exactly like a rule that passed. So for every optional rule the
 * consumer turned on, some paper's `paper.tex` or `PIPELINE-STATUS.md` must actually have it enabled; the ones none has are
 * returned, for the caller to refuse.
 *
 * `files` is every `paper.tex` the guard may count: the ones this run linted AND every paper of the
 * project. Judged against the run alone, `paperlint lint papers/c` failed on a block written for
 * papers a and b (#103) — a block that reaches a paper outside this run is not dead. A glob that
 * reaches no paper of the project at all still fails, from a subset as from the whole.
 *
 * A paper's rules reach it through its `PIPELINE-STATUS.md` too, and the typography rules through
 * every body file handed to ESLint (`bodyFiles`): a block whose `files` name only `sections/*.tex`
 * runs there, and was refused as reaching nothing until those files were probed as well. They are
 * the files read from each paper's record BEFORE the run (`bodyFilesOf`), never read again after
 * it: `--fix` rewrites a body file, the record no longer matches it, and a second read found no
 * body files and refused a run whose rule had just fixed one.
 */
/** The body files `bodies` handed to ESLint, for the paper whose `paper.tex` is `main`. */
const bodyFilesOf =
  (bodies: readonly PaperBody[]) =>
  (main: string): readonly string[] =>
    bodies
      .filter((b) => resolve(b.main) === resolve(main))
      .flatMap((b) => b.files);

/** What `calculateConfigForFile` answers, read for its rules: undefined for a file outside ESLint's cwd or scope. */
const ComputedConfig = z
  .object({ rules: z.record(z.string(), z.unknown()).optional() })
  .optional();

export async function silentOptionalRules(
  eslint: Pick<ESLint, "calculateConfigForFile">,
  files: readonly string[],
  opts: PaperlintConfig,
  bodyFiles: (main: string) => readonly string[] = () => [],
): Promise<string[]> {
  const turnedOn = new Set(
    (opts.rules ?? []).flatMap((b) =>
      Object.entries(b.rules)
        .filter(([id, e]) => OPTIONAL_RULES.has(id) && isOn(e))
        .map(([id]) => id),
    ),
  );
  const reached = new Set<string>();
  // A paper's rules reach it through `paper.tex`, the `PIPELINE-STATUS.md` beside it, where the
  // rules about the paper folder itself run, and the body files its last build recorded.
  const probes = [
    ...new Set(files.filter((p) => basename(p) === MAIN)),
  ].flatMap((f) => [f, join(dirname(f), STATUS_FILE), ...bodyFiles(f)]);
  // A corpus rule is reached through the record it judges, not through a paper.
  for (const probe of [...probes, ...corpusRecords(files)]) {
    // Undefined for a file outside ESLint's cwd or scope: it reaches nothing.
    const cfg = ComputedConfig.parse(
      await eslint.calculateConfigForFile(probe),
    );
    // Reached is "some block names the rule for this paper", on OR off: a paper that turns off what
    // its venue preset turned on is the documented way out, and reads the same as a glob that missed
    // only if "off" is counted as "not there" — which refused every such paper.
    for (const id of turnedOn)
      if (cfg?.rules?.[id] !== undefined) reached.add(id);
  }
  return [...turnedOn].filter((id) => !reached.has(id));
}

/** The disk as the paper-reach rule sees it (`src/domain/paper-dirs.ts`). */
const PAPER_TREE: PaperTree = {
  ...nodeFiles,
  subfolders: (dir) => {
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter(
          (e) =>
            e.isDirectory() &&
            !e.name.startsWith(".") &&
            e.name !== "node_modules" &&
            e.name !== ESCAPE_HATCH,
        )
        .map((e) => join(dir, e.name));
    } catch {
      return [];
    }
  },
};

/**
 * The papers `paths` reach: a file counts as the folder it sits in (#582). A folder in a venue corpus
 * of `roots` is none of them (#215): a `paper.tex` kept there is an accepted paper's source.
 */
const paperDirs = (
  paths: readonly string[],
  roots: readonly string[],
): readonly string[] =>
  papersReached(
    paths.map((p) =>
      resolve(existsSync(p) && statSync(p).isFile() ? dirname(p) : p),
    ),
    PAPER_TREE,
  ).filter((d) => !inCorpus(d, roots));

/**
 * Every linted paper's rules, as ESLint blocks scoped to that paper, in two groups: what its venue
 * preset turns on, and what its own `paperlint.json` says. The caller puts the root's blocks between
 * them. A file that does not parse, or names a rule paperlint does not ship, stops the run with one
 * line naming the file — the same strictness as the root's own `rules`.
 */
export function paperRuleBlocks(
  paths: readonly string[],
  roots: readonly string[],
): Parsed<PaperBlocks> {
  const each = paperDirs(paths, roots).map((dir): Parsed<PaperBlocks> => {
    const p = paperPreset(dir, PRESET_DEPS);
    return p.kind === "settings-problem"
      ? { ok: false, error: settingsProblemLine(dir, p.problem) }
      : rulesOfPaper(dir, p);
  });
  const failed = each.find((r) => !r.ok);
  if (failed !== undefined) return failed;
  const all = each.filter(isOk).map((r) => r.value);
  return {
    ok: true,
    value: {
      preset: all.flatMap((b) => b.preset),
      stage: all.flatMap((b) => b.stage),
      own: all.flatMap((b) => b.own),
    },
  };
}

/** One paper's blocks, in the order `lint` applies them around the root's (most general first). */
interface PaperBlocks {
  readonly preset: readonly RuleBlock[];
  readonly stage: readonly RuleBlock[];
  readonly own: readonly RuleBlock[];
}

/**
 * One paper's blocks: its preset chain's `rules`, the blocks its stage adds, and its own — either `{ id: severity }` over the
 * paper's files, or ESLint blocks with globs relative to the paper. A preset that does not resolve
 * contributes nothing here; `pdf/profile` reports it on the paper.
 */
function rulesOfPaper(
  dir: string,
  p: Exclude<PaperPreset, { kind: "settings-problem" }>,
): Parsed<PaperBlocks> {
  const { settings } = p;
  const fromPreset =
    p.kind === "resolved"
      ? parseRuleEntries(
          p.preset.rules,
          `the venue preset ${p.preset.chain.join(" → ")} → "rules"`,
          SHIPPED_RULES,
        )
      : { ok: true as const, value: {} };
  if (!fromPreset.ok) return fromPreset;
  const own =
    settings === null
      ? { ok: true as const, value: [] }
      : Array.isArray(settings.rules)
        ? parseRuleBlocks(
            settings.rules,
            join(dir, CONFIG_FILE),
            SHIPPED_RULES,
            dir,
          )
        : ownRules(dir, settings);
  if (!own.ok) return own;
  // No `files`: `narrowToOwners` scopes the block to what paperlint lints under `dir`, exceptions
  // included. A copy of the globs here is how the siblings index got parsed as JavaScript (#101).
  const scoped = (rules: Record<string, RuleEntry>): RuleBlock[] =>
    Object.keys(rules).length ? [{ basePath: dir, rules }] : [];
  return {
    ok: true,
    value: {
      preset: scoped(fromPreset.value),
      stage: [
        ...stageBlocks(dir, settings?.cycles ?? null, nodeFiles, SHIPPED_RULES),
      ],
      own: [...own.value],
    },
  };
}

/** A paper's `{ id: severity }` rules, as one block over the paper's files (narrowed later, #101). */
function ownRules(
  dir: string,
  settings: PaperSettings,
): Parsed<readonly RuleBlock[]> {
  const own = paperRules(dir, settings, SHIPPED_RULES);
  if (!own.ok) return own;
  return {
    ok: true,
    value: own.value ? [{ basePath: dir, rules: own.value }] : [],
  };
}

/**
 * The globs paperlint's own blocks claim, fragments included (the directive block below needs them);
 * the refusal message leaves the fragment glob out, since it reaches only a built paper's body
 * files. Which files a block reaches is decided by
 * `narrowToOwners` from `ownedScopes` (src/paper-files.ts), where each glob keeps its exceptions.
 */
const PAPER_FILE_PATTERNS: string[] = ownedPatterns(
  buildConfig({}, { sentinel: "tex language" }),
);

/** `structure` as `checkStructure` reads it: off, or lists of file names over the defaults. */
const Names = z.array(z.string()).exactOptional();
const Structure = z
  .union([
    z.literal(false),
    z.object({
      markers: Names,
      require: Names,
      requireOneOf: z.array(z.array(z.string())).exactOptional(),
      ignore: Names,
    }),
  ])
  .optional();

/**
 * The root `paperlint.json` after the boundary: an unknown key is refused by name, the paper
 * defaults (`extends`, `kind`, `pdf`) are checked the way a paper's own are, and `rules` becomes
 * parsed config blocks. Nothing after this sees the raw object.
 */
export function parseSettings(
  json: unknown,
  where: string,
  baseDir: string,
): Parsed<PaperlintConfig> {
  if (!isRecord(json))
    return { ok: false, error: `${where}: must be a JSON object` };
  const raw = json;
  const unknown = unknownKeys(raw);
  if (unknown.length > 0)
    return {
      ok: false,
      error:
        `${where}: unknown key${unknown.length > 1 ? "s" : ""} ${unknown.map((k) => `"${k}"`).join(", ")} — ` +
        `a typo would otherwise read as "not set". Known keys: ${Object.keys(SETTINGS_KEYS).join(", ")}`,
    };
  const paperOnly = PAPER_ONLY_KEYS.find((k) => k in raw);
  if (paperOnly !== undefined)
    return {
      ok: false,
      error: `${where}: "${paperOnly}" is a paper's setting — set it in that paper's ${CONFIG_FILE}`,
    };
  const defaults = stringFields(raw);
  if (!defaults.ok) return { ok: false, error: `${where}: ${defaults.error}` };
  const identity = identityField(raw);
  if (!identity.ok) return { ok: false, error: `${where}: ${identity.error}` };
  const structure = Structure.safeParse(raw["structure"]);
  if (!structure.success)
    return {
      ok: false,
      error: `${where}: "structure" must be false, or an object whose markers, require and ignore are lists of file names and requireOneOf a list of such lists`,
    };
  const rules = parseRuleBlocks(raw["rules"], where, SHIPPED_RULES, baseDir);
  if (!rules.ok) return rules;
  return {
    ok: true,
    value: {
      papersDir: raw[PAPERS_DIR_FIELD],
      structure: structure.data,
      rules: rules.value,
    },
  };
}

/**
 * The directory ESLint runs from. ESLint ignores every file outside it (#48), and the consumer's
 * `rules` globs are written relative to the config's directory. So: the deepest directory holding
 * the config's directory and every path. With the
 * papers inside the config's directory, that is the config's directory itself.
 */
const lintRoot = (home: string, paths: readonly string[]): string =>
  commonDir([home, ...paths]);

/** A path as the reader typed it: relative to where the command runs, or whole when it IS there. */
const shown = (cwd: string, p: string): string => relative(cwd, p) || p;

/** The longest shared leading run of path segments. */
const commonDir = (paths: readonly string[]): string => {
  const [first = [], ...rest] = paths.map((p) => p.split(sep));
  const end = first.findIndex((part, i) =>
    rest.some((other) => other[i] !== part),
  );
  return first.slice(0, end === -1 ? undefined : end).join(sep) || sep;
};

export function parseArgs(argv: readonly string[]): Args {
  // `--help` is parsed BEFORE argv[0] becomes the command: otherwise `paperlint --help` answers
  // "unknown command `--help`" — caught by the very first run of the utility.
  const out: Args = {
    cmd: null,
    paths: [],
    config: null,
    json: false,
    fix: false,
    all: false,
    dryRun: false,
    check: false,
    yes: false,
    noHooks: false,
    plugin: false,
    noPlugin: false,
    allowVenueName: false,
    paper: null,
    venue: null,
    kind: null,
    pdf: null,
    abstract: null,
    submit: false,
    save: false,
    url: null,
    host: null,
    to: null,
    node: null,
    numbers: null,
    hooksMode: null,
    // -1 = warnings NEVER fail the run. In this set most findings are advisory by design, and a
    // gate that fails on advice gets muted entirely.
    maxWarnings: -1,
  };
  // Consumed from the front: a value flag takes the next argument by shifting it off.
  const rest = [...argv];
  const first = rest[0];
  if (first && !first.startsWith("-")) {
    out.cmd = first;
    rest.shift();
  }

  // 🔴 A FLAG WHOSE VALUE WAS TAKEN AWAY IS A REFUSAL, NOT A DEFAULT. The compiler found this
  // during the move to TypeScript: the value past the last argument is `undefined`, and
  // `paperlint lint --config` (the value forgotten, or eaten by a substitution in CI) silently turned
  // into "no config given" — that is, it went to auto-discovery and linted against SOMEONE ELSE'S
  // file, saying nothing. The failure is one-sided and toward silence, so it is cured by
  // behaviour, not by a type cast.
  const valueFor = (flag: string): string | undefined => {
    const v = rest.shift();
    if (v === undefined) out.missingValue = flag;
    return v;
  };

  for (let arg = rest.shift(); arg !== undefined; arg = rest.shift()) {
    // `--flag=value` is `--flag value` for every flag that takes a value: the CI action writes
    // `--max-warnings="$N"`, and that form used to fall through to the list of paths.
    const eq = arg.indexOf("=");
    const inline =
      arg.startsWith("--") && eq > 0 && VALUE_FLAGS.has(arg.slice(0, eq))
        ? arg.slice(eq + 1)
        : undefined;
    const a = inline === undefined ? arg : arg.slice(0, eq);
    const take = (): string | undefined => {
      if (inline === undefined) return valueFor(a);
      if (inline === "") out.missingValue = a;
      return inline === "" ? undefined : inline;
    };
    const on = SWITCHES.get(a);
    if (on !== undefined) out[on] = true;
    else if (a.startsWith("--hooks="))
      out.hooksMode = a.slice("--hooks=".length);
    else if (STRING_FLAGS.has(a)) {
      const field = STRING_FLAGS.get(a);
      if (field !== undefined) out[field] = take() ?? null;
    }
    // `--options` was the first spelling and is kept working. It named the wrong thing — every
    // other tool in the stack calls this file its config — but a flag in someone's CI is not
    // ours to break.
    else if (a === "--config" || a === "--options") out.config = take() ?? null;
    else if (a === "--max-warnings") {
      const v = take();
      if (v !== undefined) out.maxWarnings = Number(v);
    } else if (a === "--help" || a === "-h") out.help = true;
    // An unknown flag is refused by name. Read as a path, it silently lints something else.
    else if (a.startsWith("-") && a !== "-") out.unknownFlag ??= a;
    else out.paths.push(a);
  }
  return out;
}

/** The flags that take no value: each turns one field of `Args` on. */
const SWITCHES: ReadonlyMap<
  string,
  | "json"
  | "fix"
  | "all"
  | "dryRun"
  | "check"
  | "yes"
  | "noHooks"
  | "plugin"
  | "noPlugin"
  | "allowVenueName"
  | "submit"
  | "save"
> = new Map([
  ["--json", "json"],
  ["--fix", "fix"],
  ["--all", "all"],
  ["--dry-run", "dryRun"],
  ["--check", "check"],
  ["--yes", "yes"],
  ["-y", "yes"],
  ["--no-hooks", "noHooks"],
  ["--plugin", "plugin"],
  ["--no-plugin", "noPlugin"],
  ["--allow-venue-name", "allowVenueName"],
  ["--submit", "submit"],
  ["--save", "save"],
]);

/** The flags whose value is one string field of `Args`. */
const STRING_FLAGS: ReadonlyMap<
  string,
  | "paper"
  | "venue"
  | "kind"
  | "pdf"
  | "abstract"
  | "allowLintErrors"
  | "url"
  | "host"
  | "to"
  | "node"
  | "numbers"
> = new Map([
  ["--paper", "paper"],
  ["--venue", "venue"],
  ["--kind", "kind"],
  ["--pdf", "pdf"],
  ["--abstract", "abstract"],
  ["--allow-lint-errors", "allowLintErrors"],
  ["--url", "url"],
  ["--host", "host"],
  ["--to", "to"],
  ["--node", "node"],
  ["--numbers", "numbers"],
]);

/** The flags that take a value, in either spelling: `--flag value` or `--flag=value`. */
const VALUE_FLAGS: ReadonlySet<string> = new Set([
  ...STRING_FLAGS.keys(),
  "--config",
  "--options",
  "--max-warnings",
]);

/**
 * Reading the config, ONE reader for all commands. Pulled out of `run()` the moment a second
 * command needed the same config (`build`): two copies of this block would have drifted apart on
 * the very first edit — exactly the class that already cost us the empty-set guard in two places.
 *
 * 🔴 THE CONFIG FINDS ITSELF: the project root is the nearest directory up from `cwd` with a root
 * `paperlint.json`, else with a `package.json`, else `cwd` (`findProjectRoot`). The file is
 * optional — without one every setting has its default, and papers are in `papers/`. An explicit
 * `--config` beats the discovered one: it was named out loud, and a substitution is never silent.
 *
 * @returns `{ opts, configPath, root }` on success, or `{ code }` — and then the caller exits with it.
 */
export function readConfig(
  a: Args,
  {
    log = console.log,
    err = console.error,
    cwd = process.cwd(),
  }: {
    log?: typeof console.log;
    err?: typeof console.error;
    cwd?: string;
  } = {},
): ConfigRead {
  if (a.config && !existsSync(resolve(cwd, a.config))) {
    err(`config file not found: ${a.config}`);
    return { code: 2 };
  }
  const root = a.config
    ? dirname(resolve(cwd, a.config))
    : findProjectRoot(cwd);
  const found = a.config ? resolve(cwd, a.config) : join(root, CONFIG_FILE);
  const configPath = existsSync(found) ? found : null;
  if (configPath === null) return { opts: {}, configPath, root };

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (e) {
    err(`${configPath} is not valid JSON: ${messageOf(e)}`);
    return { code: 2 };
  }
  // The discovered config is NAMED out loud. Otherwise a run from someone else's directory picks
  // up someone else's file and does not say so — and its settings then look like findings.
  //
  // 🔴 IN `--json` MODE — TO stderr. Machine output must be ONE parsable document: a line before
  // the array breaks any `| jq`, and it breaks it for the consumer, not for us.
  const shownPath = shown(cwd, configPath);
  (a.json ? err : log)(`config: ${shownPath}`);
  const settings = parseSettings(parsed, shownPath, root);
  if (!settings.ok) {
    err(settings.error);
    return { code: 2 };
  }
  return { opts: settings.value, configPath, root };
}

/** The error for a papers directory that is missing or holds no paper. */
export const noPapersMessage = (dir: string): string =>
  `no papers in ${dir}/ — create one with \`npx paperlint new <name>\`, or set "${PAPERS_DIR_FIELD}" ` +
  `in ${CONFIG_FILE} if your papers live elsewhere`;

/** What an in-process hook is handed: the payload, and where its output and complaints go. */
interface HookIo {
  readonly err: typeof console.error;
  readonly stdin: () => string;
  readonly out: (text: string) => void;
}

/**
 * Hooks that run inside this process instead of as a vigiles program, each because it must call the
 * package's own code (`src/folder-layout-hook.ts` says why for its one). Each exits 0; a gate
 * refuses through its JSON, and an advisory hook that fails says so on stderr.
 *
 * TODO(zernie/vigiles#472, zernie/paperlint#650): this table is a workaround, not a pattern. It
 * exists because a vigiles hook program may import only `vigiles/hook`, so a hook that needs this
 * package's code was routed around the runtime: it gets no capability check, no state and no
 * throttle, and the package ends up with two ways to run a hook. Do NOT add an entry and do not
 * grow one. A hook that needs the package's code waits for vigiles#472 (a hook may declare a module
 * of its own package); then every entry here moves to `hooks/<name>.hook.mjs` and the table is
 * deleted (#650). `src/in-process-hooks.test.ts` fails when a name is added.
 */
const IN_PROCESS_HOOKS: Readonly<
  Record<string, (io: HookIo) => number | Promise<number>>
> = {
  // Never in the way: whatever throws is one stderr line and exit 0 (src/lint-edited-hook.ts).
  "lint-edited": ({ err, stdin, out }) =>
    lintEditedHook(
      stdin,
      {
        files: nodeFiles,
        linter: editLinter(loadLatexLanguage),
        shellLeaves: leafCommandsNormalized,
      },
      { out, err },
    ),
  "paper-folder-layout": ({ err, stdin, out }) => {
    try {
      const said = folderLayoutHook(JSON.parse(stdin()), {
        files: nodeFiles,
        listDir: nodeListDir,
      });
      if (said !== null) out(`${JSON.stringify(said)}\n`);
    } catch (e) {
      err(
        `paperlint: the paper-folder-layout hook did not run: ${messageOf(e)}`,
      );
    }
    return 0;
  },
  // Never advisory-silent: an input it cannot read is refused, not let through.
  "submission-confirm": ({ stdin, out }) => {
    const said = (() => {
      try {
        return submissionConfirm(stdin(), {
          ...PRESET_DEPS,
          portalHosts,
          shellLeaves: leafCommandsNormalized,
          readSend: submissionSend,
          readUpload: uploadSend,
          zip: zipCodec,
          lintPaper: lintSubmissionPaper,
        });
      } catch {
        return UNREADABLE_INPUT;
      }
    })();
    const write = (result: Awaited<typeof said>) => {
      if (result !== null) out(`${JSON.stringify(result)}\n`);
      return 0;
    };
    return said instanceof Promise ? said.then(write) : write(said);
  },
};

/** The names in `IN_PROCESS_HOOKS`, for the test that keeps the list from growing. */
export const IN_PROCESS_HOOK_NAMES: readonly string[] =
  Object.keys(IN_PROCESS_HOOKS);

/**
 * The words after `submission` read by this CLI's own parser, as the command reads them: the paper
 * and `--pdf` a send names, null for their defaults — or null when the words would not run cleanly
 * (a flag missing its value, an unknown flag, a stray operand), so `submission-confirm` says it
 * cannot tell rather than guess.
 */
export function submissionSend(words: readonly string[]): Send | null {
  const a = parseArgs(["submission", ...words]);
  const clean =
    a.missingValue === undefined &&
    a.unknownFlag === undefined &&
    a.paths.length <= 2;
  return clean
    ? {
        paper: a.paths[1] ?? null,
        pdf: a.pdf,
        action:
          a.paths[0] === "new" ? "create" : a.submit ? "submit" : "update",
        allowLintErrors: a.allowLintErrors?.trim(),
      }
    : null;
}

const lintSubmissionPaper = submissionLinter(
  async (paperDir, cwd, accept) => {
    const stderr = collector();
    await run(["lint", paperDir], {
      cwd,
      log: () => {},
      err: (line: string) => {
        stderr.write(`${line}\n`);
      },
      onLintResults: (results, structure) => {
        accept([
          ...asEslintResults(structure).map((r) => ({
            ...r,
            filePath: resolve(cwd, r.filePath),
          })),
          ...results,
        ]);
      },
    });
    return firstLine(stderr.text());
  },
  (paperDir) =>
    submissionSections(paperDir, { ...RECORD_DEPS, latex: latexReader }),
);

/**
 * The words after `artifact`, read by this CLI's own parser, for a send: an upload (the file, the
 * paper, the host, and the container: `--node`, or — on a host that makes one — its collection) or
 * a link (no file) — or null when they would not run cleanly. `--save` writes only to a container
 * named on the command line, or makes one (`artifact.ts`); the host's facts are static, no request.
 */
export function uploadSend(words: readonly string[]): Upload | null {
  const a = parseArgs(["artifact", ...words]);
  const clean = a.missingValue === undefined && a.unknownFlag === undefined;
  return artifactSendOf({ ...a, clean }, ARTIFACT_HOSTS);
}

/**
 * `paperlint hook <name>` — run an editor hook. It exists for ONE thing: so that the wiring does not
 * address the runtime from the project root.
 *
 * 🔴 WHAT IT WAS AND WHY IT BROKE. `hooks.json` called
 *     node "${CLAUDE_PROJECT_DIR}/node_modules/vigiles/dist/cli.js" hook-runtime run-program …
 * While `vigiles` was a PEER dependency this path was GUARANTEED: a peer is installed by the
 * consumer itself, into its own root. After the move to ordinary dependencies the guarantee was
 * gone, and a measurement showed it — one tarball, two managers:
 *     npm:  node_modules/vigiles/dist/cli.js   PRESENT
 *     pnpm: node_modules/vigiles/dist/cli.js   ABSENT (only paperlint in the root)
 * The cost of the failure is asymmetric: `|| exit 2` stood on PreToolUse(Bash), that is, ANY
 * command was denied, including the one you fix it with.
 *
 * WHAT IT IS NOW. The wiring calls ITS OWN bin — `paperlint` is a direct dependency,
 * so it lies in the root under any manager — and the runtime is resolved FROM THE POSITION OF THIS
 * FILE via `createRequire`. Wherever the manager laid the tree out, the resolver finds the same
 * thing an `import` from inside the package would.
 *
 * 🔴 AND `|| exit 2` IS REMOVED FROM THE SHELL. The decision to stop is a decision, and it is taken
 * here, in code. In the shell it meant "any mishap = block everything": the runtime was not found —
 * work stopped. Now a runtime that is not found complains LOUDLY and returns 0, while the hook's
 * real verdict (2 included) passes through. Silent degradation is worse than explicit degradation,
 * but blocking everything is worse than both.
 */
export function runHook(
  name: string | undefined,
  {
    err = console.error,
    stdin = defaultStdin,
    out = defaultOut,
    ...rest
  }: HookOptions = {},
): number | Promise<number> {
  const io = { ...rest, err, stdin, out };
  if (name === undefined || !NOTICE_HOOKS.includes(name))
    return runHookPlain(name, io);
  const notice = pendingNotice(io);
  return notice === null
    ? runHookPlain(name, io)
    : runHookWithNotice(name, notice, io);
}

/** `HookOptions` with the three streams resolved. */
type ResolvedHookOptions = HookOptions &
  Required<Pick<HookOptions, "err" | "stdin" | "out">>;

/** The first line of a message, for the one stderr line a failure here gets. */
const firstLine = (message: string): string => message.split("\n", 1).join("");

/** What `runHook` takes; every effect is injectable, so a test stages none of them. */
interface HookOptions {
  readonly err?: typeof console.error;
  /** The hook's payload, as Claude Code sends it on stdin. */
  readonly stdin?: () => string;
  /** Where an in-process hook's output goes: stdout, which Claude Code reads. */
  readonly out?: (text: string) => void;
  /** The project the hooks are wired in; Claude Code sets `CLAUDE_PROJECT_DIR`, else the cwd. */
  readonly projectDir?: string;
  /** The installed paperlint version the notice names. */
  readonly version?: string;
  /** What `paperlint doctor` reads to find unlinked skills; the disk by default. */
  readonly skillLinks?: (root: string) => LinkReport;
  /** Whether the Claude Code plugin is on; the disk by default. */
  readonly claude?: ClaudeCode;
}

const readSkillLinks = (root: string): LinkReport =>
  linkSkills(root, { write: false });

const defaultStdin = (): string => readFileSync(0, "utf8");
const defaultOut = (text: string): void => {
  process.stdout.write(text);
};

/** The project root the hooks are anchored to. */
const hookRoot = (io: HookOptions): string =>
  io.projectDir ?? process.env["CLAUDE_PROJECT_DIR"] ?? process.cwd();

/** This package's version, as its own manifest says. */
const packageVersion = (): string =>
  z
    .object({ version: z.string() })
    .parse(
      JSON.parse(
        readFileSync(new URL("../package.json", import.meta.url), "utf8"),
      ),
    ).version;

/**
 * What the project still owes of the hooks and skills — nothing once the Claude Code plugin is on: the
 * plugin carries both, so a project without init's links and hook entries is complete.
 */
function owed(
  root: string,
  skillLinks: (root: string) => LinkReport,
  claude: ClaudeCode,
): {
  readonly missing: readonly string[];
  readonly byHand: boolean;
  readonly skills: readonly string[];
  readonly retired: readonly string[];
} {
  if (installedPluginVersion(claude.plugin(absolutePath(root))) !== null)
    return { missing: [], byHand: false, skills: [], retired: [] };
  const { missing, byHand } = unwiredHooks(root);
  const skills = unlinkedSkills(skillLinks(root));
  return { missing, byHand, skills, retired: retiredWired(root) };
}

interface Pending {
  readonly text: string;
  readonly root: string;
  readonly version: string;
}

/**
 * The notice this hook owes the project, or null. Never throws and never speaks twice for one
 * version: whatever goes wrong here is one stderr line and the hook runs as if nothing were due.
 */
function pendingNotice(io: ResolvedHookOptions): Pending | null {
  try {
    const root = hookRoot(io);
    const { missing, byHand, skills, retired } = owed(
      root,
      io.skillLinks ?? readSkillLinks,
      io.claude ?? claudeCode(),
    );
    const version = io.version ?? packageVersion();
    return (missing.length === 0 &&
      skills.length === 0 &&
      retired.length === 0) ||
      !notYetTold(nodeFiles, root, version)
      ? null
      : {
          text: noticeText(version, missing, byHand, { skills, retired }),
          root,
          version,
        };
  } catch (e) {
    io.err(
      `paperlint: the unwired-hooks check did not run: ${firstLine(messageOf(e))}`,
    );
    return null;
  }
}

/** Whether the payload names a file inside a paper folder. */
const touchesAPaper = (payload: string): boolean => {
  try {
    const file = writtenPath(JSON.parse(payload));
    return file !== null && paperFolderOf(file, nodeFiles) !== null;
  } catch {
    return false;
  }
};

/** `paperlint lint`'s one stderr line when the project's hooks are only partly wired. Never throws. */
function hooksLine(
  root: string,
  err: typeof console.error,
  skillLinks: (root: string) => LinkReport,
  claude: ClaudeCode,
): void {
  try {
    const { missing, skills } = owed(root, skillLinks, claude);
    if (missing.length > 0 || skills.length > 0)
      err(lintLine(packageVersion(), missing, skills));
  } catch {
    // The report above is the verdict; this line is advice, and a broken settings read is not worth a second one.
  }
}

/**
 * The hook as always, with the notice added to what it printed — when its payload is about a paper's
 * file. The payload is read once and handed on; anything outside a paper, or unreadable, runs the hook
 * untouched and leaves the notice for the next edit that is about a paper.
 */
async function runHookWithNotice(
  name: string,
  notice: Pending,
  io: ResolvedHookOptions,
): Promise<number> {
  const text = ((): string | null => {
    try {
      return io.stdin();
    } catch {
      return null;
    }
  })();
  if (text === null) return runHookPlain(name, io);
  const fed = { ...io, stdin: () => text };
  if (!touchesAPaper(text)) return runHookPlain(name, fed);
  const printed = collector();
  // The one hook that carries the notice (NOTICE_HOOKS) always exits 0 (`lintEditedHook`), so Claude
  // Code reads what it printed, and the notice can ride on it.
  const code = await runHookPlain(name, { ...fed, out: printed.write });
  const said = printed.text();
  const merged = mergeNotice(said, notice.text);
  // Remembered BEFORE it is said: a state that cannot be written must not make the notice repeat on every edit.
  io.out(merged !== null && remember(notice, io) ? merged : said);
  return code;
}

/** Records that the notice was given; false, with one stderr line, when it cannot be. */
function remember(notice: Pending, io: ResolvedHookOptions): boolean {
  try {
    recordTold(nodeFiles, notice.root, notice.version);
    return true;
  } catch (e) {
    io.err(
      `paperlint: the unwired-hooks notice was not recorded: ${firstLine(messageOf(e))}`,
    );
    return false;
  }
}

function runHookPlain(
  name: string | undefined,
  { err, stdin, out }: ResolvedHookOptions,
): number | Promise<number> {
  const inProcess = IN_PROCESS_HOOKS[name ?? ""];
  if (inProcess !== undefined) return inProcess({ err, stdin, out });
  // Removed on purpose, not mistyped: an entry `init` wrote before stays until `init` runs again, and
  // it fires on every tool call; `doctor` and the notice name it, so each call is silent.
  if (RETIRED_HOOKS.includes(name ?? "")) return 0;
  err(hookNotRunningText(name, packageVersion()));
  return 1; // not 2: that denies every Bash command, the fix included (#324); not 0: nobody sees it
}

/**
 * Create one paper and lint it — shared by `paperlint new` and `paperlint init --paper`, so the two cannot
 * become two implementations. The lint runs on THAT folder, so the first thing printed after the
 * file list is its verdict rather than the old "missing PIPELINE-STATUS.md".
 */
export async function createPaperAt(
  papersRoot: string,
  name: string,
  {
    log,
    err,
    cwd,
    venue = null,
    allowVenueName = false,
  }: {
    log: typeof console.log;
    err: typeof console.error;
    cwd: string;
    /** What `--venue` chose; null writes the template's `paperlint.json` as it is. */
    venue?: VenueChoice | null;
    /** `--allow-venue-name`: a name that names a venue is created, not refused. */
    allowVenueName?: boolean;
  },
): Promise<number> {
  const result = newPaper(papersRoot, name, {
    venue,
    venues: allowVenueName ? [] : shippedFolderNames(PRESET_DEPS),
  });
  const here = (p: string): string => shown(cwd, p);
  for (const line of reportNewPaper(result, here)) log(line);
  if (!result.ok) return 2;
  const config = here(join(result.dir, CONFIG_FILE));
  if (venue === null)
    log(
      `  venue: none yet — set "extends" in ${config}, or next time: paperlint new <name> --venue <preset> (${SHIPPED_VENUES().join(", ")})`,
    );
  else if (venue.kind === null && venue.kinds.length > 0)
    log(
      `  kind: not set — \`${venue.label}\` sets a page limit per kind (${venue.kinds.join(", ")}); add "kind" to ${config}. Until then lint reports pdf/profile`,
    );
  log(``);
  return run(["lint", result.dir], { log, err, cwd });
}

/** A venue `paperlint new` will write, with what the messages need to say about it. */
export interface VenueChoice extends VenueSetting {
  /** The preset's word in messages: the venue's name (`AgenticDev`), else the file name (`my-workshop`). */
  readonly label: string;
  /** The preset's kinds; empty when it sets no page limit. */
  readonly kinds: readonly string[];
}

/**
 * `--venue` / `--kind` → the `extends` and `kind` to write into `<paperDir>/paperlint.json`, or why
 * not. Parsed here, at the boundary, and resolved through the same `resolvePreset` lint uses — so a
 * venue `new` accepts is a venue lint resolves. On a terminal with no `--venue` it asks, with
 * "none" as the default; without a terminal it chooses nothing (null), as before.
 *
 * A path is relative to where the command runs, because that is where it was typed; it is written
 * relative to the paper's `paperlint.json`, because that is what `extends` is relative to. Written
 * as typed, `./venues/x.jsonc` would name `<paper>/venues/x.jsonc`.
 */
export async function chooseVenue(
  flags: { readonly venue: string | null; readonly kind: string | null },
  {
    paperDir,
    cwd,
    interactive,
    ask,
  }: {
    paperDir: string;
    cwd: string;
    interactive: boolean;
    ask: (q: string) => Promise<string>;
  },
): Promise<Parsed<VenueChoice | null>> {
  const shipped = SHIPPED_VENUES();
  if (flags.kind !== null && flags.venue === null)
    return bad(
      `--kind needs --venue: a kind is a page limit of one venue preset — \`paperlint new <name> --venue <preset> --kind ${flags.kind}\``,
    );
  const asked = async (q: string): Promise<string> =>
    (await askOrDefault(ask, q))?.trim() ?? "";
  const venue =
    flags.venue ??
    (interactive
      ? await asked(`venue: ${[...shipped, "none"].join(" / ")} [none] `)
      : "");
  if (venue === "" || (flags.venue === null && venue === "none"))
    return { ok: true, value: null };
  const spec = venueSpec(venue, { shipped, paperDir, cwd });
  if (!spec.ok) return spec;
  const r = resolvePreset(spec.value, join(paperDir, CONFIG_FILE), PRESET_DEPS);
  if (!r.ok) return bad(`--venue ${venue}: ${presetProblemText(r.error)}`);
  const kinds = [...r.value.format.kinds.keys()];
  const label = r.value.label;
  if (flags.kind !== null) {
    if (kinds.length === 0)
      return bad(
        `--kind ${flags.kind}: \`${label}\` has no kinds — it sets no page limit, so there is no kind to choose`,
      );
    if (!kinds.includes(flags.kind))
      return bad(
        `--kind ${flags.kind}: \`${label}\` has no kind \`${flags.kind}\`; its kinds: ${kinds.join(", ")}`,
      );
  }
  const kind =
    flags.kind ??
    (interactive && kinds.length > 0
      ? await asked(`kind: ${[...kinds, "later"].join(" / ")} [later] `)
      : null);
  return {
    ok: true,
    value: {
      extends: spec.value,
      kind: kind !== null && kinds.includes(kind) ? kind : null,
      setClass: classSetter(r.value.template),
      label,
      kinds,
    },
  };
}

/**
 * What `paperlint new` does to the template's paper.tex for a venue: set it in the class the
 * preset's template names. Null when the preset names no template, or one the reader cannot read
 * (then `tex/template` says so on the new paper).
 */
function classSetter(
  t: PresetTemplate | null,
): ((paperTex: string) => string) | null {
  const cls = t === null ? null : latexReader.template(t.text);
  return cls === null ? null : (src) => latexReader.withDocumentClass(src, cls);
}

const bad = (error: string): { ok: false; error: string } => ({
  ok: false,
  error,
});

/** What `--venue` names → the `extends` value, relative to `<paperDir>/paperlint.json`. */
function venueSpec(
  venue: string,
  {
    shipped,
    paperDir,
    cwd,
  }: { shipped: readonly string[]; paperDir: string; cwd: string },
): Parsed<string> {
  if (venue.startsWith("./") || venue.startsWith("../")) {
    const file = resolve(cwd, venue);
    if (!existsSync(file))
      return bad(
        `--venue ${venue}: no such file (${file}) — a path is relative to where you run the command`,
      );
    const rel = relative(paperDir, file).split(sep).join("/");
    return { ok: true, value: rel.startsWith("../") ? rel : `./${rel}` };
  }
  const name = venue.startsWith(SHIPPED_PREFIX)
    ? venue.slice(SHIPPED_PREFIX.length)
    : venue;
  const editions = editionsOf(name, shipped);
  if (!shipped.includes(name) && hasAtLeast(editions, 1))
    return bad(
      bareSeriesText(
        { kind: "bare-series", spec: shippedSpec(name), editions },
        "--venue",
      ),
    );
  if (!shipped.includes(name))
    return bad(
      `--venue ${venue}: no such venue preset. Shipped: ${shipped.join(", ")} — or a path to your own preset, starting with ./ or ../`,
    );
  return { ok: true, value: shippedSpec(name) };
}

/**
 * `paperlint new <name>` — the papers directory comes from the same declaration every other command
 * reads; there is no second way to name it. See `new-paper.ts` for what it writes and why.
 */
async function runNew(
  a: Args,
  {
    log,
    err,
    cwd,
    ask = askOnTerminal,
  }: {
    log: typeof console.log;
    err: typeof console.error;
    cwd: string;
    ask?: (q: string) => Promise<string>;
  },
): Promise<number> {
  const [name, ...extra] = a.paths;
  if (!name || extra.length > 0) {
    err(
      `\`new\` takes exactly one paper name: \`paperlint new my-paper [--venue <preset>] [--kind <kind>]\``,
    );
    return 2;
  }
  const cfg = readConfig({ ...a, json: false }, { log: () => {}, err, cwd });
  if (cfg.code !== undefined) return cfg.code;
  const roots = papersRoots(cfg);
  const papersRoot = roots[0];
  if (papersRoot === undefined) {
    err(
      `"${PAPERS_DIR_FIELD}" names no directory, so there is nowhere to put \`${name}\`.`,
    );
    return 2;
  }
  if (roots.length > 1)
    log(
      `several papers directories are declared — using the first: ${shown(cwd, papersRoot)}`,
    );
  const paperDir = join(papersRoot, name);
  // An existing paperlint.json is never overwritten, so a venue for it is refused, not dropped.
  const hasConfig = existsSync(join(paperDir, CONFIG_FILE));
  if (hasConfig && (a.venue !== null || a.kind !== null)) {
    err(
      `${relative(cwd, join(paperDir, CONFIG_FILE))} already exists and is never overwritten — set "extends" and "kind" in it by hand`,
    );
    return 2;
  }
  const venue = hasConfig
    ? { ok: true as const, value: null }
    : await chooseVenue(a, {
        paperDir,
        cwd,
        interactive: processInteractivity(a.yes).interactive,
        ask,
      });
  if (!venue.ok) return (err(venue.error), 2);
  return createPaperAt(papersRoot, name, {
    log,
    err,
    cwd,
    venue: venue.value,
    allowVenueName: a.allowVenueName,
  });
}

/**
 * 🔴 THE TARGET IS NAMED, "EVERYTHING" IS AN OPTION. That is how it is for everyone whose build is
 * expensive and has side effects: `make <target>`, `docker build <context>`, `latexmk paper.tex`;
 * with cargo, "the whole workspace" is turned on by a separate flag. A default of "build
 * everything" on a corpus of five papers is twenty pdflatex runs instead of one, and almost never
 * what was wanted.
 */
async function runBuild(
  a: Args,
  {
    log,
    err,
    cwd,
    checkReferences,
  }: {
    log: typeof console.log;
    err: typeof console.error;
    cwd: string;
    checkReferences: CheckReferences;
  },
): Promise<number> {
  const cfg = readConfig(a, { log, err, cwd });
  if (cfg.code !== undefined) return cfg.code;
  const roots = papersRoots(cfg);

  let targets;
  if (a.all) {
    targets = roots.flatMap((r) => papersIn(r));
    if (targets.length === 0) {
      err(
        `--all: no papers found under ${roots.join(", ") || "(nothing declared)"}`,
      );
      return 1;
    }
  } else if (a.paths.length > 0) {
    targets = a.paths.map((p) => resolve(cwd, p));
  } else {
    err(
      `\`build\` needs a target: \`paperlint build papers/my-paper\` or \`paperlint build --all\`.\n` +
        `There is deliberately no "build everything" default: a build is expensive and has side\n` +
        `effects, so the target is named — as with make, docker and latexmk.`,
    );
    return 2;
  }

  // The engine is resolved INSIDE buildPapers, after it has removed the stale PDFs: a run that
  // stops for want of a TeX Live must not leave an old paper.pdf looking current either.
  const out = await buildPapers(targets, {
    cwd,
    dryRun: a.dryRun,
    log,
    checkReferences,
    readBibliography: bibliographyReader(RECORDED_DEPS),
    recordSources: sourcesRecorder({
      files: nodeFiles,
      listDir: nodeListDir,
      texOutput,
    }),
    engine: () => engineEnv(targets, a, { log, err }),
  });
  if (out.kind === "no-engine") return 1;
  const remedy = remedyFor(out.results);
  if (remedy) err(remedy);
  return anyFailed(out.results) ? 1 : 0;
}

/** The presets' deps, wired to the disk and the package's own venues directory. */
const PRESET_DEPS = { files: nodeFiles, venuesDir: presetsDir() };

/**
 * What one paper needs from TeX Live: the base set plus its preset chain's `tex`. A paper whose
 * settings or preset do not resolve gets the base set; the build reports why at its facts step.
 */
function paperRequirements(dir: string): TexRequirements {
  const p = paperPreset(dir, PRESET_DEPS);
  return requirementsFor(p.kind === "resolved" ? p.preset : null).tex;
}

/**
 * What `paperlint toolchain` installs: every shipped preset's packages, plus the resolved chain of
 * every paper under the project's papers directory — a project's own preset lives outside the
 * package, so the shipped union alone would not see it.
 */
export function toolchainTex(cwd: string): TexRequirements {
  const chains = projectPresets(cwd).map((p) => p.tex);
  return declaredUnion(undefined, chains).tex;
}

/** The resolved venue preset of every paper under the project's papers directories, seen from `cwd`. */
function projectPresets(cwd: string): readonly Preset[] {
  const cfg = readConfig(parseArgs(["toolchain"]), {
    log: () => {},
    err: () => {},
    cwd,
  });
  const roots = cfg.code === undefined ? papersRoots(cfg) : [];
  return roots
    .flatMap((r) => papersIn(r))
    .map((dir) => paperPreset(dir, PRESET_DEPS))
    .flatMap((p) => (p.kind === "resolved" ? [p.preset] : []));
}

/**
 * The host of every venue portal paperlint knows of from `cwd` — the shipped presets', and those the
 * project's papers extend: what `submission-confirm` refuses when a request goes straight there.
 */
export function portalHosts(cwd: string): readonly string[] {
  return [...resolveShipped(PRESET_DEPS), ...projectPresets(cwd)].flatMap(
    (p) =>
      p.portal === null
        ? []
        : [
            p.portal.url
              .replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "")
              .split("/", 1)
              .join(""),
          ],
  );
}

/**
 * The environment the builds run in — PATH led by a TeX Live that has every package the targeted
 * papers' venues declare — or null when there is none and none was installed (the reason is
 * already printed). Papers without `paper.tex` need no engine: they are refused by the build.
 */
async function engineEnv(
  targets: readonly string[],
  a: Args,
  { log, err }: { log: typeof console.log; err: typeof console.error },
): Promise<NodeJS.ProcessEnv | null> {
  const latex = targets.filter((t) => existsSync(join(t, MAIN)));
  if (latex.length === 0) return process.env;
  const tex = latex
    .map(paperRequirements)
    .reduce(mergeRequirements, NO_REQUIREMENTS);
  const out = await prepareEngine({
    tex,
    dryRun: a.dryRun,
    interactive: processInteractivity(false).interactive,
    ask: askOnTerminal,
    log,
    err,
  });
  return out.ok ? out.env : null;
}

/** Commands that take the parsed arguments and the output streams, and nothing else. */
const SIMPLE: Readonly<
  Record<
    string,
    (
      a: Args,
      io: {
        log: typeof console.log;
        err: typeof console.error;
        cwd: string;
        checkReferences: CheckReferences;
      },
    ) => number | Promise<number>
  >
> = {
  hook: (a, { err }) => runHook(a.paths[0], { err }),
  new: (a, io) => runNew(a, io),
  build: (a, io) => runBuild(a, io),
  toolchain: (a, { log, err, cwd }) =>
    runToolchain({
      check: a.check,
      log,
      err,
      banal: hostBanalInstaller(),
      tex: toolchainTex(cwd),
    }),
  studies: (a, { log, err, cwd }) =>
    runStudies(
      {
        sub: a.paths[0],
        paperDir: a.paths[1],
        title: a.paths[2],
        extra: a.paths.slice(3),
        kind: a.kind,
      },
      {
        ...STUDY_RULE_DEPS,
        git: GIT,
        cwd,
        today: today(),
        log,
        err,
      },
    ),
  versions: (a, { log, err, cwd }) =>
    runVersions(a.paths, {
      files: nodeFiles,
      listDir: nodeListDir,
      move: nodeMoveFile,
      copy: nodeCopyFile,
      yaml: parseYaml,
      latex: latexReader,
      codec: sourcesCodec,
      // latexdiff may live in the managed TeX Live (`paperlint toolchain`), which is not on PATH.
      latexdiff: latexDiff({
        proc: spawnProcess(),
        env: withTexBin(
          gitEnv(process.env),
          cachedTree(cacheRoot(process.env)),
        ),
        files: nodeFiles,
        latex: latexReader,
      }),
      now: isoNow,
      cwd,
      log,
      err,
    }),
  artifact: (a, { log, err, cwd }) =>
    runArtifact(
      { ...a, sub: a.paths[0], operands: a.paths.slice(1) },
      {
        ...UPLOAD_RULE_DEPS,
        ruleEntry: uploadRuleEntry,
        hosts: ARTIFACT_HOSTS,
        env: (name) => process.env[name],
        now: isoNow,
        nonce: crypto.randomUUID.bind(crypto),
        zip: zipCodec,
        cwd,
        log,
        err,
      },
    ),
  submission: (a, { log, err, cwd }) =>
    runSubmission(
      {
        sub: a.paths[0],
        paperDir: a.paths[1] ?? ".",
        extra: a.paths.slice(2),
        pdf: a.pdf,
        abstract: a.abstract,
        submit: a.submit,
        save: a.save,
        allowLintErrors: a.allowLintErrors ?? undefined,
      },
      {
        files: nodeFiles,
        presets: PRESET_DEPS,
        cwd,
        env: (name) => process.env[name],
        site: portalSite,
        latex: latexReader,
        codec: sourcesCodec,
        lintText,
        lintPaper: lintSubmissionPaper,
        yaml: parseYaml,
        now: isoNow,
        log,
        err,
      },
    ),
};

/**
 * `artifact/upload-current`'s entry for the paper in `dir`, as ESLint computes it for the paper's
 * `PIPELINE-STATUS.md`, where the rule runs, under the config `paperlint lint` run there would use: one answer for the rule and the commands,
 * whichever shape the settings take (a `rules` object, a list of blocks, the project's or the
 * paper's). Undefined when the rule is not on there or the config does not read; lint says why.
 */
async function uploadRuleEntry(dir: string): Promise<unknown> {
  // Quiet: a config that does not read is lint's to report, not this command's.
  const quiet = (): void => {};
  const cfg = readConfig(parseArgs(["lint"]), {
    log: quiet,
    err: quiet,
    cwd: dir,
  });
  if (cfg.code !== undefined) return undefined;
  const engine = await paperEslint(cfg, [dir], {
    loadTexLanguage: loadLatexLanguage,
    fix: false,
    stats: false,
  });
  if (!engine.ok) return undefined;
  const computed = ComputedConfig.parse(
    await engine.value.eslint.calculateConfigForFile(join(dir, STATUS_FILE)),
  );
  return computed?.rules?.["artifact/upload-current"];
}

/** Every artifact host paperlint has an adapter for: a new host is its folder and one line here. */
const ARTIFACT_HOSTS: Readonly<Record<string, ArtifactHost>> = {
  osf: osfHost(),
  dataverse: dataverseHost(),
};

/** The adapter of each portal kind — one per kind, chosen here at the root. */
const PORTALS: Readonly<Record<PortalKind, (url: string) => PortalSite>> = {
  hotcrp: hotcrpSite,
};
const portalSite = (p: SupportedPortal): PortalSite => PORTALS[p.kind](p.url);

/** banal's installer, wired from this process's environment: the composition root's work. */
function hostBanalInstaller(): ToolInstaller {
  const s = parseBanalSettings(process.env, hostDirs());
  const ports = nodeAdapters({ tmpDir: s.tmpDir });
  const download = curlDownload({
    run: ports.run,
    env: s.processEnv,
    tmpDir: s.tmpDir,
  });
  return banalInstaller({ ...ports, download }, s);
}

/**
 * init's TeX Live step: whether paperlint's own tree is installed, and how to install it —
 * `runToolchain` over what this project's papers need. `toolchain` is the seam a test replaces:
 * the real one downloads ~270 MB.
 */
export function initTexLive(
  a: Args,
  {
    log,
    err,
    cwd,
  }: { log: typeof console.log; err: typeof console.error; cwd: string },
  toolchain: typeof runToolchain = runToolchain,
): { readonly installed: () => boolean; readonly install: () => number } {
  return {
    installed: () => cachedTree(cacheRoot(process.env)) !== null,
    install: () =>
      toolchain({
        check: false,
        log,
        err,
        banal: hostBanalInstaller(),
        tex: toolchainTex(resolve(cwd, a.paths[0] ?? ".")),
      }),
  };
}

/**
 * The first papers directory the CLI would lint from `cwd`, or null when the config does not read
 * or names none — what `doctor` (and `init`, through it) compares the hooks' directory against.
 */
function cliPapers(a: Args, cwd: string): string | null {
  const read = readConfig(a, { log: () => {}, err: () => {}, cwd });
  return read.code === undefined
    ? (toPaths(papersDirOf(read.opts))[0] ?? null)
    : null;
}

/** `paperlint init`: its flags checked here, the install itself in `init.ts`. */
async function runInit(
  a: Args,
  {
    log,
    err,
    cwd,
    install,
    claude,
  }: {
    log: typeof console.log;
    err: typeof console.error;
    cwd: string;
    install: ProjectInstall;
    claude: ClaudeCode;
  },
): Promise<number> {
  // Deferred, not implemented: named and refused, rather than read as the directory argument.
  if (a.hooksMode !== null) {
    err(
      `--hooks=${a.hooksMode} is not implemented. init writes the hooks into .claude/settings.json ` +
        `(shared, committed) or, with --no-hooks, nowhere.`,
    );
    return 2;
  }
  // Loaded here, not at the top: every hook runs through this file, and none of them asks anything.
  const { clackPrompts } = await import("./adapters/clack/index.ts");
  const prompts = clackPrompts();
  // Step 0, before init: paperlint itself, in the project's devDependencies (`self-install.ts`).
  const stop = await selfInstallStep(
    absolutePath(resolve(cwd, a.paths[0] ?? ".")),
    selfInstallDeps(install),
    { prompts, interactive: processInteractivity(a.yes).interactive, log },
    { code: CANCELLED_CODE, line: CANCELLED_LINE },
  );
  if (stop !== null) return stop;
  return await init(a.paths[0] ?? ".", {
    log,
    err,
    cwd,
    prompts,
    yes: a.yes,
    hooks: !a.noHooks,
    claude,
    pluginFlag: a.plugin ? "plugin" : a.noPlugin ? "no-plugin" : null,
    paper: a.paper,
    createPaper: (papersRoot, name) =>
      createPaperAt(papersRoot, name, { log, err, cwd }),
    venues: shippedFolderNames(PRESET_DEPS),
    tex: initTexLive(a, { log, err, cwd }),
    resolveCliPapers: (root: string): string | null =>
      cliPapers({ ...a, config: null }, root),
  });
}

/** This copy of paperlint: its real directory and its version. */
const runningCopy = (): { readonly dir: string; readonly version: string } => ({
  dir: realpathSync(fileURLToPath(new URL("..", import.meta.url))),
  version: packageVersion(),
});

/**
 * What `init` needs to add paperlint to a project. `PAPERLINT_INSTALL_SPEC` replaces what is added
 * (a tarball, for the install e2e: an unreleased build's version is on no registry).
 */
const selfInstallDeps = (install: ProjectInstall): SelfInstallDeps => {
  const running = runningCopy();
  return {
    running,
    installed: (root) => {
      const at = locatePackage(root);
      if ("error" in at) return null;
      const version = versionOf(
        nodeFiles.readBytes(absolutePath(join(at.dir, "package.json"))),
      );
      return version === null ? null : { dir: at.dir, version };
    },
    files: nodeFiles,
    install,
    spec:
      process.env["PAPERLINT_INSTALL_SPEC"] ?? `paperlint@${running.version}`,
  };
};

/** The LaTeX language, loaded when a lint needs it: only `lint` and the `lint-edited` hook do. */
const loadLatexLanguage = async (): Promise<unknown> =>
  (await import("#eslint-rules/latex-language")).texLanguage;

type LintResults = (
  results: readonly ESLint.LintResult[],
  structure: Readonly<ReturnType<typeof checkStructure>>,
) => void;

/** A missing flag value must be reported before falling back to any default. */
function argumentProblem(a: Args): string | null {
  if (a.missingValue)
    return (
      `${a.missingValue} needs a value — it was given none.\n` +
      `Without it the run would silently fall back to whatever config it discovers, which is not what the command line said.`
    );
  if (a.unknownFlag !== undefined)
    return `unknown flag \`${a.unknownFlag}\` — \`paperlint --help\` lists every flag`;
  return !a.help && a.cmd && a.cmd !== "submission" && a.allowLintErrors != null
    ? "--allow-lint-errors is only for submission new or update with --save"
    : null;
}

export async function run(
  argv: readonly string[],
  {
    log = console.log,
    err = console.error,
    cwd = process.cwd(),
    now = () => performance.now(),
    checkReferences = onlineReferences,
    loadTexLanguage = loadLatexLanguage,
    skillLinks = readSkillLinks,
    install = projectInstall,
    claude = claudeCode(),
    onLintResults,
  }: {
    log?: typeof console.log;
    err?: typeof console.error;
    cwd?: string;
    /** How `init` adds paperlint to a project: the package manager by default; a test hands a fake. */
    install?: ProjectInstall;
    /** Claude Code as `init` and `doctor` see it: the disk and `claude` by default; a test hands a fake. */
    claude?: ClaudeCode;
    /** The clock `lint` times itself with, in milliseconds; a test hands one that answers fixed values. */
    now?: () => number;
    /**
     * `lint`'s LaTeX language, loaded lazily because only `lint` needs it. A test hands one that
     * fails, as a broken install would.
     */
    loadTexLanguage?: () => Promise<unknown>;
    /**
     * `build`'s online reference check — the real services by default. The e2e build passes a
     * fake: no test depends on Crossref, Semantic Scholar or DBLP answering.
     */
    checkReferences?: CheckReferences;
    /** The skills report `lint`'s stderr line reads; a test hands a fixed one. */
    skillLinks?: (root: string) => LinkReport;
    onLintResults?: LintResults;
  } = {},
): Promise<number> {
  const a = parseArgs(argv);
  const problem = argumentProblem(a);
  if (problem !== null) return (err(problem), 2);
  if (a.help || !a.cmd) {
    log(USAGE);
    return a.help ? 0 : 2;
  }
  // `init` asks the CLI's OWN reader what it would lint, so the two sides `doctor` compares are
  // not two implementations of the same question. A second resolver here is the defect the
  // comparison exists to catch.
  if (a.cmd === "init")
    return await runInit(a, { log, err, cwd, install, claude });
  // `doctor` reads the config but must NOT die on a broken one — reporting that the config is
  // broken is precisely its job. So a failed read becomes "the CLI would lint nothing", which is
  // what it prints, rather than an early exit that tells the reader nothing about the hooks.
  if (a.cmd === "doctor") {
    const papers = cliPapers(a, cwd);
    const projectDir = process.env["CLAUDE_PROJECT_DIR"] ?? cwd;
    const at = absolutePath(resolve(cwd, projectDir));
    return doctor({
      log,
      cwd,
      projectDir,
      cliPapers: papers,
      plugin: claude.present(at) ? claude.plugin(at) : null,
      installed: packageVersion(),
    });
  }
  const simple = SIMPLE[a.cmd];
  if (simple) return await simple(a, { log, err, cwd, checkReferences });
  if (a.cmd === "check")
    err(
      `\`check\` is now \`lint\` — running it anyway. Update the call to \`paperlint lint\`.`,
    );
  if (a.cmd !== "lint" && a.cmd !== "check") {
    err(`unknown command \`${a.cmd}\`\n\n${USAGE}`);
    return 2;
  }

  const cfg = readConfig(a, { log, err, cwd });
  if (cfg.code !== undefined) return cfg.code;
  const { opts, root } = cfg;
  const started = now();

  // A command-line argument OVERRIDES the config: one paper out of the corpus gets linted without
  // editing a file.
  //
  // 🔴 A path FROM THE CONFIG is resolved relative to the PROJECT ROOT, not the current directory.
  // Otherwise walking up is pointless: from `papers/rule-drift` the root would be found, but
  // `"papersDir": "papers"` would point at `papers/rule-drift/papers`. A command-line argument stays
  // relative to the current directory: it was typed here and now.
  //
  // Both kinds end up ABSOLUTE: ESLint below runs from `lintRoot`, not from here, and would resolve a
  // relative argument against the wrong directory.
  const paths =
    a.paths.length > 0 ? a.paths.map((p) => resolve(cwd, p)) : papersRoots(cfg);
  if (paths.length === 0) {
    err(
      `nothing to lint: "${PAPERS_DIR_FIELD}" names no directory. Pass one: \`paperlint lint papers\`.`,
    );
    return 2;
  }
  // 🔴 NO PAPERS WHERE THE CONFIG POINTS IS AN ERROR, NOT A CLEAN RUN. With the default in play the
  // directory may simply not exist yet; a run over nothing would be green and say nothing.
  if (a.paths.length === 0) {
    const empty = paths.find((p) => papersIn(p).length === 0);
    if (empty !== undefined) {
      err(noPapersMessage(relative(cwd, empty) || "."));
      return 2;
    }
  }

  // 🔴 STRUCTURE IS CHECKED BEFORE ESLint AND SEPARATELY FROM IT. A rule is invoked for the file
  // handed to it; a missing file is never handed over, so no rule at all can report the absence —
  // a directory without `PIPELINE-STATUS.md` simply gets not a single rule and reports clean. The
  // analysis of why a structure plugin for ESLint does not cure this is in `structure.mjs`.
  const structure = checkStructure(paths, opts.structure, { cwd });
  const engine = await paperEslint(cfg, paths, {
    loadTexLanguage,
    fix: a.fix,
    // ESLint's own per-rule timings, for the line after the report (src/lint-timing.ts).
    stats: true,
  });
  if (!engine.ok) return (err(engine.error), 2);
  const { eslint, opts: withPapers, bodies } = engine.value;

  const linted = withRootSettings(cfg, a.paths.length === 0, paths);
  const unowned = await firstUnownedFile(eslint, linted);
  if (unowned !== null) {
    err(
      refusalOf(
        unowned,
        {
          // The recorded bodies are claimed per paper (includeBlocks), not by a glob of the config.
          patterns: PAPER_FILE_PATTERNS.filter(
            (g) => !FRAGMENT_FILES.includes(g),
          ),
          shown: (p) => shown(cwd, p),
        },
        RECORD_DEPS,
      ),
    );
    return 2;
  }

  // 🔴 ESLint THROWS on an empty set (`NoFilesFoundError`) — the guard below simply never got
  // reached, which is what the very first run over an empty directory showed: instead of a clear
  // message a stack from the depths of eslint-helpers.js flew out. A failure stays a failure, but
  // an explicable one.
  let results: ESLint.LintResult[];
  try {
    results = await eslint.lintFiles([...linted]);
  } catch (e) {
    if (isEmptyLintSet(e)) results = [];
    else throw e;
  }

  // `--fix` writes what the rules fixed; the report below is what is LEFT.
  if (a.fix) await ESLint.outputFixes(results);

  // 🔴 THE GUARD AGAINST A GREEN ZERO, the same one as in action.yml and for the same reason:
  // ESLint exits zero when there are no findings, and "no findings" is byte-for-byte
  // indistinguishable from "not a single rule got a single file". A rule whose glob did not match
  // is not invoked — and, not being invoked, it physically cannot report that.
  if (results.length === 0) {
    err(
      `nothing was linted under ${paths.map((x) => shown(cwd, x)).join(", ")} — no PIPELINE-STATUS.md, paper.tex or reviews/ found there. A clean report over zero files is not a clean report.`,
    );
    return 1;
  }

  const code = await reportLint(eslint, results, structure, {
    a,
    log,
    err,
    where: relative(cwd, root) || ".",
    opts: withPapers,
    // Every paper and corpus record of the project, not only the ones on the command line (#103).
    projectPapers: papersRoots(cfg).flatMap((r) => [
      ...papersIn(r, [MAIN]).map((d) => join(d, MAIN)),
      ...papersIn(join(r, CORPORA_DIR), [CORPUS_RECORD]).map((d) =>
        join(d, CORPUS_RECORD),
      ),
    ]),
    bodies,
    onLintResults,
  });
  hooksLine(root, err, skillLinks, claude);
  // On stderr, so `--json` leaves stdout a clean array.
  timingLines({
    files: results.length,
    ms: now() - started,
    rules: ruleTimes(results),
  }).forEach((line) => {
    err(line);
  });
  return code;
}

/**
 * The project root whose `paperlint.json` is linted, or null: only where a papers root holds
 * `venues/`, since that file is where `corpus/allowed-files-only` reports a corpus without
 * `papers.json`. A project with no corpus lints exactly the files it linted before.
 */
const corpusHome = (cfg: {
  readonly opts: PaperlintConfig;
  readonly root: string;
}): string | null =>
  papersRoots(cfg).some((r) => existsSync(join(r, CORPORA_DIR)))
    ? cfg.root
    : null;

/** What `paperlint lint` hands ESLint: `paths`, and the root `paperlint.json` on a run of the whole project. */
const withRootSettings = (
  cfg: { readonly opts: PaperlintConfig; readonly root: string },
  wholeProject: boolean,
  paths: readonly string[],
): readonly string[] => {
  const home = corpusHome(cfg);
  const file = home === null ? null : join(home, CONFIG_FILE);
  return wholeProject && file !== null && existsSync(file)
    ? [...paths, file]
    : paths;
};

/**
 * The ESLint `paperlint lint` runs over `paths`, with the config it lints them by — ONE setup for
 * `paperlint lint` and the `lint-edited` hook, so what the hook reports while a paper is written is
 * what `paperlint lint` reports on it, and the two cannot drift.
 */
async function paperEslint(
  cfg: { readonly opts: PaperlintConfig; readonly root: string },
  paths: readonly string[],
  {
    loadTexLanguage,
    fix,
    stats,
  }: {
    readonly loadTexLanguage: () => Promise<unknown>;
    readonly fix: boolean;
    /** ESLint's own per-rule timings on each result (`paperlint lint` reads them; the hook does not). */
    readonly stats: boolean;
  },
): Promise<
  Parsed<{
    eslint: ESLint;
    opts: PaperlintConfig;
    /** The body files handed to ESLint, read from each paper's record BEFORE the run (`--fix` may change them). */
    bodies: readonly PaperBody[];
  }>
> {
  // The order, most general first so the most specific wins (ESLint: a later block wins): each
  // paper's venue preset → the root paperlint.json → the paper's own paperlint.json → the paper's
  // stage (src/settled-paper.ts), last because a published text has nothing left to fix whoever
  // turned a writing rule on.
  const roots = papersRoots(cfg);
  const papers = paperRuleBlocks(paths, roots);
  if (!papers.ok) return papers;
  const opts = {
    ...cfg.opts,
    rules: [
      ...papers.value.preset,
      ...(cfg.opts.rules ?? []),
      ...papers.value.own,
      ...papers.value.stage,
    ],
  };

  // Loaded lazily because only `lint` needs it. If the module cannot be loaded (a broken install:
  // the file missing from the package), lint still runs over the scorecards and the review notes
  // rather than failing outright — the LaTeX rules simply have no language to run in.
  const texLanguage: unknown = await loadTexLanguage().catch(() => null);

  // Each paper's body files, as the last build recorded TeX reading them — only when the LaTeX language
  // loaded, since only its rules read them. The project's papers too: `paperlint lint .` reaches
  // papers two levels down, which a directory's immediate papers do not.
  const bodies = texLanguage
    ? paperBodies(paperDirs([...paths, ...roots], roots), RECORD_DEPS)
    : [];

  const cwd = lintRoot(cfg.root, paths);
  // The papers whose own files the config names: the ones `paths` reach and the project's. A copy of
  // a paper kept inside it (a review snapshot, a build copy) is in no such list, so no block claims
  // it (#582).
  const claimed = papersScope(
    paperDirs([...paths, ...roots], roots),
    cwd,
    roots,
    corpusHome(cfg),
  );
  const eslint = new ESLint({
    cwd,
    overrideConfigFile: true,
    overrideConfig: eslintConfig([
      ...buildConfig(opts, texLanguage, claimed),
      ...includeBlocks(bodies),
    ]),
    fix,
    stats,
  });
  return { ok: true, value: { eslint, opts, bodies } };
}

/**
 * The engine `paperlint lint` would run on the paper in `dir`, for the `lint-edited` hook: the config
 * found from that folder, as `paperlint lint` run there finds it, and the paper as the one path. A
 * config that does not read throws — the hook prints that on its one stderr line.
 */
const editLinter =
  (loadTexLanguage: () => Promise<unknown>) =>
  async (dir: string): Promise<PaperLinter> => {
    // Quiet: the hook has one stderr line, and it is the one that names the failure.
    const cfg = readConfig(parseArgs(["lint"]), {
      log: () => {},
      err: () => {},
      cwd: dir,
    });
    if (cfg.code !== undefined)
      throw new Error(
        "the project's paperlint.json does not read — `npx paperlint lint` says why",
      );
    const engine = await paperEslint(cfg, [dir], {
      loadTexLanguage,
      fix: false,
      stats: false,
    });
    if (!engine.ok) throw new Error(engine.error);
    const { eslint } = engine.value;
    return {
      isLinted: async (file) => !(await eslint.isPathIgnored(file)),
      lint: (files) => eslint.lintFiles([...files]),
      format: async (results) =>
        stripVTControlCharacters(
          await (
            await eslint.loadFormatter(LINT_FORMAT)
          ).format(results.map(counted)),
        ),
    };
  };

/** A result of the hook's new errors, with the counts the formatter prints recomputed. */
const counted = (r: LintResult): Readonly<ESLint.LintResult> =>
  lintResultFor(
    r.filePath,
    r.messages.map((m) => ({ ...m, severity: 2 })),
  );

/**
 * The first path that is a FILE paperlint does not lint, or null. ESLint would answer such a file
 * with a warning result ("File ignored because of a matching ignore pattern"), which counts as a
 * linted file and turns a run over nothing into a green one. The question is asked of ESLint's
 * own matcher, against the same scope that decides what a directory yields.
 */
async function firstUnownedFile(
  eslint: ESLint,
  paths: readonly string[],
): Promise<string | null> {
  for (const p of paths)
    if (
      existsSync(p) &&
      statSync(p).isFile() &&
      (await eslint.isPathIgnored(p))
    )
      return p;
  return null;
}

/** Printed under a clean `lint`, the README's disclaimer in one line. */
const CLEAN_RUN_REMINDER =
  "Check the venue's own call before you submit: a call can change between editions, and a check can miss a case.";

/**
 * The end of `paperlint lint`: refuse an optional rule that reached no paper, print the findings, and
 * decide the exit code. Pulled out of `run` so each question has its own function.
 */
async function reportLint(
  eslint: ESLint,
  results: ESLint.LintResult[],
  structure: Readonly<ReturnType<typeof checkStructure>>,
  {
    a,
    log,
    err,
    where,
    opts,
    projectPapers,
    bodies,
    onLintResults,
  }: {
    a: Args;
    log: typeof console.log;
    err: typeof console.error;
    where: string;
    opts: PaperlintConfig;
    projectPapers: readonly string[];
    /** The body files handed to ESLint, as read before the run. */
    bodies: readonly PaperBody[];
    onLintResults: LintResults | undefined;
  },
): Promise<number> {
  const silent = await silentOptionalRules(
    eslint,
    [...results.map((r) => r.filePath), ...projectPapers],
    opts,
    bodyFilesOf(bodies),
  );
  if (silent.length > 0) {
    err(
      `${silent.join(", ")} is turned on in "rules", but no paper.tex of the project gets it — check the block's ` +
        `"files" (relative to ${where}). A rule that never runs reports exactly like a rule that passed.`,
    );
    return 1;
  }

  if (onLintResults !== undefined) onLintResults(results, structure);
  else {
    const clean = await printLintResults(eslint, results, {
      json: a.json,
      structure: asEslintResults(structure),
      structureText: formatStructure(structure),
      log,
    });
    if (clean) log(`  ${CLEAN_RUN_REMINDER}`);
  }
  return lintExitCode(results, structure.length > 0, a.maxWarnings, err);
}

// 🔴 `isMain`, NOT A STRING COMPARISON. The first version wrote
//     if (import.meta.url === `file://${process.argv[1]}`)
// and the utility, launched via `node_modules/.bin/paperlint`, SILENTLY EXITED WITH ZERO: npm puts a
// SYMLINK there, `process.argv[1]` stays the symlink's path while `import.meta.url` is the real
// path, and the condition is false. That is, the only way a real consumer launches the utility did
// not work at all — and it looked like a clean run.
// The helper WAS ALREADY in the package, and its docstring describes exactly this failure
// verbatim: "turns a CLI into a no-op that exits 0". I wrote by hand what was lying there ready.
if (isMain(import.meta.url)) process.exit(await run(process.argv.slice(2)));
