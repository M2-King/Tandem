// Connection to the local runtime: authenticated HTTP requests plus one
// WebSocket for live events. The socket reconnects on its own; listeners can
// follow its state ('connecting' | 'connected' | 'disconnected').
//
// resume: the runtime said (hello) it keeps terminals and runs for a window
// whose connection dropped (Tandem on an SSH server without the full tools,
// runtime/remote/lite.py), so they wait for the connection instead of ending.
// A ping every 25 s keeps an idle connection from being dropped on the way
// (routers, SSH); its answer gives the round trip (latency, onLatency), which
// a project on an SSH server shows beside the server's name.

export class RuntimeClient {
  constructor({ token, socket = true }) {
    this.token = token;
    this.listeners = new Set();
    this.stateListeners = new Set();
    this.state = 'connecting';
    this.socket = null;
    this.retry = 0;
    this.resume = false;
    this.pinger = null;
    this.latency = null; // ms, the round trip (the middle of the last three pings)
    this.samples = [];
    this.latencyListeners = new Set();
    // On iPad there is no runtime process to connect to: Python runs in the page.
    if (socket) this.connect();
  }

  // body: an object (sent as JSON) or raw bytes (ArrayBuffer, typed array or Blob).
  async api(path, { method = 'GET', body, signal } = {}) {
    const raw = body instanceof ArrayBuffer || ArrayBuffer.isView(body) || (typeof Blob !== 'undefined' && body instanceof Blob);
    let response;
    try {
      response = await fetch(path, {
        method,
        headers: {
          'x-tandem-token': this.token,
          ...(body ? { 'content-type': raw ? 'application/octet-stream' : 'application/json' } : {}),
        },
        body: body ? (raw ? body : JSON.stringify(body)) : undefined,
        cache: 'no-store',
        signal,
      });
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      throw new Error('The Tandem runtime is not reachable. Is it still running?');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || `The runtime refused the request (${response.status}).`);
    return data;
  }

  connect() {
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const socket = new WebSocket(`${scheme}://${window.location.host}/ws?token=${encodeURIComponent(this.token)}`);
    this.socket = socket;
    this.setState(this.retry ? 'disconnected' : 'connecting');
    socket.onopen = () => {
      this.retry = 0;
      clearInterval(this.pinger);
      const ping = () => this.send({ type: 'ping', t: performance.now() });
      this.pinger = setInterval(ping, 25000);
      this.samples = [];
      this.setState('connected');
      // The first readings once the page has done loading (its first requests
      // keep the connection busy, which isn't the network's round trip).
      setTimeout(ping, 2000);
      setTimeout(ping, 6000);
    };
    socket.onmessage = (e) => {
      let event;
      try {
        event = JSON.parse(e.data);
      } catch {
        return;
      }
      if (event.type === 'hello') this.resume = !!event.resume;
      if (event.type === 'pong' && typeof event.t === 'number') {
        // The middle of the last three readings: one slow moment doesn't count.
        this.samples = [...(this.samples || []).slice(-2), Math.max(0, Math.round(performance.now() - event.t))];
        const sorted = [...this.samples].sort((a, b) => a - b);
        this.latency = sorted.length === 3 ? sorted[1] : sorted[0];
        this.latencyListeners.forEach((fn) => fn(this.latency));
      }
      this.listeners.forEach((fn) => fn(event));
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      clearInterval(this.pinger);
      this.setState('disconnected');
      this.retry += 1;
      setTimeout(() => this.connect(), Math.min(5000, 600 * this.retry));
    };
  }

  setState(state) {
    if (this.state === state) return;
    this.state = state;
    this.stateListeners.forEach((fn) => fn(state));
  }

  send(message) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onLatency(fn) {
    this.latencyListeners.add(fn);
    return () => this.latencyListeners.delete(fn);
  }

  onState(fn) {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  }
}
