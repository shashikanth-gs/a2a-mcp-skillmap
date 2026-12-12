import { describe, expect, it, vi } from 'vitest';
import { prepareAgentCard } from '../../src/a2a/agent-resolver.js';
import { validateAgentEndpoint } from '../../src/a2a/agent-fetch.js';

const agentUrl = 'https://agent.example.com';
const cardUrl = agentUrl + '/.well-known/agent-card.json';
const card = (interfaces: Array<{ url: string; protocolBinding: string }>) => ({
  name: 'Agent',
  description: 'Test agent',
  version: '1.0.0',
  capabilities: {},
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  skills: [],
  supportedInterfaces: interfaces.map((entry) => ({ ...entry, protocolVersion: '1.0' })),
});

describe('prepareAgentCard endpoint policy', () => {
  it('keeps the same-origin interface and reports the one on another origin', () => {
    const skipped = vi.fn();
    const prepared = prepareAgentCard(
      card([
        { url: agentUrl + '/a2a/jsonrpc', protocolBinding: 'JSONRPC' },
        { url: 'https://other.example.net/a2a/rest', protocolBinding: 'HTTP+JSON' },
      ]),
      agentUrl,
      cardUrl,
      undefined,
      skipped,
    );
    expect(prepared.supportedInterfaces.map(({ url }) => url)).toEqual([agentUrl + '/a2a/jsonrpc']);
    expect(skipped).toHaveBeenCalledExactlyOnceWith({
      interfaceUrl: 'https://other.example.net/a2a/rest',
      reason: expect.stringContaining('outside the configured origin and allowedHosts'),
    });
  });

  it('keeps both interfaces when the other host is allowed', () => {
    const prepared = prepareAgentCard(
      card([
        { url: agentUrl + '/a2a/jsonrpc', protocolBinding: 'JSONRPC' },
        { url: 'https://other.example.net/a2a/rest', protocolBinding: 'HTTP+JSON' },
      ]),
      agentUrl,
      cardUrl,
      { allowedHosts: ['other.example.net'] },
    );
    expect(prepared.supportedInterfaces).toHaveLength(2);
  });

  it('rejects the card, with the reason, when no interface is usable', () => {
    expect(() =>
      prepareAgentCard(
        card([{ url: 'https://other.example.net/a2a/rest', protocolBinding: 'HTTP+JSON' }]),
        agentUrl,
        cardUrl,
      ),
    ).toThrow(/no usable JSON-RPC or REST interface: .*outside the configured origin/);
    expect(() =>
      prepareAgentCard(
        card([{ url: agentUrl + '/grpc', protocolBinding: 'GRPC' }]),
        agentUrl,
        cardUrl,
      ),
    ).toThrow('no compatible JSON-RPC or REST interface');
  });
});

describe('allowedHosts with a port', () => {
  it.each([
    ['https://delegate.example.com/a2a', 'delegate.example.com:443'],
    ['https://delegate.example.com:443/a2a', 'delegate.example.com'],
    ['http://delegate.example.com/a2a', 'delegate.example.com:80'],
    ['https://delegate.example.com:8443/a2a', 'delegate.example.com:8443'],
  ])('%s is allowed by %s', (endpoint, host) => {
    expect(validateAgentEndpoint(agentUrl, endpoint, { allowedHosts: [host] }).href).toBe(
      new URL(endpoint).href,
    );
  });

  it.each([
    ['https://delegate.example.com:8443/a2a', 'delegate.example.com'],
    ['https://delegate.example.com/a2a', 'delegate.example.com:8443'],
    ['http://delegate.example.com/a2a', 'delegate.example.com:443'],
  ])('%s is not allowed by %s', (endpoint, host) => {
    expect(() => validateAgentEndpoint(agentUrl, endpoint, { allowedHosts: [host] })).toThrow(
      'outside the configured origin',
    );
  });
});

describe('a card without a skills list', () => {
  it('resolves to an agent with no skills (ProtoJSON omits empty lists)', async () => {
    const { AgentResolver } = await import('../../src/a2a/agent-resolver.js');
    const { skills: _skills, ...withoutSkills } = card([
      { url: agentUrl + '/a2a/jsonrpc', protocolBinding: 'JSONRPC' },
    ]);
    const resolver = new AgentResolver({ fetcher: async () => withoutSkills });
    await expect(resolver.resolve(agentUrl)).resolves.toMatchObject({ name: 'Agent', skills: [] });
  });
});
