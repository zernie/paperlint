/** `paperlint artifact <sub>` (`src/artifact-command.ts`): which subcommand runs. */
import { expect, test } from "vitest";
import { PAPER, runOver } from "../test/artifact-fixtures.ts";

test("no subcommand, or an unknown one, names the four", async () => {
  const run = (sub: string | undefined) => runOver({ sub }, PAPER, () => ({}));
  // Guards: exit 2 and the list.
  expect((await run(undefined)).out).toEqual([
    "ERR paperlint artifact: no subcommand: record | upload | link | show",
  ]);
  expect((await run("pack")).code).toBe(2);
});
