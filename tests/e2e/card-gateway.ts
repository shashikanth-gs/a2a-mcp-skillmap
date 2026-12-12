import { once } from 'node:events';
import { createServer, request as requestHttp, type IncomingHttpHeaders } from 'node:http';

export async function startCardGateway(
  wrapperUrl: string,
  options: {
    restOnly?: boolean;
    breakFirstStream?: boolean;
    preserveInterfaceOrigin?: boolean;
    /** Rewrite `capabilities.streaming` in the served card. */
    streaming?: boolean;
  } = {},
) {
  const requests: Array<{ path: string; headers: IncomingHttpHeaders }> = [];
  let gatewayUrl = '';
  let interrupted = false;
  let revision = 0;
  let exposedSkills: string[] | undefined;
  const gateway = createServer((request, response) => {
    const path = request.url ?? '/';
    requests.push({ path, headers: request.headers });
    if (path.includes('/.well-known/')) {
      const etag = '"fixture-' + revision + '"';
      if (request.headers['if-none-match'] === etag) {
        response.writeHead(304, { ETag: etag }).end();
        return;
      }
      void (async () => {
        const cardResponse = await fetch(wrapperUrl + path, {
          headers: { 'A2A-Version': String(request.headers['a2a-version'] ?? '0.3') },
        });
        const card = await cardResponse.json();
        if (exposedSkills)
          card.skills = card.skills.filter(({ id }: { id: string }) => exposedSkills?.includes(id));
        const replaceOrigin = (url: string): string =>
          options.preserveInterfaceOrigin ? url : url.replace(wrapperUrl, gatewayUrl);
        if (options.streaming !== undefined && card.capabilities)
          card.capabilities.streaming = options.streaming;
        if (card.url) card.url = replaceOrigin(card.url);
        if (card.additionalInterfaces) {
          card.additionalInterfaces = card.additionalInterfaces.map((item: { url: string }) => ({
            ...item,
            url: replaceOrigin(item.url),
          }));
        }
        if (card.supportedInterfaces) {
          card.supportedInterfaces = card.supportedInterfaces
            .filter(
              (item: { protocolBinding: string }) =>
                !options.restOnly || item.protocolBinding === 'HTTP+JSON',
            )
            .map((item: { url: string }) => ({ ...item, url: replaceOrigin(item.url) }));
        }
        response.writeHead(cardResponse.status, { 'Content-Type': 'application/json', ETag: etag });
        response.end(JSON.stringify(card));
      })().catch((error) => response.destroy(error));
      return;
    }
    const upstream = requestHttp(
      wrapperUrl + path,
      {
        method: request.method,
        headers: { ...request.headers, host: new URL(wrapperUrl).host },
      },
      (forwarded) => {
        response.writeHead(forwarded.statusCode ?? 502, forwarded.headers);
        if (
          !options.breakFirstStream ||
          interrupted ||
          !forwarded.headers['content-type']?.includes('text/event-stream')
        ) {
          forwarded.pipe(response);
          return;
        }
        // Forward the first event so the bridge has the task ID, then end this subscription.
        interrupted = true;
        let event = '';
        forwarded.setEncoding('utf8');
        forwarded.on('data', (chunk: string) => {
          event += chunk;
          if (!event.includes('\n\n')) return;
          forwarded.pause();
          response.end(event);
          forwarded.destroy();
        });
      },
    );
    upstream.on('error', (error) => response.destroy(error));
    response.once('close', () => upstream.destroy());
    request.pipe(upstream);
  });

  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  const address = gateway.address();
  if (!address || typeof address === 'string') throw new Error('No TCP address for card gateway');
  gatewayUrl = 'http://127.0.0.1:' + address.port;
  return {
    url: gatewayUrl,
    requests,
    exposeSkills(skills: string[]) {
      exposedSkills = skills;
      revision++;
    },
    stop: async () => {
      const stopped = once(gateway, 'close');
      gateway.close();
      gateway.closeAllConnections();
      await stopped;
    },
  };
}
