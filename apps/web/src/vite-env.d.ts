/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Адрес API, например http://localhost:3000 */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
