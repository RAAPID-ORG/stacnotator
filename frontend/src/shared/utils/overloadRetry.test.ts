import { afterEach, describe, expect, it, vi } from 'vitest';
import { retryOverloaded } from './overloadRetry';

const busy = () =>
  new Response('{"detail":"Server busy, retry shortly"}', {
    status: 503,
    headers: { 'Retry-After': '2' },
  });

describe('retryOverloaded', () => {
  afterEach(() => vi.useRealTimers());

  it('sends a shed request again, body included, after Retry-After', async () => {
    vi.useFakeTimers();
    const bodies: string[] = [];
    const inner = vi.fn(async (request: Request) => {
      bodies.push(await request.text());
      return bodies.length === 1 ? busy() : new Response('{"data":[]}');
    });
    const pending = retryOverloaded(inner as unknown as typeof fetch)('http://api/x', {
      method: 'POST',
      body: '{"geometry":1}',
    });

    await vi.advanceTimersByTimeAsync(1999);
    expect(inner).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2001);
    const response = await pending;

    expect(response.status).toBe(200);
    expect(bodies).toEqual(['{"geometry":1}', '{"geometry":1}']);
  });

  it('returns other errors at once', async () => {
    const inner = vi.fn(async () => new Response('down', { status: 503 }));
    const response = await retryOverloaded(inner as unknown as typeof fetch)('http://api/x');

    expect(response.status).toBe(503);
    expect(inner).toHaveBeenCalledTimes(1);
  });
});
