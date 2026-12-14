/** What paperlint knows of Harvard Dataverse without a request (`src/adapters/dataverse/facts.ts`). */
import { expect, test } from "vitest";
import { dataverseFacts, landingOf } from "./facts.ts";

test("a dataset's landing page names its persistent id; any other url names none", () => {
  const pid = "doi:10.7910/DVN/FAKE01";
  // Guards: the record's url maps back to the dataset it came from.
  expect(dataverseFacts.targetOf(landingOf(pid))).toBe(pid);
  // Guards: another host, another page, no url at all: not a Dataverse dataset.
  expect(
    [
      "https://example.org/dataset.xhtml?persistentId=doi:1",
      "https://dataverse.harvard.edu/file.xhtml?persistentId=doi:1",
      "not a url",
    ].map(dataverseFacts.targetOf),
  ).toEqual([null, null, null]);
});

test("a dataset id is a positive number, nothing else", () => {
  // Guards: only the numeric id passes as --node.
  expect(
    ["42", "1234567", "0", "042", "doi:10.7910/X", "4 2"].map(
      dataverseFacts.validTarget,
    ),
  ).toEqual([true, true, false, false, false, false]);
});
