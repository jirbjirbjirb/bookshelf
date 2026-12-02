import { afterEach, beforeEach, expect, it, vi } from "vitest";

const resolveHandle = vi.fn();
const resolveData = vi.fn();

vi.mock("./identity", () => ({
  idResolver: () => ({
    handle: { resolve: resolveHandle },
    did: { resolveAtprotoData: resolveData },
  }),
}));

// The cache and in-flight map are module state, so each test gets a fresh module.
let handles: typeof import("./handles");

beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules();
  handles = await import("./handles");
});
afterEach(() => vi.useRealTimers());

const did = (n: number) => `did:plc:${String(n).padStart(24, "a")}`;

function resolvesBothWays() {
  resolveData.mockImplementation(async (d: string) => ({ handle: `${d.slice(-4)}.test` }));
  resolveHandle.mockImplementation(async (h: string) => did(Number(h.slice(0, 4).replace(/a/g, ""))));
}

it("shows a handle confirmed both ways and caches it", async () => {
  resolvesBothWays();
  expect(await handles.handleFor(did(1))).toBe("aaa1.test");
  expect(await handles.handleFor(did(1))).toBe("aaa1.test");
  expect(resolveData).toHaveBeenCalledTimes(1);
});

it("gives null when the handle points at another DID", async () => {
  resolveData.mockResolvedValue({ handle: "alice.test" });
  resolveHandle.mockResolvedValue(did(2));
  expect(await handles.handleFor(did(1))).toBeNull();
});

it("shares one lookup between concurrent callers", async () => {
  resolvesBothWays();
  const [a, b] = await Promise.all([handles.handleFor(did(1)), handles.handleFor(did(1))]);
  expect(a).toBe("aaa1.test");
  expect(b).toBe("aaa1.test");
  expect(resolveData).toHaveBeenCalledTimes(1);
});

it("resolves at most 8 DIDs at once", async () => {
  let running = 0;
  let peak = 0;
  resolveData.mockImplementation(async (d: string) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    return { handle: `${d.slice(-4)}.test` };
  });
  resolveHandle.mockResolvedValue("did:plc:other");
  const out = await handles.handlesFor(Array.from({ length: 30 }, (_, i) => did(i)));
  expect(out).toHaveLength(30);
  expect(peak).toBe(8);
});

it("returns by the deadline with null for lookups still running", async () => {
  vi.useFakeTimers();
  resolveData.mockImplementation(async (d: string) => {
    if (d === did(2)) await new Promise(() => {}); // never settles
    return { handle: `${d.slice(-4)}.test` };
  });
  resolveHandle.mockImplementation(async () => did(1));
  const out = handles.handlesFor([did(1), did(2)]);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(await out).toEqual(["aaa1.test", null]);
});
