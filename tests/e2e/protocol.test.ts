import { describe, expect, test } from 'vitest';
import { createBridge } from '../../src/core/create-bridge.js';
import { DefaultA2ADispatcher } from '../../src/a2a/dispatcher.js';
import { validateConfig } from '../../src/config/schema.js';
import { startCardGateway } from './card-gateway.js';
import { startStdioBridge, startWrapper } from './harness.js';

describe('A2A protocol negotiation against the real wrapper', () => {
  test('honors the configured endpoint policy for a programmatic bridge', async () => {
    const wrapper = await startWrapper();
    try {
      const gateway = await startCardGateway(wrapper.url, { preserveInterfaceOrigin: true });
      try {
        const config = validateConfig({
          agents: [
            {
              url: gateway.url,
              name: 'coding',
              allowedHosts: [new URL(wrapper.url).host],
            },
          ],
        });
        const bridge = createBridge(config, { dispatcher: new DefaultA2ADispatcher() });
        try {
          await bridge.start();
          const result = await bridge.engine.callTool('coding__code', {
            message: 'allowed interface',
          });
          expect(result.isError).not.toBe(true);
          expect(JSON.stringify(result.content)).toContain('allowed interface');
        } finally {
          await bridge.stop();
        }
      } finally {
        await gateway.stop();
      }
    } finally {
      await wrapper.stop();
    }
  });
  test.each([
    ['0.3', false],
    ['1.0', false],
    ['1.0', true],
  ] as const)('uses A2A %s with REST-only card=%s', async (version, restOnly) => {
    const wrapper = await startWrapper();
    try {
      const gateway = await startCardGateway(wrapper.url, { restOnly });
      try {
        const bridge = await startStdioBridge(gateway.url, {
          config: {
            agents: [
              {
                url: gateway.url,
                protocolVersion: version,
                name: 'coding',
                auth: { mode: 'bearer', token: '${SKILLMAP_TEST_TOKEN:-fixture-token}' },
                headers: { 'X-Tenant': '${SKILLMAP_TEST_TENANT:-fixture-tenant}' },
              },
            ],
          },
        });
        try {
          const result = await bridge.client.callTool({
            name: 'coding__code',
            arguments: { message: 'protocol check' },
          });
          expect(result.isError).not.toBe(true);
          expect(JSON.stringify(result.content)).toContain('protocol check');
          const [card, invocation] = gateway.requests;
          expect(card.path).toContain('/.well-known/agent-card.json');
          expect(card.headers['a2a-version']).toBe(version);
          expect(invocation.headers['a2a-version']).toBe(version);
          expect(invocation.headers.authorization).toBe('Bearer fixture-token');
          expect(invocation.headers['x-tenant']).toBe('fixture-tenant');
          if (restOnly) expect(invocation.path).toContain('/rest/');
          else expect(invocation.path).not.toContain('/rest/');
          await expect
            .poll(() => wrapper.events)
            .toContainEqual(
              expect.objectContaining({
                type: 'run',
                text: expect.stringContaining('protocol check'),
              }),
            );
        } finally {
          await bridge.stop();
        }
      } finally {
        await gateway.stop();
      }
    } finally {
      await wrapper.stop();
    }
  });
});
