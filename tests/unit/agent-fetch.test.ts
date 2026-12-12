import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAgentFetch, validateAgentEndpoint } from '../../src/a2a/agent-fetch.js';
import { createAgentAuth } from '../../src/auth/outbound/index.js';

const origin = 'https://agents.example.com';
const endpoint = 'https://delegate.example.com/a2a';
const policy = { allowedHosts: ['delegate.example.com'] };
const auth = createAgentAuth({ mode: 'bearer', token: 'fixture' }, origin, {
  'X-Tenant': 'fixture',
});

afterEach(() => vi.restoreAllMocks());

describe('agent connection policy', () => {
  it('applies operator credentials and custom headers on the configured origin', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
    await createAgentFetch(origin, { auth, kind: 'request' })(origin + '/a2a');
    const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer fixture');
    expect(headers.get('X-Tenant')).toBe('fixture');
  });

  it('uses an explicitly permitted agent interface without bridge credentials', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
    await createAgentFetch(origin, { auth, policy, kind: 'request' })(endpoint);
    expect(fetch.mock.calls[0]?.[0]).toBe(endpoint);
    expect([...new Headers(fetch.mock.calls[0]?.[1]?.headers)]).toEqual([]);
  });

  it('follows an allowed card redirect under the destination policy', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: endpoint } }))
      .mockResolvedValueOnce(new Response('{}'));
    const cardFetch = createAgentFetch(origin, { auth, policy, kind: 'card' });
    await cardFetch(origin + '/agent.json', { headers: { Accept: 'application/json' } });
    expect(fetch.mock.calls[1]?.[0]).toBe(endpoint);
    expect([...new Headers(fetch.mock.calls[1]?.[1]?.headers)]).toEqual([
      ['accept', 'application/json'],
    ]);
  });

  it('uses exact origins by default and honors the optional public network policy', () => {
    expect(validateAgentEndpoint(origin, origin + '/rpc').origin).toBe(origin);
    expect(() => validateAgentEndpoint(origin, endpoint)).toThrow('outside the configured origin');
    expect(() =>
      validateAgentEndpoint('http://127.0.0.1', 'http://127.0.0.1/rpc', {
        blockPrivateNetworks: true,
      }),
    ).toThrow('Private agent network addresses are disabled');
  });

  it('enforces the card deadline', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );
    const cardFetch = createAgentFetch(origin, { policy: { cardTimeoutMs: 10 }, kind: 'card' });
    await expect(cardFetch(origin)).rejects.toThrow('Agent request timed out');
  });
});
