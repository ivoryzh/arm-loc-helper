// The live twin's connection: when the page is served by arm_loc_helper/next_plugin.py inside IvoryOS
// Next, the plugin publishes every mirrored instrument's joints after each driver call. Anywhere else
// (a static server, the dev server) there is no such API, and nothing is retried.
import { isLiveState, type LiveState } from './twin';

export type LiveStatus = 'off' | 'connecting' | 'on';

/** Follow the plugin's state. `first` marks a state to take at once (a page just opened), not to play. */
export function connectLive(onState: (state: LiveState, first: boolean) => void, onStatus: (status: LiveStatus) => void): () => void {
  let closed = false, tries = 0;
  let ws: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const open = () => {
    if (closed) return;
    // relative to the page, wherever it is mounted (/plugins/arm_loc_helper/)
    const url = new URL('events', document.baseURI);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    let first = true; // the plugin replays its last state to a page as it connects
    ws = new WebSocket(url);
    ws.onopen = () => {
      tries = 0;
      onStatus('on');
    };
    ws.onmessage = (e) => {
      try {
        const m: unknown = JSON.parse(e.data as string);
        if (isLiveState(m)) {
          onState(m, first);
          first = false;
        }
      } catch { /* not ours */ }
    };
    ws.onclose = () => {
      if (closed) return;
      onStatus('connecting');
      timer = setTimeout(open, Math.min(10000, 1000 * 2 ** tries++));
    };
  };

  fetch(new URL('api/twin', document.baseURI))
    .then((r) => (r.ok ? r.json() : null))
    .then((state: unknown) => {
      if (closed) return;
      if (!isLiveState(state)) return onStatus('off');
      onState(state, true);
      onStatus('connecting');
      open();
    })
    .catch(() => { if (!closed) onStatus('off'); });

  return () => {
    closed = true;
    clearTimeout(timer);
    ws?.close();
  };
}
