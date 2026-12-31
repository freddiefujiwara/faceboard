# Faceboard Gemini

A small optional voice client for Faceboard. It is a separate npm package.
It uses the same local display API as Muse. It does not modify Muse.
It opens Google Gemini Live only when you press the microphone.
It uses the Linux PulseAudio-compatible audio interface (PipeWire works).
The microphone and speaker must work. Install `pulseaudio-utils` if needed.

## Setup

Start Faceboard. Install this package in a separate user-level npm directory.
Use the Faceboard Setup voice installer to add the user service.
Then open Faceboard settings. Select Gemini Live, paste your own API key
and save. Switch back to Muse in settings. No key is sent to the browser
after saving. The saved file is private to your Linux user.

The default model is `gemini-live-1`. Google has a free tier, subject to
its limits. Your Google project and billing settings apply.
The app writes token counts from Google's usage reports to the service log. It does not log speech, keys or message contents. The token counts are Google's report fields, not a flat per-minute price.
The app disconnects after 45 seconds without speech or model output,
after ten minutes, on the close button, or on a connection error.
It does not open a microphone or a Google connection while idle.
The first version uses turn-based audio: while Gemini speaks, local
microphone audio is not forwarded to avoid speaker feedback.

The six Faceboard UI tools work with facts Gemini knows or that you
give it. This adapter has no access to your private Muse data,
calendar, account, or terminal. It cannot run shell commands.
Actual access to other personal services will need separate work.

## Protocol

- [Gemini Live WebSocket guide](https://ai.google.dev/gemini-api/docs/live-api/get-started-websocket)
- [Gemini Live tool guide](https://ai.google.dev/gemini-api/docs/live-tools)

## Test

```sh
npm ci
npm test
npm pack --dry-run
```

Tests use synthetic audio and a local/fake Gemini peer. They do not
contact Google or use a real API key. A real audio call on the Surface
needs a user-provided key and a working microphone and speaker.
