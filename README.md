# faceboard

A local display surface for an assistant. No external server, cloud storage or
authentication service. It uses `board-json` to draw boards. It loads the
initial face boards from `faceboard-ui`. Node.js 24+.

```sh
npm ci
node bin/faceboard.js serve --kiosk
# from another terminal:
node bin/faceboard.js show examples/yes-no.json
node bin/faceboard.js wait --timeout 30
node bin/faceboard.js idle
```

To use the published npm package:

```sh
npx faceboard serve --kiosk
```

From a checkout, use `node bin/faceboard.js` instead.
For plain display use `serve`, then open http://127.0.0.1:2525 in a browser.
`--kiosk`/ `--open` require a graphical session; set `--browser chromium`
if Chrome is not installed. All commands accept the same `--port`.
`serve --state-file /path/to/screen.json` selects the persistent state;
default is under the user's XDG state directory.

## Protocol

A plain [Board JSON v1](https://github.com/freddiefujiwara/board-json)
document or a faceboard v1 envelope is accepted by `show`. The envelope adds
layout, face state, caption and up to six button IDs/labels. See the example.

Faceboard 1.0.3 uses one full-screen Canvas. It shows the Board JSON you
send, or its initial face board if you send no board. The initial face is
drawn even before the server connection is ready. The face design lives in
`faceboard-ui`, not in the Faceboard source. Captions and answer
buttons remain separate HTML overlays.

The legacy layout values (`face`, `content`, `split`) are still accepted.
They no longer change the drawing area. The old HTML face and fixed split
view are gone. To show a face and other content side by side, send one
Board JSON board with both. The face state remains available to screen readers.
Board coordinates and supported primitive shapes follow the upstream spec.
Unknown shape types are ignored. Plain text wraps at the configured object width
and is clipped to that width and the canvas. An inline PNG, JPEG or WebP data URL
can be up to 2,000,000 characters; the HTTP request-body limit is 6,200,000 bytes.
Initial and user boards are both drawn by the common Board JSON renderer from
the pinned `board-json` npm package; a small adapter preserves the protocol above (including the
2,000,000-character image limit and the #111111 default color) instead of
applying the upstream validator's stricter image cap to user boards.
A fresh screen starts a new interaction. The first valid button press wins;
`wait` receives its ID once, even when the user presses before waiting.
Stale presses are rejected. A screen with unanswered buttons, or a buffered
answer not yet picked up by `wait`, rejects replacements with HTTP 409. If the
last waiter times out, the unanswered screen can be replaced. To intentionally
cancel a question, use `show --force`, `idle --force` or `POST /screen?force=1`.
A forced replacement notifies waiters with `screen_changed`. A restart restores
the last screen but starts a new interaction.

Use `faceboard thinking "処理中…"` to show a thinking face and progress caption
right away. It won't interrupt an active question. Use the existing `/status`
endpoint to update the face or caption on a screen you already own without
replacing its drawing or buttons.

CLI → POST /screen → server → SSE /events → browser. Browser buttons
POST /press → server → GET /wait. Status-only updates use POST /status,
with the current screen ID and face/caption patch (transient; does not rewrite the saved drawing). All mutation requests
require JSON and the `X-Faceboard: 1` header. The server binds loopback,
verifies Host and Origin, does not enable CORS, and rejects excessive input.
Only trusted local processes should run on the host.

The first vertical slice supports buttons, not arbitrary HTML, forms, voice
SDK integration or cloud history. Those features, and weather/recipe/map
widgets, are separate follow-up work. Face motion is a state indicator,
not synchronized audio lip movement.

```sh
npm test # 100% JS line/branch/function coverage gate
npx playwright install chromium --only-shell
npm run test:browser
npm pack --dry-run
```

## Future UI interoperability

Board JSON is the drawing format; it does not define user input. The first
vertical slice uses ordinary HTML buttons declared in a small envelope. Keep
this boundary so an A2UI renderer and a custom Board JSON drawing component
can coexist later without changing Board JSON or the local transport.

## License

[MIT](LICENSE).
