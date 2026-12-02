// Runs once when the server starts. The indexer lives in a separate file imported only in the Node.js
// runtime, so its Node-only dependencies (better-sqlite3, WebSocket) never reach an Edge bundle.
// startIndexer is not awaited inside: register() must finish before the server takes requests.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.INDEXER === "off") return;
  const { startIndexer } = await import("./lib/indexer");
  startIndexer();
}
