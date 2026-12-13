/**
 * The citation metadata of a dataset paperlint makes on Dataverse: the title and description given,
 * and an author and contact that are always Anonymous, never the account's.
 */
import type { BlindMeta } from "../../domain/blind-artifact.ts";

/** The author and contact every dataset gets: never the account's. */
export const ANONYMOUS = "Anonymous";
export const ANONYMOUS_EMAIL = "anonymous@example.com";
const SUBJECT = "Computer and Information Science";

/** A primitive or compound citation field, in the shape the native API takes. */
const prim = (typeName: string, value: string) => ({
  typeName,
  multiple: false,
  typeClass: "primitive",
  value,
});
const compound = (
  typeName: string,
  value: Readonly<Record<string, unknown>>,
) => ({
  typeName,
  multiple: true,
  typeClass: "compound",
  value: [value],
});

/** The dataset's citation metadata: the title and description given, everything else fixed. */
export const datasetJson = (m: BlindMeta): string =>
  JSON.stringify({
    datasetVersion: {
      metadataBlocks: {
        citation: {
          fields: [
            prim("title", m.title),
            compound("author", { authorName: prim("authorName", ANONYMOUS) }),
            compound("datasetContact", {
              datasetContactName: prim("datasetContactName", ANONYMOUS),
              datasetContactEmail: prim("datasetContactEmail", ANONYMOUS_EMAIL),
            }),
            compound("dsDescription", {
              dsDescriptionValue: prim("dsDescriptionValue", m.description),
            }),
            {
              typeName: "subject",
              multiple: true,
              typeClass: "controlledVocabulary",
              value: [SUBJECT],
            },
          ],
        },
      },
    },
  });
