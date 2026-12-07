/**
 * Bridge configuration schema and utilities.
 *
 * Defines the Zod schema for BridgeConfig, the inferred TypeScript type,
 * and parser / pretty-printer / validator functions that support round-trip
 * correctness (Property 12).
 *
 * @module config/schema
 */

import { z } from 'zod';
import { parseAgentUrl } from '../a2a/card-url.js';

function validHeaderName(name: string): boolean {
  return (
    /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) &&
    !/^(?:host|content-length|content-type|connection|transfer-encoding|upgrade|a2a-version)$/i.test(
      name,
    )
  );
}

function validHeaderValue(value: string): boolean {
  return !/[\u0000-\u0008\u000A-\u001F\u007F\u0100-\uFFFF]/.test(value);
}

// ---------------------------------------------------------------------------
// Schema Definition
// ---------------------------------------------------------------------------

/**
 * Zod schema for the bridge configuration file.
 *
 * Validated at startup; every field carries a sensible default so that a
 * minimal config (just `agents`) is sufficient.
 */
export const BridgeConfigSchema = z.object({
  agents: z
    .array(
      z.object({
        url: z.string().refine((value) => {
          try {
            parseAgentUrl(value);
            return true;
          } catch {
            return false;
          }
        }, 'Expected an HTTP or HTTPS URL without user information'),
        name: z
          .string()
          .regex(/^[a-zA-Z0-9_-]{1,32}$/)
          .optional(),
        allowedHosts: z
          .array(z.string().regex(/^(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::[0-9]+)?$/))
          .optional(),
        headers: z
          .record(
            z.string().refine(validHeaderName, 'Invalid or reserved request header'),
            z.string().refine(validHeaderValue, 'Invalid request header value'),
          )
          .optional(),
        transport: z.enum(['json-rpc', 'rest']).optional(),
        protocolVersion: z.enum(['1.0', '0.3']).optional(),
        blockPrivateNetworks: z.boolean().optional(),
        cardTimeoutMs: z.number().int().min(1).max(2_147_483_647).optional(),
        requestTimeoutMs: z.number().int().min(1).max(2_147_483_647).optional(),
        auth: z
          .object({
            mode: z.enum(['none', 'bearer', 'api_key']),
            token: z.string().optional(),
            headerName: z
              .string()
              .refine(validHeaderName, 'Invalid or reserved request header')
              .optional(),
          })
          .default({ mode: 'none' }),
      }),
    )
    .min(1)
    .superRefine((agents, ctx) => {
      const names = new Set<string>();
      agents.forEach(({ name }, index) => {
        if (name === undefined) return;
        if (names.has(name)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [index, 'name'],
            message: 'Agent name must be unique',
          });
        }
        names.add(name);
      });
    }),

  requireAllAgents: z.boolean().optional(),
  cardRefreshMs: z.number().int().min(0).max(2_147_483_647).optional(),

  transport: z.enum(['stdio', 'http']).default('stdio'),

  http: z
    .object({
      port: z.number().int().min(1).max(65535).default(3000),
      host: z.string().min(1).optional(),
      allowedHosts: z.array(z.string().min(1)).optional(),
      allowedOrigins: z.array(z.string().url()).optional(),
      stateful: z.boolean().optional(),
      inboundAuth: z
        .object({
          mode: z.enum(['none', 'bearer', 'api_key']).default('none'),
          token: z.string().optional(),
          headerName: z.string().optional(),
        })
        .default({ mode: 'none' }),
    })
    .optional(),

  responseMode: z.enum(['structured', 'compact', 'artifact', 'raw']).default('artifact'),

  fallbackTool: z.enum(['none', 'message']).default('message'),

  /**
   * How a request for input from an agent (`input-required`) reaches a
   * person. `tool-result`: always as the tool result, for the calling model
   * to handle. `elicit`: through MCP elicitation when the client declares
   * that capability and the call is still open; otherwise as the tool
   * result. The bridge never answers on its own in either mode.
   */
  approvals: z.enum(['tool-result', 'elicit']).default('tool-result'),

  syncBudgetMs: z.number().int().min(0).max(2_147_483_647).default(30_000),

  maxTasks: z.number().int().positive().optional(),
  taskRetentionMs: z.number().int().min(0).max(2_147_483_647).default(3_600_000), // 1 hour

  retry: z
    .object({
      maxAttempts: z.number().int().min(1).default(3),
      initialDelayMs: z.number().int().min(0).max(2_147_483_647).default(500),
    })
    .prefault({}),

  logging: z
    .object({
      level: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
    })
    .prefault({}),

  /**
   * Trace context and optional caller metadata for outgoing A2A requests.
   * The caller's W3C `traceparent` / `tracestate` (MCP `_meta` or HTTP header)
   * is forwarded in the W3C HTTP headers. `parentAgentId` and
   * `propagatedMetadata`, when set, are sent as the A2A `Message.metadata`
   * entries `parent_agent_id` and `propagated_metadata`.
   */
  propagation: z
    .object({
      forwardTraceContext: z.boolean().default(true),
      parentAgentId: z.string().min(1).max(256).optional(),
      propagatedMetadata: z.record(z.string(), z.unknown()).optional(),
    })
    .prefault({}),
});

// ---------------------------------------------------------------------------
// Inferred Type
// ---------------------------------------------------------------------------

/** Fully-resolved bridge configuration after Zod parsing and defaults. */
export type BridgeConfig = z.infer<typeof BridgeConfigSchema>;

// ---------------------------------------------------------------------------
// Parser / Validator / Pretty-Printer
// ---------------------------------------------------------------------------

/**
 * Parse a JSON string into a validated {@link BridgeConfig}.
 *
 * Applies Zod defaults so the returned object is always fully populated.
 *
 * @param input - A JSON-encoded string representing the configuration.
 * @returns A validated and default-filled `BridgeConfig`.
 * @throws {z.ZodError} When the input fails schema validation.
 * @throws {SyntaxError} When the input is not valid JSON.
 */
export function parseConfig(input: string): BridgeConfig {
  const raw: unknown = JSON.parse(input);
  return BridgeConfigSchema.parse(raw);
}

/**
 * Validate an unknown value against the {@link BridgeConfigSchema}.
 *
 * Useful when the caller already has a parsed object (e.g. from merging
 * CLI flags, env vars, and a config file) and needs schema validation
 * without an intermediate JSON serialization step.
 *
 * @param input - An unknown value to validate.
 * @returns A validated and default-filled `BridgeConfig`.
 * @throws {z.ZodError} When the input fails schema validation.
 */
export function validateConfig(input: unknown): BridgeConfig {
  return BridgeConfigSchema.parse(input);
}

/**
 * Serialize a {@link BridgeConfig} to a formatted JSON string.
 *
 * The output is deterministic (keys in insertion order, 2-space indent)
 * and suitable for writing to a configuration file.
 *
 * Round-trip guarantee (Property 12):
 *   `parseConfig(prettyPrintConfig(config))` produces a semantically
 *   equivalent `BridgeConfig` for any valid input.
 *
 * @param config - A validated `BridgeConfig` object.
 * @returns A pretty-printed JSON string.
 */
export function prettyPrintConfig(config: BridgeConfig): string {
  return JSON.stringify(config, null, 2);
}
