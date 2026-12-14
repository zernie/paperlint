/**
 * Harvard Dataverse as the `ArtifactHost` port: a draft dataset made blind, the artifact uploaded
 * whole, one anonymized reviewer link. Everything that changes if Dataverse's API does lives in this
 * folder; `cassette/README.md` says which answers were measured.
 *
 * 🔴 `effect` LOADS ONLY WHEN A REQUEST IS MADE. The facts (`facts.ts`) are static; every method
 * imports `host.io.ts` — the one module that imports `effect` — on its first call. The hook and a
 * dry run read the facts and never load it (`index.test.ts` holds this).
 */
import type { ArtifactHost } from "../../ports/artifact-host.ts";
import { dataverseFacts } from "./facts.ts";

export { DATAVERSE, dataverseFacts, landingOf } from "./facts.ts";

/** The requests, from the module that imports `effect`: loaded on the first request only. */
const load = async () => (await import("./host.io.ts")).dataverseIo();

/** The adapter: its facts now, its requests from `io` when the first is made (a test passes its own). */
export const dataverseHost = (
  io: () => Promise<Awaited<ReturnType<typeof load>>> = load,
): ArtifactHost => ({
  ...dataverseFacts,
  read: async (where, token) => (await io()).read(where, token),
  upload: async (u, token) => (await io()).upload(u, token),
  create: async (m, token) => (await io()).create(m, token),
  link: {
    read: async (t, token) => (await io()).link.read(t, token),
    make: async (t, token) => (await io()).link.make(t, token),
    view: async (linkToken) => (await io()).link.view(linkToken),
  },
});
