# faceboard

A display with a face where your AI presents. Your assistant pushes its own
boards to the screen (weather, schedules, maps) and explains them with a
face, large captions and buttons. No external server, cloud storage or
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


A display without a voice control shows the Faceboard name and a still face.
The wake guide appears only when an overlay button registers voice control
(`icon: "microphone"` or `id: "microphone"`). Disabled or active-call controls
count as registered. Removing the control hides the guide again.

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
## Persistent controls and captions

An adapter can keep controls and a caption on every screen. Faceboard does
not add voice controls by itself. Each button has a text label and a unique
ID. Use short labels so the controls fit in the lower-right corner.
For an icon-only microphone, use `{id:"microphone",label:"マイク",enabled:true,icon:"microphone"}` in the overlay buttons, not the screen answer buttons. The label is the accessible name; the button draws a microphone without emoji fonts.

- `GET /overlay` returns `{caption,buttons,avatar,revision}`.
- `POST /overlay` updates only the supplied fields. Set `caption` to a string
  (up to 2,000 characters) to show it on every screen. Set it to `""` to hide
  the caption, or `null` to use the current screen caption. Send cumulative text or short phrases. The overlay shows the latest short phrase (up to 24 Unicode characters), not a scrolling transcript, in a fixed-width left-aligned box with large type above the bottom edge, so phrase-length changes do not sway it left or right; re-sending the same caption does not redraw it. The complete current value remains in GET /overlay.
- Set `avatar` to a Board JSON v1 or v2 board to show a small drawing in
  the lower-left corner. It uses a transparent canvas and supports Board
  JSON animations. Set it to `null` to hide it. Faceboard has no default
  avatar drawing.
- Set `buttons` to an array of up to six `{id,label,enabled}` objects with optional `icon: "microphone"`. Use
  unique IDs of 1–40 letters, digits, underscores or hyphens. Labels are
  1–120 characters. Set `enabled` to true or false. Use `[]` to remove all
  persistent controls.
- `POST /overlay/press` takes `{id,revision}`. A valid press disables that
  button and changes the revision. A stale revision or disabled button is
  rejected. A button press does not change the board or the answer buttons.
- `GET /overlay/wait?timeout=30` returns one action as `{id}`, or
  `{reason:"timeout"}`. Each action is delivered once in order. There are at
  most 16 waiters and six pending actions. A new `buttons` update clears
  any undelivered actions, even if the new buttons are the same. An adapter
  can re-enable a button after it handles the action. A caption or avatar update
  does not change the control revision or the pending actions.
- Use the same `X-Faceboard: 1` header for writes and waits. Writes also need
  JSON content type. The `overlay` SSE event sends the full snapshot on
  connection and after each update.

Persistent controls and captions survive screen changes and browser
reconnections. A server restart resets them and clears pending actions.
Adapters must restore their controls after a restart. The old screen-specific
caption and answer API still works. Actions delivered to an adapter cannot
be canceled by Faceboard.

## Screen interactions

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

### Short notice

Send a short notice to the same caption area. It shows for two seconds.
A new notice replaces the old one. The current caption continues to update
and comes back if it has not expired. A notice is never saved or replayed.

```sh
curl -X POST http://127.0.0.1:2525/notice \
  -H 'X-Faceboard: 1' -H 'Content-Type: application/json' \
  -d '{"text":"音量 85%"}'
```

The text can have up to 120 characters. Faceboard does not read or change
device volume. The device sends its real volume as text.

Connection messages also use the same caption area. Connection errors take
priority over a notice or spoken text. The status is still read by a screen
reader. When the connection returns, the current caption is shown again.

### Local settings

**会話を引き継ぐ（Gemini）** controls carryover for subsequent calls on a
compatible Gemini adapter. It defaults on, but does not by itself enable
the adapter's opt-in memory. Off pauses loading and adding recent call
history without deleting previously retained, unexpired history.
The preference persists beside other display preferences when using a state
file. The same-origin adapter reads it from `GET /conversation-memory` with
the `X-Faceboard: 1` header; the settings switch updates it using
`POST /settings` with `{"action":"conversationMemory","enabled":false}`
(or true). An in-progress call retains its current setting.


The gear at the bottom left opens the same settings screen on each device.
The screen works without Internet access as long as the local Faceboard
server is running. Unsupported device actions are disabled.

To enable device operations, pass an absolute path to the reviewed local
settings adapter:

```sh
faceboard serve --settings-command /home/user/.local/bin/faceboard-settings
```

