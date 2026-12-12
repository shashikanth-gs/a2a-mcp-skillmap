/**
 * Resolve an agent-card URL from whatever the operator supplied:
 *
 *   - If the input already points at an explicit card file
 *     (`*.json` / `*.yaml` / `*.yml`), use it as-is.
 *   - Otherwise treat it as a base URL and probe, in order:
 *       1. `{base}/.well-known/agent-card.json` (current A2A spec)
 *       2. `{base}/.well-known/agent.json`      (older A2A deployments)
 *     Return the first path that responds with 2xx.
 *
 * The helper fetches the body on success and returns it to the caller so
 * the card can be parsed once (no double-fetch).
 *
 * @module a2a/card-url
 */

export function parseAgentUrl(value: string, base?: string): URL {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw new Error('Invalid agent URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Agent URLs must use HTTP or HTTPS without user information');
  }
  return url;
}

export function formatAgentOrigin(value: string): string {
  try {
    return parseAgentUrl(value).origin;
  } catch {
    return '(invalid agent URL)';
  }
}

const EXPLICIT_CARD_RE = /\.(json|yaml|yml)$/i;
const CANDIDATE_PATHS = ['.well-known/agent-card.json', '.well-known/agent.json'] as const;

export interface ResolvedCard {
  /** The URL that actually served the card. */
  cardUrl: string;
  /** The raw response body (decoded as text). */
  cardText: string;
  requestUrl?: string;
  etag?: string;
}

export class CardUrlResolutionError extends Error {
  public readonly code = 'AGENT_FETCH_FAILED';
  public readonly input: string;
  public readonly attempts: Array<{ url: string; status?: number; error?: string }>;

  constructor(input: string, attempts: Array<{ url: string; status?: number; error?: string }>) {
    const summary = attempts
      .map((a) =>
        a.status !== undefined
          ? `${new URL(a.url).pathname} returned HTTP ${a.status}`
          : `${new URL(a.url).pathname} failed (${a.error})`,
      )
      .join('; ');
    super(`Could not fetch agent card from ${new URL(input).origin}: ${summary}`);
    this.name = 'CardUrlResolutionError';
    this.input = input;
    this.attempts = attempts;
  }
}

/** Append a path to a URL, collapsing any duplicate slashes at the join. */
function joinPath(baseUrl: string, path: string): string {
  const base = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  const tail = path.startsWith('/') ? path.slice(1) : path;
  return `${base}/${tail}`;
}

/**
 * Resolve a card URL. `fetchImpl` is injectable for tests and auth-wrapping.
 */
export async function resolveCardUrl(
  input: string,
  fetchImpl: typeof fetch = fetch,
  headers: HeadersInit = { Accept: 'application/json' },
  cached?: ResolvedCard,
): Promise<ResolvedCard> {
  const source = parseAgentUrl(input);
  const candidates = EXPLICIT_CARD_RE.test(source.pathname)
    ? [source.href]
    : CANDIDATE_PATHS.map((path) => {
        const candidate = new URL(source.href);
        candidate.pathname = joinPath(source.pathname, path);
        return candidate.href;
      });

  const attempts: Array<{ url: string; status?: number; error?: string }> = [];

  for (const url of candidates) {
    try {
      const conditional = cached?.requestUrl === url && cached.etag ? cached : undefined;
      const requestHeaders = new Headers(headers);
      if (conditional?.etag) requestHeaders.set('If-None-Match', conditional.etag);
      let response = await fetchImpl(url, { headers: requestHeaders });
      if (conditional && response.status === 304) {
        if ((response.url || url) === conditional.cardUrl) return conditional;
        // The same request was redirected to a different resource.
        response = await fetchImpl(url, { headers });
      }
      if (response.ok) {
        return {
          cardUrl: response.url || url,
          cardText: await response.text(),
          requestUrl: url,
          etag: response.headers?.get('etag') ?? undefined,
        };
      }
      await response.body?.cancel();
      attempts.push({ url, status: response.status });
    } catch (err) {
      attempts.push({
        url,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  throw new CardUrlResolutionError(input, attempts);
}
