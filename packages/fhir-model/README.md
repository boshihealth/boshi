# packages/fhir-model

Shared FHIR R4 code systems, value sets and helpers used across Boshi's apps and services: the Boshi namespace (`https://boshihealth.com/fhir/...`), manual-entry form codes, document types (LOINC), the `needs-review` tag, `meta.source` and source-ID identifier helpers, and plugin permission scopes.

It ships as TypeScript source: Node 26 and Vite run it directly, so there is no build step.

```sh
npm test -w @boshi/fhir-model
```
