# packages/phr

Export and import of health records as FHIR files (ADR-011), following HL7's draft Personal Health Record format: a FHIR Bundle (`.json`) or one record per line (`.phr`, NDJSON).

The functions have no side effects and no Medplum client; the web app does the reading and writing.

- `export.ts`: records → a `collection` Bundle with a cover page (`Composition`), or NDJSON.
- `parse.ts`: a file's text → its records and the people in it.
- `import.ts`: what to write for one member. Only health record types are ever written, so a file can't add logins or access rules.
- `write.ts`: write order, what is new, changed or already here, and the transactions.

```sh
npm test -w @boshi/phr
```
