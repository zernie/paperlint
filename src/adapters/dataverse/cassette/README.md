# Dataverse cassette

Answers to the requests `paperlint artifact upload|link|show` sends to Harvard Dataverse, replayed by
`host.test.ts` from a local server on 127.0.0.1 and parsed by the adapter's real schemas: no test
reaches Dataverse.

The behaviour was measured on Harvard Dataverse 6.12.1 on 2026-12-13, on test datasets made and then
deleted: a plain zip sent to `add` is unpacked into its entries; a zip wrapped in a zip keeps the
inner zip whole, with `checksum {type: "MD5", value}` equal to the inner zip's local MD5; `replace`
answers a file with a new id; `previewUrl` answers `{link, token, roleAssignment}`, the same keys for
an anonymized and a plain link. The bodies here carry the keys those measurements name, inside the
native API's envelope (`{"status": "OK", "data": …}`, `{"status": "ERROR", "message": …}`), trimmed
to what the adapter parses; the rest of each body is written from the Dataverse 6.12 API guide.
Every id, persistent id, token and storage value is a fake of the same type; the MD5 is that of the
15 bytes `artifact bytes\n`, which the tests upload.

| file                                   | request                                                                | HTTP | how                                               |
| -------------------------------------- | ---------------------------------------------------------------------- | ---: | ------------------------------------------------- |
| `create-201.json`                      | `POST /api/dataverses/harvard/datasets`                                |  201 | measured keys `id`, `persistentId`                |
| `add-200.json`                         | `POST /api/datasets/<id>/add`, a wrapped zip                           |  200 | measured: one file, the inner zip, MD5            |
| `add-unpacked.json`                    | `POST /api/datasets/<id>/add`, a plain zip                             |  200 | measured behaviour: its entries instead           |
| `replace-200.json`                     | `POST /api/files/<id>/replace`                                         |  200 | measured: a new file id, the same name            |
| `preview-200.json`                     | `POST` and `GET /api/datasets/<id>/previewUrl`                         |  200 | measured keys                                     |
| `private-version.json`                 | `GET /api/datasets/privateUrlDatasetVersion/<token>?returnOwners=true` |  200 | measured: no author or contact key of the account |
| `dataset-empty.json`                   | `GET /api/datasets/<id>`                                               |  200 | **from the guide**, not recorded                  |
| `dataset-one-file.json`                | `GET /api/datasets/<id>`                                               |  200 | **from the guide**, not recorded                  |
| `file-900001.json`, `file-900002.json` | `GET /api/files/<id>`                                                  |  200 | **from the guide**, not recorded                  |
| `preview-404.json`                     | `GET /api/datasets/<id>/previewUrl`, none made                         |  404 | **from the guide**, not recorded                  |
| `error-401.json`                       | any request with a bad token                                           |  401 | **from the guide**, not recorded                  |

To record one: make a test dataset with a token of your own, `curl -sS -H "X-Dataverse-key: …" -o <file> '<url>'`,
replace every identifying value with a fake of the same type, and delete the dataset.
