import { AsyncLocalStorage } from 'node:async_hooks';
import { lookup } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Agent } from 'undici';
import type { AgentAuthProvider, AgentConnectionPolicy } from '../types/index.js';
import { currentOutboundTrace } from '../core/trace-context.js';
import { parseAgentUrl } from './card-url.js';

const privateIpv4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  privateIpv4.addSubnet(address, prefix);
}
const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');

function addressAllowed(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !privateIpv4.check(address);
  if (family === 6) return globalIpv6.check(address, 'ipv6');
  return false;
}

const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    const first = addresses?.[0];
    if (error) return callback(error, '', 0);
    if (!first || addresses.some(({ address }) => !addressAllowed(address))) {
      const blocked = new Error('Agent hostname does not resolve to public addresses');
      return callback(Object.assign(blocked, { code: 'A2A_PRIVATE_NETWORK' }), '', 0);
    }
    if (options.all) return callback(null, addresses);
    callback(null, first.address, first.family);
  });
};

// Validate DNS answers in the lookup used by the actual connection.
const publicNetworkAgent = new Agent({ connect: { lookup: publicLookup } });

export function validateAgentEndpoint(
  configuredUrl: string,
  value: string,
  policy: AgentConnectionPolicy = {},
): URL {
  const configured = parseAgentUrl(configuredUrl);
  const url = parseAgentUrl(value);
  const sameOrigin = configured.origin === url.origin;
  // `URL.host` omits a default port, so `example.com:443` and `example.com`
  // name the same HTTPS endpoint.
  const explicit = `${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`;
  const allowed = policy.allowedHosts?.some((host) => {
    const name = host.toLowerCase();
    return name === url.host || name === explicit;
  });
  if (!sameOrigin && !allowed) {
    throw new Error(
      `Agent endpoint origin ${url.origin} is outside the configured origin and allowedHosts`,
    );
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (policy.blockPrivateNetworks && isIP(hostname) && !addressAllowed(hostname)) {
    throw new Error('Private agent network addresses are disabled');
  }
  return url;
}

const noRequestDeadline = new AsyncLocalStorage<true>();

/**
 * Run an A2A call whose response may legitimately take as long as the task
 * (a blocking `message/send`). Only the caller's abort signal ends it.
 */
export function runWithoutRequestDeadline<T>(run: () => Promise<T>): Promise<T> {
  return noRequestDeadline.run(true, run);
}

function safeConnectionError(error: unknown, signal: AbortSignal): Error {
  if (signal.aborted) {
    return new Error(
      signal.reason?.name === 'TimeoutError' ? 'Agent request timed out' : 'Agent request aborted',
    );
  }
  const cause = error instanceof Error ? error.cause : undefined;
  const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
  const detail = typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? ` (${code})` : '';
  return new Error(`Agent connection failed${detail}`);
}

export function createAgentFetch(
  configuredUrl: string,
  options: {
    auth?: AgentAuthProvider;
    policy?: AgentConnectionPolicy;
    kind: 'card' | 'request';
  },
): typeof fetch {
  const origin = parseAgentUrl(configuredUrl).origin;
  const { auth, policy, kind } = options;

  return async (input, init) => {
    const url = typeof input === 'string' || input instanceof URL ? input.toString() : input.url;
    const initial = validateAgentEndpoint(configuredUrl, url, policy);
    const request = input instanceof Request ? input : undefined;
    const timeoutMs =
      kind === 'card' ? (policy?.cardTimeoutMs ?? 10_000) : (policy?.requestTimeoutMs ?? 60_000);
    // The limit covers one request up to its complete response. Two calls
    // outlive it by design: a blocking send (no limit) and an event stream
    // (limited until the response starts, then open for the life of the task).
    const deadline = new AbortController();
    const timer = noRequestDeadline.getStore()
      ? undefined
      : setTimeout(
          () => deadline.abort(new DOMException('The request timed out', 'TimeoutError')),
          timeoutMs,
        );
    timer?.unref();
    const requestSignal = init?.signal ?? request?.signal;
    const signal = requestSignal
      ? AbortSignal.any([requestSignal, deadline.signal])
      : deadline.signal;
    const originalHeaders = new Headers(init?.headers ?? request?.headers);
    const trace = currentOutboundTrace();
    let next = initial;
    let sameOrigin = true;

    for (let redirects = 0; redirects <= 5; redirects++) {
      sameOrigin &&= next.origin === origin;
      const headers = new Headers(originalHeaders);
      if (!sameOrigin) {
        for (const key of [...headers.keys()]) {
          if (!['accept', 'a2a-version', 'content-type', 'if-none-match'].includes(key))
            headers.delete(key);
        }
      }
      if (sameOrigin && auth) {
        const bag: Record<string, string> = Object.create(null);
        auth.applyAuth(bag);
        try {
          for (const [key, value] of Object.entries(bag)) headers.set(key, value);
        } catch {
          throw new Error('Invalid outbound credential header');
        }
      }
      if (sameOrigin && trace && !headers.has('traceparent')) {
        headers.set('traceparent', trace.traceparent);
        if (trace.tracestate) headers.set('tracestate', trace.tracestate);
      }
      const fetchOptions = {
        ...init,
        headers,
        signal,
        redirect: 'manual' as const,
        ...(policy?.blockPrivateNetworks ? { dispatcher: publicNetworkAgent } : {}),
      };
      let response: Response;
      try {
        const target = redirects > 0 ? next.href : input;
        response = await fetch(target, fetchOptions);
      } catch (error) {
        clearTimeout(timer);
        throw safeConnectionError(error, signal);
      }
      if (response.headers.get('content-type')?.includes('text/event-stream')) clearTimeout(timer);

      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      await response.body?.cancel();
      if (kind !== 'card') throw new Error('A2A operation redirects are disabled');
      const location = response.headers.get('location');
      if (!location) throw new Error('Agent card redirect is missing a Location header');
      next = validateAgentEndpoint(configuredUrl, parseAgentUrl(location, next.href).href, policy);
    }
    throw new Error('Agent card redirected too many times');
  };
}
