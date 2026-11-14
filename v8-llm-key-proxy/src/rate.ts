// Sliding window, per key, in this process. With several proxy instances, divide the limit
// by the instance count or move the window to Redis.
export function rateLimiter(now = () => Date.now()) {
  const hits = new Map<string, number[]>();
  return {
    take(keyId: string, perMinute: number) {
      const t = now();
      const recent = (hits.get(keyId) ?? []).filter((h) => h > t - 60_000);
      if (recent.length >= perMinute) {
        hits.set(keyId, recent);
        return false;
      }
      recent.push(t);
      hits.set(keyId, recent);
      return true;
    },
  };
}
export type RateLimiter = ReturnType<typeof rateLimiter>;
