# packages/forms

Boshi's manual-entry forms (ADR-008): each form's FHIR `Questionnaire`, and a pure function that turns a completed `QuestionnaireResponse` into the FHIR records it stands for, as one transaction `Bundle`.

The functions have no side effects and no Medplum client, so the same code can run in the family web app today and in a Medplum bot later.

- `vision-prescription.ts`: glasses or contact lens prescription → `VisionPrescription` + `Encounter` + `Provenance`, keeping the `QuestionnaireResponse`.

It ships as TypeScript source: Node 26 and Vite run it directly, so there is no build step.

```sh
npm test -w @boshi/forms
```
