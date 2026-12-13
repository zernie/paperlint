/**
 * Harvard Dataverse, as facts: no request behind any of them, and no import of `effect`, so the hook
 * and a dry run read them without loading the module that talks to the host (`host.io.ts`).
 *
 * The base URL is pinned: this adapter speaks to one installation, Harvard's, whose answers were
 * measured (`cassette/README.md`). Its token variable is named after that site.
 */
import type { HostFacts } from "../../ports/artifact-host.ts";

/** The one installation this adapter talks to, and the collection it makes drafts in. */
export const DATAVERSE = {
  base: "https://dataverse.harvard.edu",
  collection: "harvard",
} as const;

/** The dataset's page for its persistent id: what the record's url holds. */
export const landingOf = (persistentId: string): string =>
  `${DATAVERSE.base}/dataset.xhtml?${new URLSearchParams({ persistentId }).toString()}`;

/** The persistent id a dataset page's url names; null for any other url. */
const persistentIdOf = (url: string): string | null => {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  return u.origin === DATAVERSE.base && u.pathname === "/dataset.xhtml"
    ? u.searchParams.get("persistentId")
    : null;
};

export const dataverseFacts: HostFacts = {
  can: {
    upload: true,
    create: true,
    reviewLink: true,
    unpacks: true,
    hashes: ["sha256", "md5"],
  },
  drafts: `${DATAVERSE.base}/dataverseuser.xhtml?selectTab=dataRelatedToMe`,
  collection: DATAVERSE.collection,
  unit: "dataset",
  validTarget: (node) => /^[1-9]\d*$/u.test(node),
  token: {
    variable: "DATAVERSE_TOKEN_DATAVERSE_HARVARD_EDU",
    siteLess: "DATAVERSE_TOKEN",
    help: `${DATAVERSE.base}/dataverseuser.xhtml?selectTab=apiTokenTab (your account → API Token)`,
  },
  targetOf: persistentIdOf,
};
