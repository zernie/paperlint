/**
 * A host that keeps a paper's reproduction artifact — the port `paperlint artifact upload|link|show`
 * talk through. Shaped by what the commands need (make a blind container, put one file there, read
 * one file's hashes back, make one reviewer link), not by any host's API; one adapter per host
 * (`src/adapters/osf/`, `src/adapters/dataverse/`), listed in one place, the root's `ARTIFACT_HOSTS`.
 * The rule `artifact/upload-current` never uses it: it reads the upload record.
 */
import type { BlindMeta } from "../domain/blind-artifact.ts";
import type { Result } from "../domain/result.ts";

/** A hash a host can give back for a file it holds. */
export type HashKind = "sha256" | "md5";

/** A file as the host holds it: its id there, its page, and the hashes the host gave. */
export interface HostedFile {
  readonly id: string;
  readonly url: string;
  readonly sha256: string | null;
  readonly md5: string | null;
}

/** Why the host gave no answer to use. The token never appears in `detail`. */
export interface HostFailure {
  readonly kind: "unreachable" | "refused" | "not-found" | "malformed";
  readonly detail: string;
}

/** Where a file was put, or is to be found: the record's url, the file's name, the host's id of it. */
export interface Where {
  readonly url: string;
  readonly file: string;
  readonly id: string | null;
}

/** An upload: the file, and the host's container for it (an OSF project's guid, a dataset's id). */
export interface Upload {
  readonly target: string;
  readonly name: string;
  /** What goes over the wire: the file, or the archive wrapping it where the host `unpacks`. */
  readonly bytes: Uint8Array;
  /** The file id the record holds for this container: replaced when the container still holds it. */
  readonly replaces: string | null;
}

/** A container the host made: its id (what `--node` names), its persistent id, its page. */
export interface Created {
  readonly target: string;
  readonly persistentId: string;
  readonly url: string;
}

/** A link that lets a reviewer see a draft: the url, and the token that is its key. */
export interface ReviewLink {
  readonly link: string;
  readonly token: string;
}

/** The reviewer link of a container: read the one it has (null: none), make one, see what it shows. */
export interface LinkPort {
  readonly read: (
    target: string,
    token: string,
  ) => Promise<Result<ReviewLink | null, HostFailure>>;
  /** Make the anonymized link; never replaces one. */
  readonly make: (
    target: string,
    token: string,
  ) => Promise<Result<ReviewLink, HostFailure>>;
  /** What a reviewer holding `linkToken` is served, as text, read without the account's token. */
  readonly view: (linkToken: string) => Promise<Result<string, HostFailure>>;
}

export interface ArtifactHost {
  /**
   * What this host's adapter can do: upload; make a container (`create`, then `--node` may be left
   * off); make a reviewer link (`reviewLink`: the host serves a blind review, so every upload to it
   * passes the leak guard first); and which hashes it reads back (none: cannot check).
   */
  readonly can: {
    readonly upload: boolean;
    readonly create: boolean;
    readonly reviewLink: boolean;
    /** The host unpacks a zip it is sent, so the command wraps the zip in one more to keep it whole. */
    readonly unpacks: boolean;
    readonly hashes: readonly HashKind[];
  };
  /** The page where the person finds the containers they made (a create that timed out); null for none. */
  readonly drafts: string | null;
  /** The collection a container is made in, as the person's yes names it; null when it cannot make one. */
  readonly collection: string | null;
  /** What one container is called in the words a command prints: `project`, `dataset`. */
  readonly unit: string;
  /** Whether `--node` is in the form this host's container ids take. */
  readonly validTarget: (node: string) => boolean;
  /** The environment variable the token is read from; the site-less one refused by name. */
  readonly token: {
    readonly variable: string;
    readonly siteLess: string;
    /** Where the author makes one, and with which permission, in the words the command prints. */
    readonly help: string;
  };
  /** The container `upload` puts a file in, read off a record's url (an OSF project's guid); null when none. */
  readonly targetOf: (url: string) => string | null;
  /** The file's hashes as the host holds them now; a token only where the file is not public. */
  readonly read: (
    where: Where,
    token: string | null,
  ) => Promise<Result<HostedFile, HostFailure>>;
  /** Put the file there: a new version of a file of the same name, else a new file. */
  readonly upload: (
    u: Upload,
    token: string,
  ) => Promise<Result<HostedFile, HostFailure>>;
  /** Make a blind container in `collection`; only where `can.create`. */
  readonly create?: (
    meta: BlindMeta,
    token: string,
  ) => Promise<Result<Created, HostFailure>>;
  /** Only where `can.reviewLink`. */
  readonly link?: LinkPort;
}

/** What a host is, without talking to it: what the hook and a dry run read; no network behind it. */
export type HostFacts = Pick<
  ArtifactHost,
  | "can"
  | "drafts"
  | "collection"
  | "unit"
  | "validTarget"
  | "token"
  | "targetOf"
>;
