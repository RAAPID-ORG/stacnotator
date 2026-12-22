const MAX_RETRIES = 6;
const MAX_WAIT_MS = 30_000;

/** A 503 or 429 with Retry-After is the API shedding load before it ran the request
 *  (admission control, tile bulkhead), so sending it again is safe. */
export function overloadWaitMs(response: Response): number | null {
  if (response.status !== 503 && response.status !== 429) return null;
  const header = response.headers.get('Retry-After');
  const seconds = header === null ? NaN : Number(header);
  if (!Number.isFinite(seconds)) return null;
  return Math.min(Math.max(seconds * 1000, 500), MAX_WAIT_MS);
}

/** Waits out shed requests instead of failing them: an agent's render page would
 *  otherwise draw a chart as "no image" whenever many agents load views at once. */
export const retryOverloaded =
  (fetchFn: typeof fetch = (...args) => globalThis.fetch(...args)): typeof fetch =>
  async (input, init) => {
    const request = new Request(input, init);
    for (let attempt = 0; ; attempt++) {
      const last = attempt === MAX_RETRIES;
      const response = await fetchFn(last ? request : request.clone());
      const wait = last ? null : overloadWaitMs(response);
      if (wait === null) return response;
      // Jitter so callers shed together do not all come back together.
      await new Promise((resolve) => setTimeout(resolve, wait * (1 + Math.random())));
    }
  };
