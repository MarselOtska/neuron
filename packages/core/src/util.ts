import { createHash } from "node:crypto";

/** JSON with sorted keys, so logically equal values serialize identically. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  ) ?? "undefined";
}

export const hash = (value: unknown): string =>
  createHash("sha256").update(canonical(value)).digest("hex").slice(0, 16);

/** Wilson score interval. Stays inside [0, 1] and behaves at small n, unlike the normal approximation. */
export function wilson(passed: number, trials: number, z = 1.96): { low: number; high: number } {
  if (trials === 0) return { low: 0, high: 1 };
  const p = passed / trials;
  const d = 1 + z ** 2 / trials;
  const mid = p + z ** 2 / (2 * trials);
  const half = z * Math.sqrt((p * (1 - p)) / trials + z ** 2 / (4 * trials ** 2));
  return { low: Math.max(0, (mid - half) / d), high: Math.min(1, (mid + half) / d) };
}

/** Mulberry32: small seeded generator for reproducible scenarios. Not cryptographic. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
