// One WebSocket per page leaves the browser's HTTP connection pool free.
// A new subscription also acts as a barrier for an explicit refresh after a command.
export function stateStream({ ticket, read, accept, disconnected, Socket = WebSocket, origin = location.origin }) {
  const url = new URL('/api/stream', origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new Socket(url.href, 'omp.v2.' + ticket);
  let open = false, stopped = false, pending = null, request = 0, last = 0, view = '';
  let timer = setTimeout(failed, 10000);
  function close() {
    stopped = true;
    open = false;
    clearTimeout(timer);
    ws.close();
    pending?.resolve(false);
    pending = null;
  }
  function failed() {
    if (stopped) return;
    close();
    disconnected();
  }
  function refresh(poll = false) {
    if (!open) return false;
    const frame = read();
    if (poll && view === frame.session && Date.now() - last < 30000) return true;
    view = frame.session;
    // A newer request supersedes outstanding ones. All callers wait until that
    // request lands, even if the user changes views while a send is in flight.
    if (!pending) {
      let resolve;
      const done = new Promise(r => { resolve = r; });
      pending = { resolve, done };
      timer = setTimeout(failed, 15000);
    }
    last = Date.now();
    const { done } = pending;
    try { ws.send(JSON.stringify({ ...frame, request: ++request })); } catch { failed(); }
    return done;
  }
  ws.onopen = () => {
    if (stopped) return;
    clearTimeout(timer);
    open = true;
    refresh();
  };
  ws.onmessage = event => {
    if (!open) return;
    try {
      const reply = JSON.parse(event.data);
      // Ignore pushes queued for an earlier view, including a response to
      // the subscription that an explicit refresh just replaced.
      if ((pending || reply.request != null) && reply.request !== request) return;
      if (read().session !== view) { refresh(); return; }
      accept(reply, view);
      last = Date.now();
      clearTimeout(timer);
      pending?.resolve(true);
      pending = null;
    } catch { failed(); }
  };
  ws.onerror = ws.onclose = failed;
  return { close, refresh, get active() { return open; } };
}
