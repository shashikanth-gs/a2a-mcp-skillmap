/**
 * Feature: a2a-mcp-skillmap
 * - Property 8: Response Projector Mode Invariants — validates Requirements 6.2, 6.3, 6.4
 * - Property 9: Response Projector Schema Validity — validates Requirements 6.7, 18.5
 * - Property 10: Response Projector Determinism   — validates Requirements 11.2
 */

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { z } from 'zod';
import { DefaultResponseProjector } from '../../src/core/response-projector.js';
import type { CanonicalResult, ProjectionContext, ResponseMode } from '../../src/types/index.js';

// ---------------------------------------------------------------------------
// MCP CallToolResult schema — approximate but sufficient for Property 9
// ---------------------------------------------------------------------------

const contentBlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('image'),
    data: z.string(),
    mimeType: z.string(),
  }),
  z.object({
    type: z.literal('audio'),
    data: z.string(),
    mimeType: z.string(),
  }),
  z.object({
    type: z.literal('resource'),
    resource: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal('resource_link'),
    uri: z.string(),
    name: z.string(),
    mimeType: z.string().optional(),
  }),
]);

const callToolResultSchema = z.object({
  content: z.array(contentBlockSchema).min(1),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
  isError: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

const jsonPrimitiveArb = fc.oneof(
  fc.string({ maxLength: 20 }),
  fc.integer({ min: -1_000_000, max: 1_000_000 }),
  fc.boolean(),
  fc.constant(null),
);

const artifactArb = fc.record({
  type: fc.constantFrom('application/json', 'text/plain'),
  data: fc.oneof(jsonPrimitiveArb, fc.dictionary(fc.string({ maxLength: 8 }), jsonPrimitiveArb)),
  name: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
});

const canonicalResultArb: fc.Arbitrary<CanonicalResult> = fc.record({
  status: fc.constantFrom('success', 'error') as fc.Arbitrary<'success' | 'error'>,
  taskId: fc.option(fc.uuid(), { nil: undefined }),
  taskState: fc.option(fc.constantFrom('running', 'completed', 'failed', 'cancelled'), {
    nil: undefined,
  }) as fc.Arbitrary<'running' | 'completed' | 'failed' | 'cancelled' | undefined>,
  artifacts: fc.array(artifactArb, { maxLength: 3 }),
  metadata: fc.record({
    agentUrl: fc.constantFrom('https://a.com', 'https://b.io'),
    skillId: fc.stringMatching(/^[a-z][a-z0-9_-]{0,10}$/),
    durationMs: fc.integer({ min: 0, max: 60_000 }),
    correlationId: fc.stringMatching(/^[A-Za-z0-9-]{8,36}$/),
    a2aTaskId: fc.option(fc.string({ minLength: 1, maxLength: 20 }), {
      nil: undefined,
    }),
  }),
});

const modes: ResponseMode[] = ['structured', 'compact', 'artifact', 'raw'];

function makeContext(mode: ResponseMode): ProjectionContext {
  return { mode, toolName: 'test-tool', correlationId: 'corr-1' };
}

// ---------------------------------------------------------------------------
// Property 8: Mode invariants
// ---------------------------------------------------------------------------

describe('Property 8: Response Projector Mode Invariants', () => {
  const projector = new DefaultResponseProjector();

  it('every mode carries the answer in content and in structuredContent.text', () => {
    const answerArb = fc.array(
      fc.string({ minLength: 1, maxLength: 20 }).filter((text) => text.trim() !== ''),
      { minLength: 1, maxLength: 3 },
    );
    fc.assert(
      fc.property(canonicalResultArb, answerArb, fc.constantFrom(...modes), (base, texts, mode) => {
        const r: CanonicalResult = {
          ...base,
          artifacts: texts.map((text) => ({
            type: 'application/json',
            data: { parts: [{ kind: 'text', text }] },
          })),
        };
        const out = projector.project(r, makeContext(mode));
        const structured = out.structuredContent as { status: string; text: string };
        expect(structured.status).toBe(r.status);
        const content = out.content
          .map((block) => (block.type === 'text' ? block.text : ''))
          .join('\n');
        for (const text of texts) {
          expect(structured.text).toContain(text);
          // Raw mode serializes the A2A payload, so the text is JSON-escaped there.
          expect(content).toContain(mode === 'raw' ? JSON.stringify(text).slice(1, -1) : text);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('compact mode is one answer block plus the task fields', () => {
    fc.assert(
      fc.property(canonicalResultArb, (r) => {
        const out = projector.project(r, makeContext('compact'));
        expect(out.content[0]!.type).toBe('text');
        expect(out.content.length).toBeLessThanOrEqual(2);
        expect(out.structuredContent).not.toHaveProperty('artifacts');
        expect(out.structuredContent).toMatchObject({
          text: (out.content[0] as { text: string }).text,
        });
      }),
      { numRuns: 100 },
    );
  });

  it('raw mode preserves every artifact data byte-for-byte', () => {
    fc.assert(
      fc.property(canonicalResultArb, (r) => {
        const out = projector.project(r, makeContext('raw'));
        const first = out.content[1]!;
        expect(first.type).toBe('text');
        const payload: unknown =
          r.artifacts.length === 1 ? r.artifacts[0]!.data : r.artifacts.map((a) => a.data);
        expect((first as { text: string }).text).toBe(JSON.stringify(payload));
        // structuredContent.raw carries the same payload for programmatic access.
        expect((out.structuredContent as { raw: unknown }).raw).toEqual(payload);
      }),
      { numRuns: 100 },
    );
  });

  it('artifact mode emits typed blocks and includes available task correlation', () => {
    fc.assert(
      fc.property(canonicalResultArb, (r) => {
        const out = projector.project(r, makeContext('artifact'));
        expect(out.content.length).toBeGreaterThanOrEqual(1);
        for (const block of out.content) {
          expect(['text', 'image', 'audio', 'resource', 'resource_link']).toContain(block.type);
        }
        expect(out.structuredContent).toMatchObject({ status: r.status });
        expect(typeof out.structuredContent?.text).toBe('string');
        expect(out.structuredContent?.artifacts).toHaveLength(r.artifacts.length);
        if (r.taskId !== undefined) {
          expect(out.structuredContent).toMatchObject({ taskId: r.taskId });
        }
      }),
      { numRuns: 100 },
    );
  });
});

// ---------------------------------------------------------------------------
// Property 9: Schema validity
// ---------------------------------------------------------------------------

describe('Property 9: Response Projector Schema Validity', () => {
  const projector = new DefaultResponseProjector();

  it('every projected CallToolResult is schema-valid across all modes', () => {
    fc.assert(
      fc.property(canonicalResultArb, fc.constantFrom(...modes), (r, mode) => {
        const out = projector.project(r, makeContext(mode));
        const parsed = callToolResultSchema.safeParse(out);
        if (!parsed.success) {
          /* c8 ignore next */
          throw new Error(`Schema invalid for mode=${mode}: ${parsed.error.message}`);
        }
        expect(parsed.success).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});

// ---------------------------------------------------------------------------
// Property 10: Determinism
// ---------------------------------------------------------------------------

describe('Property 10: Response Projector Determinism', () => {
  const projector = new DefaultResponseProjector();

  it('projecting the same input twice yields byte-equivalent output', () => {
    fc.assert(
      fc.property(canonicalResultArb, fc.constantFrom(...modes), (r, mode) => {
        const a = projector.project(r, makeContext(mode));
        const b = projector.project(r, makeContext(mode));
        expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      }),
      { numRuns: 100 },
    );
  });
});
