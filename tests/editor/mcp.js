async function testMcpEditor() {
  const deadline = performance.now() + 15000;
  while (performance.now() < deadline) {
    const active = document.querySelector('#document-tabs [aria-selected="true"]');
    const features = document.querySelectorAll(".timeline-feature");
    const body = [...document.querySelectorAll(".object-row")].some(row => /Body 1/.test(row.textContent));
    const undo = document.querySelector('.timeline-history-button[aria-label="Undo"]:enabled');
    if (active?.textContent.includes("MCP geometry") && features.length === 2 && body && undo) {
      return { mcpEditor: true, entries: features.length };
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const documentTab = document.querySelector('#document-tabs [aria-selected="true"]');
  const entries = document.querySelectorAll(".timeline-feature");
  throw new Error(`Active tab ${documentTab?.textContent}, ${entries.length} timeline entries, ${document.getElementById("status")?.textContent}`);
}
