// Vest MCP Bridge — MV3 Content Script Loader (ISOLATED world, run_at: document_start)
// Receives one-way passive auth-header observations from MAIN world and forwards them
// strictly to the isolated MV3 service worker (cached in SW RAM only, never persisted).
// Zero command listeners, zero MessagePort IPC, zero page-triggered API execution.
(() => {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return;

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== window.location.origin) return;
    const data = ev.data;
    if (!data || typeof data !== 'object' || data.type !== 'vmb:auth-header') return;
    if (typeof data.bearer !== 'string' || !/^Bearer\s+\S+/i.test(data.bearer)) return;
    chrome.runtime
      .sendMessage({
        type: 'vmb:auth-observed',
        bearer: data.bearer,
        pathname: typeof data.pathname === 'string' ? data.pathname : '',
      })
      .catch(() => {});
  });

  import(chrome.runtime.getURL('src/content/main.js'))
    .then((mod) => mod?.bootstrapVestMcpContent?.())
    .catch(() => {
      /* ignore invalidated context on extension reload */
    });
})();
