# UI conventions

The rules UI code is reviewed against: the homepage (`apps/homepage`) and the pages of the demos and the march lab
(`apps/*-demo`, `apps/march-lab`, `apps/demo-theme.css`). The general principles of `docs/standards/coding.md`
apply here too.

## Text and names

- Use `t()` for the homepage's own translatable copy, including accessible labels and image descriptions.
  Translate each key in all 17 files under `apps/homepage/i18n/locales`. The build rejects missing or empty
  translations of English keys. External card copy and language names come from their own localized data.
- The product name is never typed into UI code. The homepage writes `{siteName}` or `{localizedSiteName}` in its
  messages and fills them from `apps/brand.json` through `siteNameParams`; a demo that shows the name reads it from
  `apps/brand.json` in its Vite config, as `apps/lockstep-demo/vite.config.ts` does. The name and its translations
  change in that one file.

## Layout

- Homepage styles that depend on reading direction use logical properties (`margin-inline`, `padding-inline-start`,
  `inset-inline-end`, `border-inline-start`) rather than `left` / `right`, and icons that point along the reading
  direction are mirrored under `:dir(rtl)`: Arabic is served right to left. Physical sides are for decoration that does
  not follow the text, such as the corner marks.
- Import `apps/demo-theme.css` first in the outer demo page's entry stylesheet. Shared page styles belong there.
  Embedded clients and individual components can keep their own styles without importing the theme again.

## Interaction and accessibility

- A menu, popup or dialog opened from a control closes on Escape and returns focus to that control.
- Decorative motion is turned off under `prefers-reduced-motion: reduce`: transitions and smooth scrolling in CSS (the
  homepage's `main.css` does it globally), attention effects a page draws itself in script (the pulsing goal marker in
  `apps/grid-demo`). Motion that is what a demo demonstrates, such as units moving, stays.