The adapter receives one JSON request on standard input and returns one
JSON response on standard output. Faceboard does not run network or
system commands itself. The allowed actions are `status`, `scan`,
`connect`, `kiosk`, and `restart`. Wi-Fi credentials are sent only
to the local adapter via stdin, and are not saved by Faceboard.
The adapter must run as the desktop user, not root. Do not expose the
server outside the local device. The OS-specific adapter lives in
[faceboard-setup](https://github.com/freddiefujiwara/faceboard-setup).

When a device has a separate browser launcher, pass the same absolute
mode file to the server with `--display-mode-file`. A kiosk launch hides
the mouse cursor across the entire Faceboard screen, while a normal
window keeps the cursor. Missing or invalid mode files keep the kiosk
default. A normal display without this option keeps its mouse cursor.

### Return home after a voice call

In Settings, turn on **通話終了時にホームへ戻る** to show the waiting face after a call. Turn it off to keep the last board. This is off by default and is saved beside the screen state. The voice control uses id `microphone`: a label of `×` during a call, then an enabled microphone icon when ready for the next call. That transition returns home when enabled; a caption or an idle face status alone does not.

### Theme

In Settings, select **OSテーマ → ダーク** for a neutral near-black display with near-white text, or **ライト** for the usual light display. When the device settings adapter supports it, this changes the operating system theme (on Ubuntu, the GNOME color scheme and GTK theme) and Faceboard follows the OS theme; the saved choice beside the screen state is only a first-paint cache and the fallback for standalone displays. Boards sent to the display keep their own colors.

### Update inventory

In Settings, select **アップデート → 確認** to inspect current
versions and available candidates. The optional setup adapter performs
the check on demand and separates user tools (npm and mise) from the
administrator OS, APT and SDK inventory. The local APT cache is not
refreshed. This check never installs, updates, or restarts anything.
Missing versions and failed queries are shown as unknown.

### Optional Gemini Live provider

The separately installable [Faceboard Gemini adapter](providers/gemini/)
uses the existing local HTTP and overlay API. It is not part of the
Faceboard server or its runtime dependencies. On a supported Linux
device, Faceboard Setup provides the provider selection and private
key storage for Muse and Gemini Live.

### Browser control and custom control servers

Assistants send browser intent to the local server; only the server talks
to Chromium over one persistent CDP connection:

```sh
curl -X POST http://127.0.0.1:2525/browser \
  -H 'X-Faceboard: 1' -H 'Content-Type: application/json' \
  -d '{"action":"snapshot","actor":"gemini"}'
```

Actions are `open`, `tabs`, `switch`, `home`, `snapshot`, `click`, `fill`,
`scroll`, `upload` and `screenshot`. Elements are addressed by the stable
numbers from a snapshot; later snapshots return only added, changed and
removed elements. Add `"async":true` to get an immediate acceptance and
the result as a `browser` event on `GET /events`; page changes also arrive
there as snapshot diffs, without polling. Operations from different actors
(`gemini`, `claude`, `custom`, …) are serialized and logged with the actor
name to the browser log beside the state file.

Safety rules live in the server: submit/purchase/delete clicks and uploads
wait for the on-screen Yes/No confirmation, password and payment fields
are never filled, CAPTCHA pages are handed back to the user, uploads are
limited to the Downloads/Pictures/Documents folders, and the faceboard tab
itself cannot be operated. URL query strings are never returned or logged.

The Chromium profile must be launched with `--remote-debugging-port=0`;
pass each profile directory with `--browser-profile-dir` so the server can
discover the random loopback DevTools endpoint from `DevToolsActivePort`.
No fixed debugging port is exposed, and 2525 stays loopback-only.

In Settings, the connection choice includes **Custom** next to Muse and
Gemini Live. Register a control server (`wss://…`) and a token there and
faceboard dials out to it, so a remote agent can drive the browser without
any inbound port. The wire protocol is JSON messages:

- faceboard → server: `{"type":"auth","token":"…"}` then
  `{"type":"hello","capabilities":[…],"browser":{…}}`
- server → faceboard: `{"type":"browser","id":"…","request":{"action":"snapshot"}}`
- faceboard → server: `{"type":"result","id":"…","ok":true,"result":{…}}`
  and realtime `{"type":"event","event":{…}}` for snapshot diffs,
  navigation and tab changes.

The token is stored only in the local preferences file (mode 0600) and is
never returned by the settings API. Switching back to Muse or Gemini Live
disconnects the custom server; the registration is kept for next time.
