# Vendored Board JSON renderer

These modules are copied unchanged from `freddiefujiwara/board-json`
commit `79938fa112f9591f73239e9a9bc0085a574cd4a9` (the common
schema 1/2 renderer integrated in board-json PR #15).

They are vendored, rather than loaded from a mutable URL, so Faceboard
keeps working offline under its `script-src 'self'` CSP. Update by
re-copying `src/*.mjs` from a newer pinned board-json commit and
updating this notice; do not edit the vendored files in place.
