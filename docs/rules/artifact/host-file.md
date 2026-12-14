# artifact/host-file

**Level:** error; silent for a paper without the file · **Reads:** the paper's host file
(`submission/artifact-host.json`) · **Reported on:** the first line of the paper's
`PIPELINE-STATUS.md`

## What it catches

A host file `paperlint artifact upload` could not read: not JSON, a key it does not know, or a field
of the wrong shape (a `version` other than `1`, an empty `host`, a `datasetId` that is not digits, an
`intent.startedAt` that is not an ISO instant in UTC, a `reviewLink.link` that is not a URL). The
fields are listed in [the upload page](../../artifact-upload.md). The rule reads the file with the
parser the command reads it with, so what lint accepts the command accepts.

## Why

The command writes the file and reads it before the next upload; a hand edit that breaks it, or a
misspelt key that would otherwise read as "not set", is found at lint time instead of as a refusal
the day of the upload.

## Examples

Failing — `datasetID` is not a key of the file:

```json
{ "version": 1, "host": "dataverse", "datasetID": "42" }
```

```text
papers/my-paper/PIPELINE-STATUS.md
  1:1  error  the host file submission/artifact-host.json cannot be read: the file: Unrecognized key:
              "datasetID" — `paperlint artifact upload` writes it and refuses to upload until it
              reads; correct the hand edit (its fields: docs/artifact-upload.md)  artifact/host-file
```

Passing — the file as the command writes it:

```json
{
  "version": 1,
  "host": "dataverse",
  "datasetId": "42",
  "persistentId": "doi:10.5072/FK2/ABC"
}
```

## Options

None.
