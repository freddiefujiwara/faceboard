// Outbound connection to a registered custom control server.
//
// The faceboard server dials out (wss), so 2525 stays loopback-only.
// The control server sends browser intent; execution and every safety
// rule stay here. Results and realtime browser events (snapshot diffs,
// navigation, tab changes) go back over the same socket, so a remote
// agent such as Dot needs no extra round trips through the relay.

const error = (status, message) => Object.assign(new Error(message), {status});
export const CONTROL_ACTIONS = ['open', 'tabs', 'switch', 'home', 'snapshot', 'click', 'fill', 'scroll', 'upload', 'screenshot'];

export function controlInput(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw error(400, 'Invalid control setting');
  if (typeof value.url !== 'string' || value.url.length > 2048) throw error(400, 'Invalid control server URL');
  let url; try { url = new URL(value.url); } catch { throw error(400, 'Invalid control server URL'); }
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'wss:' && !(local && url.protocol === 'ws:')) throw error(400, 'Control server must use wss');
  if (url.username || url.password) throw error(400, 'Invalid control server URL');
  if (typeof value.token !== 'string' || value.token.length > 512 || /[\x00-\x1f\x7f]/.test(value.token)) {
    throw error(400, 'Invalid control token');
  }
  return {url: url.href, token: value.token};
}

export function createControlClient(options = {}) {
  const browser = options.browser;
  const publish = options.publish ?? (() => {});
  const log = options.log ?? (() => {});
  const connect = options.connect ?? (url => new WebSocket(url));
  const reconnectMs = options.reconnectMs ?? 2000;
  let socket = null, config = null, timer = null, stopped = true, attempts = 0;

  const status = () => ({
    configured: !!config,
    connected: !!socket,
    url: config ? new URL(config.url).origin + new URL(config.url).pathname : null,
    tokenConfigured: !!config?.token,
  });
  function send(value) {
    if (socket?.readyState === 1) socket.send(JSON.stringify(value));
  }
  function dial() {
    if (stopped || !config) return;
    const ws = connect(config.url);
    ws.addEventListener('open', () => {
      socket = ws; attempts = 0;
      send({type: 'auth', token: config.token});
      send({type: 'hello', capabilities: CONTROL_ACTIONS, browser: browser.status()});
      publish({type: 'control', connected: true});
      log({actor: 'custom', action: 'control-connect', phase: 'ok'});
    });
    ws.addEventListener('message', async event => {
      let message; try { message = JSON.parse(event.data); } catch { return; }
      if (message?.type !== 'browser' || typeof message.id !== 'string' || message.id.length > 80) return;
      try {
        const result = await browser.run({...message.request, actor: 'custom'});
        send({type: 'result', id: message.id, ok: true, result});
      } catch (err) {
        send({type: 'result', id: message.id, ok: false, error: err.message});
      }
    });
    const retry = () => {
      if (socket === ws) socket = null;
      if (stopped) return;
      publish({type: 'control', connected: false});
      attempts++;
      timer = setTimeout(dial, Math.min(reconnectMs * attempts, 30000));
      timer.unref?.();
    };
    ws.addEventListener('close', retry);
    ws.addEventListener('error', () => ws.close());
  }
  return {
    status,
    // Realtime browser events are forwarded as they happen.
    event: event => send({type: 'event', event}),
    configure(value) {
      config = value ? controlInput(value) : null;
      stopped = !config;
      clearTimeout(timer);
      socket?.close(); socket = null;
      attempts = 0;
      dial();
      return status();
    },
    close() {
      stopped = true;
      clearTimeout(timer);
      socket?.close(); socket = null;
    },
  };
}
