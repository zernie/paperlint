/**
 * The token of an artifact host. 🔴 THE TOKEN IS AN INPUT, AND ONLY AN INPUT: read from the
 * environment through `env`, handed to the adapter, never printed. Its variable is named the way
 * `submission` names a site's (`src/domain/portal-token.ts`); the site-less one is refused by name.
 */
import { lookUpToken } from "./domain/portal-token.ts";
import { err, ok, type Result } from "./domain/result.ts";
import type { ArtifactHost } from "./ports/artifact-host.ts";

/** A host's token works wherever the host does: it has no sites to tell apart. */
export const neverSiteOnly = (): boolean => false;

/** The token for `host`, read through `env`; the lines that say how to set it when it is not. */
export function tokenFor(
  host: ArtifactHost,
  d: { readonly env: (name: string) => string | undefined },
): Result<string, readonly string[]> {
  const t = lookUpToken(
    {
      variable: host.token.variable,
      shared: null,
      siteOnly: neverSiteOnly,
      siteLess: host.token.siteLess,
    },
    d.env,
  );
  if (t.ok) return ok(t.value.token);
  return err([
    t.error.kind === "site-less"
      ? `${host.token.siteLess} is set but not read: set ${host.token.variable} instead`
      : `no token: ${host.token.variable} is not set`,
    `  1. make one: ${host.token.help}`,
    `  2. set it in your environment — never paste it into a chat: export ${host.token.variable}=<the token>`,
  ]);
}
