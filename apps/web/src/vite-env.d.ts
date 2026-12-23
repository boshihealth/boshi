/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Medplum API address. Defaults to http://localhost:8103/ (the deploy stack's default). */
  readonly VITE_MEDPLUM_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
