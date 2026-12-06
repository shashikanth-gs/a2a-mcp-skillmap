import { once } from 'node:events';
import { createServer, request as requestHttp, type IncomingHttpHeaders } from 'node:http';

export async function startCardGateway(wrapperUrl: string, options: { restOnly?: boolean } = {}) {
  const requests: Array<{ path: string; headers: IncomingHttpHeaders }> = [];
  let gatewayUrl = '';
  const gateway = createServer((request, response) => {
    const path = request.url ?? '/';
    requests.push({ path, headers: request.headers });
    if (path.includes('/.well-known/')) {
      void (async () => {
        const cardResponse = await fetch(wrapperUrl + path, {
          headers: { 'A2A-Version': String(request.headers['a2a-version'] ?? '0.3') },
        });
        const card = await cardResponse.json();
        const replaceOrigin = (url: string): string => url.replace(wrapperUrl, gatewayUrl);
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
        response.writeHead(cardResponse.status, { 'Content-Type': 'application/json' });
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
        forwarded.pipe(response);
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
    stop: async () => {
      const stopped = once(gateway, 'close');
      gateway.close();
      gateway.closeAllConnections();
      await stopped;
    },
  };
}
