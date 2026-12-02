import { normalizeHandle } from "@atproto/syntax";
import { idResolver } from "./identity";
import { withinTimeout } from "./profile";

// DID to handle for the book page only (decided 2026-11-17; profile lookups stay uncached until Sprint 6).
// A handle is shown only when confirmed both ways, as in resolveProfile: the DID document names it and
// the handle resolves back to the same DID. Otherwise the page shows a shortened DID.
//
// In-process cache with a short TTL, so a handle change shows within minutes. Failures are cached for
// less time so that an outage clears quickly but does not cost a lookup on every view.
const FOUND_TTL_MS = 5 * 60 * 1000;
const FAILED_TTL_MS = 60 * 1000;
const MAX_ENTRIES = 2000;

const cache = new Map<string, { handle: string | null; expires: number }>();

async function lookup(did: string): Promise<string | null> {
  try {
    const data = await withinTimeout(idResolver().did.resolveAtprotoData(did));
    const handle = normalizeHandle(data.handle);
    const back = await withinTimeout(idResolver().handle.resolve(handle));
    return back === did ? handle : null;
  } catch {
    return null;
  }
}

// Lookups already running, so concurrent views of one page share them instead of repeating them.
const inFlight = new Map<string, Promise<string | null>>();

function store(did: string, handle: string | null): void {
  cache.delete(did); // re-inserted at the end, so eviction stays oldest first
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  cache.set(did, {
    handle,
    expires: Date.now() + (handle ? FOUND_TTL_MS : FAILED_TTL_MS),
  });
}

export function handleFor(did: string): Promise<string | null> {
  const hit = cache.get(did);
  if (hit && hit.expires > Date.now()) return Promise.resolve(hit.handle);
  const running = inFlight.get(did);
  if (running) return running;
  const p = lookup(did)
    .then((handle) => {
      store(did, handle);
      return handle;
    })
    .finally(() => inFlight.delete(did));
  inFlight.set(did, p);
  return p;
}

// At most this many DIDs are resolved at once per call, and a page waits at most BUDGET_MS in all. A
// lookup still running at the deadline shows as a shortened DID this time; it keeps running, and its
// result is cached for the next view.
const CONCURRENCY = 8;
const BUDGET_MS = 3_000;

export async function handlesFor(dids: string[]): Promise<(string | null)[]> {
  const results: (string | null)[] = dids.map(() => null);
  let next = 0;
  const worker = async () => {
    while (next < dids.length) {
      const i = next++;
      results[i] = await handleFor(dids[i]); // lookup never rejects
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((r) => (timer = setTimeout(r, BUDGET_MS)));
  const workers = Array.from({ length: Math.min(CONCURRENCY, dids.length) }, worker);
  await Promise.race([Promise.all(workers), deadline]);
  clearTimeout(timer);
  // Workers still running after the deadline keep starting lookups; stop them taking new ones.
  next = dids.length;
  return [...results];
}
