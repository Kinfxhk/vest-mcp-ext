// Vest MCP Bridge — MV3 Content Script Loader (loads isolated ES module orchestrator)
(() => {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return;
  import(chrome.runtime.getURL('src/content/main.js'))
    .then((mod) => mod?.bootstrapVestMcpContent?.())
    .catch(() => {
      /* ignore invalidated context on extension reload */
    });
})();
