/**
 * Dataverse's answers, parsed into what the `ArtifactHost` port returns. Pure. Every answer of the
 * native API is an envelope, `{"status":"OK","data":…}` or `{"status":"ERROR","message":…}`; the
 * shapes inside are checked against `cassette/` (README there says which were recorded).
 */
import { z } from "zod";
import { err, ok, type Result } from "../../domain/result.ts";
import type {
  HostedFile,
  HostFailure,
  ReviewLink,
} from "../../ports/artifact-host.ts";

/** One file of a dataset version, as `add`, `replace`, `GET /api/files/<id>` and a version list it. */
const FileMeta = z.object({
  label: z.string(),
  dataFile: z.object({
    id: z.number().int(),
    filename: z.string(),
    checksum: z.object({ type: z.string(), value: z.string() }).optional(),
  }),
});
export type FileMeta = Readonly<z.infer<typeof FileMeta>>;

const Envelope = <T extends z.ZodType>(data: Readonly<T>) =>
  z.object({ status: z.literal("OK"), data });

const Failed = z.object({ status: z.literal("ERROR"), message: z.string() });

const Created = Envelope(
  z.object({ id: z.number().int(), persistentId: z.string().min(1) }),
);
const Files = Envelope(z.object({ files: z.array(FileMeta) }));
const OneFile = Envelope(FileMeta);
const Dataset = Envelope(
  z.object({
    id: z.number().int(),
    latestVersion: z.object({
      datasetPersistentId: z.string().min(1),
      files: z.array(FileMeta),
    }),
  }),
);
export type DatasetData = z.infer<typeof Dataset>["data"];
const Link = Envelope(z.object({ link: z.url(), token: z.string().min(1) }));

/**
 * A status that is no success, as a failure, with Dataverse's own `message` and nothing else of the
 * answer (`scrub` takes the token out of it, should the host ever echo one).
 */
export const statusFailure = (
  status: number,
  body: unknown,
  scrub: (text: string) => string,
): HostFailure | null =>
  status >= 200 && status < 300 ? null : failureOf(status, body, scrub);

/** A status that is no success, as a failure: `statusFailure` for a status known to be one. */
export function failureOf(
  status: number,
  body: unknown,
  scrub: (text: string) => string,
): HostFailure {
  const said = Failed.safeParse(body);
  const detail = `HTTP ${String(status)}${said.success ? `: ${scrub(said.data.message)}` : ""}`;
  if (status === 401 || status === 403)
    return {
      kind: "refused",
      detail: `${detail} (Dataverse refused the token, or it lacks the permission)`,
    };
  return { kind: status === 404 ? "not-found" : "refused", detail };
}

const malformed = (status: number, what: string): HostFailure => ({
  kind: "malformed",
  detail: `HTTP ${String(status)}: the answer is not ${what}`,
});

/** One answer: its status and parsed body (undefined when it was not JSON). */
export interface Answer {
  readonly status: number;
  readonly body: unknown;
}

/** What `parse` needs of a schema: its safe parse, into `T`. */
interface Parses<T> {
  readonly safeParse: (x: unknown) => Readonly<z.ZodSafeParseResult<T>>;
}

const parse =
  <T>(schema: Parses<T>, what: string) =>
  (a: Answer, scrub: (text: string) => string): Result<T, HostFailure> => {
    const bad = statusFailure(a.status, a.body, scrub);
    if (bad !== null) return err(bad);
    const r = schema.safeParse(a.body);
    return r.success ? ok(r.data) : err(malformed(a.status, what));
  };

/** The hash a file's checksum is, by kind; null for a kind the port does not read. */
const hashOf = (m: FileMeta, kind: string): string | null =>
  m.dataFile.checksum?.type === kind ? m.dataFile.checksum.value : null;

/** One file of a dataset as the port's hosted file, on the page `url`. */
export const hosted = (m: FileMeta, url: string): HostedFile => ({
  id: String(m.dataFile.id),
  url,
  md5: hashOf(m, "MD5"),
  sha256: hashOf(m, "SHA-256"),
});

export const parseCreated = parse(Created, "a dataset made");
export const parseFiles = parse(Files, "a list of files added");
export const parseFile = parse(OneFile, "a file");
export const parseDataset = parse(Dataset, "a dataset");
export const parseLink = parse(Link, "a preview url");

/** The file a write answered with: the one called `name` (a host that unpacked the zip has none). */
export const fileNamed = (
  files: readonly FileMeta[],
  name: string,
): FileMeta | undefined => files.find((f) => f.dataFile.filename === name);

/** The preview url as the port's link. */
export const reviewLinkOf = (
  d: Readonly<z.infer<typeof Link>["data"]>,
): ReviewLink => ({
  link: d.link,
  token: d.token,
});
