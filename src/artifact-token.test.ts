/** The token of an artifact host (`src/artifact-token.ts`). */
import { expect, test } from "vitest";
import { neverSiteOnly } from "./artifact-token.ts";

test("a host's token is never one site's only: the shared-variable policy of portal-token.ts does not apply", () => {
  // Guards: the one answer lookUpToken could ask of it.
  expect(neverSiteOnly()).toBe(false);
});
