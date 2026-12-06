import { type ChildProcess, fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ClientCapabilities } from '@modelcontextprotocol/sdk/types.js';
import { vi } from 'vitest';

const CLI = fileURLToPath(new URL('../../dist/cli/index.js', import.meta.url));
const WRAPPER = fileURLToPath(new URL('./fixture/fake-wrapper-server.mjs', import.meta.url));
const CONNECT_TIMEOUT_MS = 5_000;

interface ProviderEvent {
  type: 'run' | 'aborted';
  taskId: string;
  contextId: string;
  text: string;
}

type FixtureMessage = ProviderEvent | { type: 'ready'; port: number };

function observeProcess(child: ChildProcess) {
  let failure: Error | undefined;
  let stderr = '';
  let exited = false;
  child.stderr?.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  child.stdout?.resume();
  child.on('error', (error) => (failure = error));
  const closed = new Promise<void>((resolve) => {
    child.once('close', (code, signal) => {
      failure ??= new Error(
        'Child exited with code ' + code + ', signal ' + signal + ': ' + stderr,
      );
      exited = true;
      resolve();
    });
  });
  return {
    checkRunning() {
      if (failure) throw failure;
    },
    async stop() {
      if (!exited) child.kill();
      await closed;
    },
  };
}

export async function startWrapper(
  options: {
    mode?: 'auto' | 'ask' | 'allow-all';
    port?: number;
    interactionTimeoutMs?: number;
  } = {},
) {
  const child = fork(WRAPPER, [JSON.stringify({ mode: 'ask', ...options })], {
    execArgv: [],
    env: getDefaultEnvironment(),
    silent: true,
  });
  const process = observeProcess(child);
  const events: ProviderEvent[] = [];
  let port: number | undefined;
  child.on('message', (message: FixtureMessage) => {
    if (message.type === 'ready') port = message.port;
    else events.push(message);
  });
  try {
    await vi.waitFor(
      () => {
        process.checkRunning();
        if (port === undefined) throw new Error('Wrapper did not report its listening port');
      },
      { timeout: CONNECT_TIMEOUT_MS },
    );
    return { url: 'http://127.0.0.1:' + port, events, stop: process.stop };
  } catch (error) {
    await process.stop();
    throw error;
  }
}

interface BridgeOptions {
  args?: string[];
  config?: object;
  capabilities?: ClientCapabilities;
}

async function buildCliArgs(url: string, options: BridgeOptions) {
  const args = [CLI];
  if (!options.config) {
    return { args: [...args, '--a2a-url', url, ...(options.args ?? [])], cleanup: async () => {} };
  }
  const dir = await mkdtemp(join(tmpdir(), 'skillmap-e2e-'));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  const configFile = join(dir, 'bridge.json');
  try {
    await writeFile(configFile, JSON.stringify({ agents: [{ url }], ...options.config }));
    return { args: [...args, '--config', configFile, ...(options.args ?? [])], cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

function makeClient(capabilities?: ClientCapabilities) {
  return new Client({ name: 'skillmap-e2e', version: '1.0.0' }, { capabilities });
}

export async function startStdioBridge(url: string, options: BridgeOptions = {}) {
  const { args, cleanup } = await buildCliArgs(url, options);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args,
    env: getDefaultEnvironment(),
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.setEncoding('utf8').on('data', (text: string) => (stderr += text));

  const errors: Error[] = [];
  const client = makeClient(options.capabilities);
  client.onerror = (error) => errors.push(error);
  const stop = async () => {
    try {
      await client.close();
    } finally {
      await cleanup();
    }
  };
  try {
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
    return { client, errors, getStderr: () => stderr, stop };
  } catch (error) {
    await stop();
    throw new Error('Could not initialize the stdio bridge: ' + stderr, { cause: error });
  }
}

export async function getFreePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  server.close();
  await once(server, 'close');
  if (!address || typeof address === 'string') throw new Error('No TCP listen address');
  return address.port;
}

export async function startHttpBridge(url: string, options: BridgeOptions = {}) {
  const port = await getFreePort();
  const { args, cleanup } = await buildCliArgs(url, options);
  const child = spawn(process.execPath, [...args, '--transport', 'http', '--port', String(port)], {
    env: getDefaultEnvironment(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const running = observeProcess(child);
  const endpoint = new URL('http://127.0.0.1:' + port + '/mcp');
  const transport = new StreamableHTTPClientTransport(endpoint);
  const client = makeClient(options.capabilities);
  const stop = async () => {
    try {
      await client.close();
    } finally {
      await running.stop();
      await cleanup();
    }
  };
  try {
    await vi.waitFor(
      async () => {
        running.checkRunning();
        // Any HTTP response confirms that the child is ready for the MCP handshake.
        const response = await fetch(new URL('/', endpoint), {
          signal: AbortSignal.timeout(500),
        });
        await response.body?.cancel();
      },
      { timeout: CONNECT_TIMEOUT_MS },
    );
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
    return { client, endpoint, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
