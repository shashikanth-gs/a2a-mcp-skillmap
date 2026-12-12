/**
 * HTTP transport adapter. Wraps a `BridgeEngine` behind Express + the MCP
 * `StreamableHTTPServerTransport`. Applies the configured `InboundAuthProvider`
 * as middleware before any MCP handling.
 *
 * @module mcp/http-server
 */

import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express, { type Request, type Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { BridgeEngine } from '../core/engine.js';
import type { InboundAuthProvider } from '../types/index.js';
import { registerBridgeTools } from './register-tools.js';
import { defaultServerInfo, serverInstructions } from './server-info.js';

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const MAX_HTTP_SESSIONS = 256;
const HTTP_SESSION_IDLE_MS = 30 * 60_000;

interface HttpSession {
  readonly server: McpServer;
  readonly transport: StreamableHTTPServerTransport;
  lastActivity: number;
  activePosts: number;
}

export interface HttpAdapterOptions {
  port: number;
  host?: string;
  allowedHosts?: readonly string[];
  allowedOrigins?: readonly string[];
  stateful?: boolean;
  /**
   * Ask the person at the client through MCP elicitation when an agent
   * waits for input. Needs `stateful`; default: off.
   */
  elicitation?: boolean;
  inboundAuth?: InboundAuthProvider;
  info?: { name: string; version: string };
}

export interface HttpAdapter {
  readonly server: McpServer;
  readonly actualPort: number;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export class HttpPortUnavailableError extends Error {
  public readonly code = 'PORT_UNAVAILABLE';
  public readonly port: number;

  constructor(port: number, cause?: unknown) {
    super(`HTTP port ${port} is not available`);
    this.name = 'HttpPortUnavailableError';
    this.port = port;
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

export function createHttpAdapter(engine: BridgeEngine, options: HttpAdapterOptions): HttpAdapter {
  const host = options.host ?? '127.0.0.1';
  const bindHost = host === '[::1]' ? '::1' : host;
  const loopback = LOOPBACK_HOSTS.includes(host.toLowerCase()) || host === '::1';
  if (!loopback && (!options.inboundAuth || options.inboundAuth.mode === 'none')) {
    throw new Error('HTTP binding outside loopback requires inbound authentication');
  }

  const allowedHosts = new Set(options.allowedHosts?.map((name) => name.toLowerCase()));
  const allowedOrigins = new Set(options.allowedOrigins);
  const info = options.info ?? defaultServerInfo;
  const server = new McpServer(info, { instructions: serverInstructions });
  registerBridgeTools(server, engine, { watchChanges: false });
  const sessions = new Map<string, HttpSession>();
  let listener: import('node:http').Server | undefined;
  let sessionSweep: NodeJS.Timeout | undefined;
  let actualPort = options.port;
  let stopping = false;

  const app = express();
  app.use((req, res, next) => {
    const authority = req.headers.host?.toLowerCase();
    const origin = req.headers.origin;
    const localAuthority = LOOPBACK_HOSTS.some(
      (name) => authority === name || authority === `${name}:${actualPort}`,
    );
    if (!authority || (!localAuthority && !allowedHosts.has(authority))) {
      res.status(403).json({ error: { code: 'HOST_NOT_ALLOWED' } });
      return;
    }
    if (
      origin !== undefined &&
      !(localAuthority && origin === `http://${authority}`) &&
      !allowedOrigins.has(origin)
    ) {
      res.status(403).json({ error: { code: 'ORIGIN_NOT_ALLOWED' } });
      return;
    }
    next();
  });

  // Inbound auth middleware (runs before MCP handling).
  if (options.inboundAuth) {
    app.use(async (req: Request, res: Response, next) => {
      try {
        const ok = await options.inboundAuth!.authenticate({
          headers: req.headers as Record<string, string | string[] | undefined>,
        });
        if (!ok) {
          res.status(401).json({
            error: {
              code: 'AUTH_FAILED',
              message: 'Authentication required',
            },
          });
          return;
        }
        next();
      } catch {
        /* c8 ignore next 4 -- defensive: should not happen */
        res.status(500).json({
          error: { code: 'INTERNAL', message: 'Auth handler failed' },
        });
      }
    });
  }
  app.use(express.json({ limit: '4mb' }));

  function createSession(id?: string): HttpSession {
    const sessionServer = new McpServer(info, { instructions: serverInstructions });
    registerBridgeTools(sessionServer, engine, {
      elicitation: Boolean(id) && options.elicitation === true,
      watchChanges: Boolean(id),
    });
    // A stateless request has no stream to carry `tools/list_changed`, so the
    // capability is advertised only for stateful sessions.
    if (!id) sessionServer.server.registerCapabilities({ tools: { listChanged: false } });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: id ? () => id : undefined,
      ...(id
        ? {
            onsessionclosed: () => {
              sessions.delete(id);
            },
          }
        : {}),
    });
    return { server: sessionServer, transport, lastActivity: Date.now(), activePosts: 0 };
  }

  app.all('/mcp', async (req, res) => {
    let session: HttpSession;
    try {
      if (stopping) {
        sendHttpError(res, 503, 'Bridge is shutting down');
        return;
      }
      if (!options.stateful) {
        session = createSession();
        res.once('close', () => void session.server.close());
        await session.server.connect(session.transport);
      } else {
        const sessionId = req.headers['mcp-session-id'];
        if (typeof sessionId === 'string') {
          const existing = sessions.get(sessionId);
          if (!existing || existing.transport.sessionId !== sessionId) {
            sendHttpError(res, 404, 'MCP session not found');
            return;
          }
          session = existing;
        } else {
          if (req.method !== 'POST' || !isInitializeRequest(req.body)) {
            sendHttpError(res, 400, 'MCP initialize or session id required');
            return;
          }
          if (sessions.size >= MAX_HTTP_SESSIONS) {
            sendHttpError(res, 503, 'Too many MCP sessions');
            return;
          }
          const id = randomUUID();
          session = createSession(id);
          sessions.set(id, session);
          res.once('close', () => {
            if (!session.transport.sessionId) {
              sessions.delete(id);
              void session.server.close();
            }
          });
          await session.server.connect(session.transport);
        }
      }
      session.lastActivity = Date.now();
      if (req.method === 'POST') {
        session.activePosts++;
        res.once('close', () => {
          session.activePosts--;
          session.lastActivity = Date.now();
        });
      }
      await session.transport.handleRequest(req, res, req.body as unknown);
    } catch {
      if (!res.headersSent) {
        sendHttpError(res, 500, 'Internal server error', -32603);
      }
    }
  });

  return {
    server,
    get actualPort() {
      return actualPort;
    },
    async start() {
      stopping = false;
      await new Promise<void>((resolve, reject) => {
        listener = app.listen(options.port, bindHost);
        listener.once('listening', () => {
          const addr = listener!.address() as AddressInfo | null;
          if (addr && typeof addr === 'object') actualPort = addr.port;
          resolve();
        });
        listener.once('error', (err: NodeJS.ErrnoException) => {
          if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
            reject(new HttpPortUnavailableError(options.port, err));
          } else {
            reject(err);
          }
        });
      });
      if (options.stateful) {
        sessionSweep = setInterval(() => {
          const cutoff = Date.now() - HTTP_SESSION_IDLE_MS;
          for (const [id, session] of sessions) {
            if (session.activePosts === 0 && session.lastActivity < cutoff) {
              sessions.delete(id);
              void session.server.close();
            }
          }
        }, 60_000).unref();
      }
    },
    async stop() {
      stopping = true;
      clearInterval(sessionSweep);
      const activeSessions = [...sessions.values()];
      sessions.clear();
      await Promise.all(activeSessions.map(({ server }) => server.close()));
      if (listener) {
        await new Promise<void>((resolve) => listener!.close(() => resolve()));
      }
    },
  };
}

function sendHttpError(res: Response, status: number, message: string, code = -32000): void {
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
}
