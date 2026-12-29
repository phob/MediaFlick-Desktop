// Generated from src/shell/cef/api/wire.rs by `just wire-types`. Do not edit.

export type Highlight = {
  title: string,
  text: string,
};

export type ReleaseHighlights = {
  version: string,
  highlights: Array<Highlight>,
};
