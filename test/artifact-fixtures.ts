/**
 * What the `paperlint artifact` tests share: a fake host that records what it was asked and answers
 * with what a test gives it.
 */
import type { ArtifactHost } from "../src/ports/artifact-host.ts";

/** What the fake host can do, unless a test says otherwise: upload, like OSF. */
export const CAN: ArtifactHost["can"] = {
  upload: true,
  create: false,
  reviewLink: false,
  unpacks: false,
  hashes: ["sha256", "md5"],
};

/** A host that holds `held`, recording what it was asked. */
export function fakeHost(
  held: Held,
  asked: string[],
  can: ArtifactHost["can"] = CAN,
): ArtifactHost {
  return {
    can,
    drafts: null,
    collection: null,
    unit: "project",
    validTarget: () => true,
    token: {
      variable: "H_TOKEN_H",
      siteLess: "H_TOKEN",
      help: "h.example/tokens",
    },
    targetOf: (url) => (url.startsWith("https://h.example/") ? "proj" : null),
    read: (where, token) => {
      asked.push(`read ${where.file} ${String(where.id)} ${String(token)}`);
      return Promise.resolve(held);
    },
    upload: (u, token) => {
      asked.push(
        `upload ${u.target} ${u.name} ${String(u.bytes.length)} ${token}`,
      );
      return Promise.resolve(held);
    },
  };
}
export type Held = Awaited<ReturnType<ArtifactHost["read"]>>;
