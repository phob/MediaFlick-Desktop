// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

export type LocaleOverride = {
  active: boolean,
  sourceLabel: string | null,
  locale: string | null,
  entries: { [key in string]: string },
  parseError: string | null,
};

export type ApiI18nRoutes = {
  "GET /api/i18n/override": { params: null, body: null, kind: "json", response: LocaleOverride },
};
