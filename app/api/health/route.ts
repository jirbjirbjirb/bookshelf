import { getDb } from "@/lib/db";
import { indexerStatus } from "@/lib/indexer";

export const dynamic = "force-dynamic";

// Fly's health check. A failed SQLite read (volume missing, native module not loaded) fails the check.
// The indexer state is reported but does not fail it: Jetstream being down must not take the site down.
export function GET() {
  try {
    getDb().prepare("SELECT 1").get();
  } catch (err) {
    console.error("health check: database unavailable", err);
    return Response.json({ ok: false }, { status: 503 });
  }
  const { started, connected } = indexerStatus();
  return Response.json({ ok: true, indexer: { started, connected } });
}
