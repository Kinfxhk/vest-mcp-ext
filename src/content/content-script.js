// Vest MCP Bridge — MV3 Content Script Loader (ISOLATED world, run_at: document_start)
// Synchronously creates a private MessageChannel and transfers port2 to the MAIN-world bridge
// before any page script executes, then loads the isolated ES module orchestrator.
(() => {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return;

  let bridgePort = null;
  if (typeof MessageChannel === 'function') {
    const channel = new MessageChannel();
    bridgePort = channel.port1;
    window.postMessage('vmb:port-init', window.location.origin, [channel.port2]);
  }

  import(chrome.runtime.getURL('src/content/main.js'))
    .then((mod) => mod?.bootstrapVestMcpContent?.({ bridgePort }))
    .catch(() => {
      /* ignore invalidated context on extension reload */
    });
})();
