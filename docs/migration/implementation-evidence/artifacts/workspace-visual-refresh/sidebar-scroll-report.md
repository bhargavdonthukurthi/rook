# Desktop sidebar scroll fix

Changed only frontend/src/design-system/tokens.css in this pass.

Root cause: the grid sidebar stretched with the long main-content row and had no viewport-bound sticky/scroll sizing.

Desktop-only (min-width 840px) fix:
- sticky at top 0, align-self start, height 100dvh and min-height 0;
- outer vertical scrolling and contained overscroll for exceptionally short viewports;
- brand/account footer do not shrink;
- middle navigation flexes into remaining height, permits shrinking via min-height 0, and scrolls independently;
- align-content start preserves natural compact navigation row heights instead of stretching them across free space.

Existing footer auto margin keeps the footer at the bottom; mobile sidebar hiding and dialog navigation remain unchanged.

Checks: Prettier --check passed. Scoped comparison against the pre-edit file confirms a single addition-only desktop CSS block and no trailing whitespace. No other source, package, environment, backend or Git/index/HEAD changes. Root owns actual desktop scroll, short-viewport and mobile integration regression.
