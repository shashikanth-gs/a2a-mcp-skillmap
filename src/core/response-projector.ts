/**
 * ResponseProjector — shape a `CanonicalResult` into an MCP `CallToolResult`.
 *
 * The 1.0 tool-result contract (documented in `docs/tool-results.md`):
 * every successful result carries the answer in BOTH MCP result fields, so a
 * client that reads only `content` and a client that reads only
 * `structuredContent` receive the same answer.
 *
 *   - `content`: the answer as MCP content blocks, followed by one JSON text
 *     block with the session and task fields.
 *   - `structuredContent`: `{ status, text, sessionId?, taskId?, taskState?,
 *     a2aTaskId?, agent?, requestId?, waiting?, artifacts?, metadata?, raw? }`. `text` is the
 *     answer; the mode only decides how much detail travels next to it.
 *
 * Modes:
 *   - `artifact` (default): typed content blocks (text, image, audio,
 *     resource links); `structuredContent.artifacts` describes each artifact.
 *   - `compact`: one text block with the answer; no artifact list.
 *   - `structured`: answer text plus the full canonical artifacts and
 *     invocation metadata in `structuredContent`.
 *   - `raw`: the original A2A payload as JSON in `content` and under
 *     `structuredContent.raw`.
 *
 * The projector is deterministic: identical inputs produce byte-equivalent
 * outputs across invocations (Property 10).
 *
 * @module core/response-projector
 */

import type { CallToolResult, ContentBlock } from '@modelcontextprotocol/sdk/types.js';
import type { CanonicalResult, ProjectionContext, ResponseProjector } from '../types/index.js';

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

export class DefaultResponseProjector implements ResponseProjector {
  project(result: CanonicalResult, context: ProjectionContext): CallToolResult {
    switch (context.mode) {
      case 'structured':
        return this.projectStructured(result, context);
      case 'compact':
        return this.projectCompact(result, context);
      case 'artifact':
        return this.projectArtifact(result, context);
      case 'raw':
        return this.projectRaw(result, context);
      /* c8 ignore next 2 -- type narrowing guards the switch */
      default:
        throw new Error(`Unknown response mode: ${String(context.mode)}`);
    }
  }

  // -------------------------------------------------------------------------
  // Mode implementations
  // -------------------------------------------------------------------------

  private projectStructured(result: CanonicalResult, _context: ProjectionContext): CallToolResult {
    const text = answerText(result);
    return {
      content: appendTaskMetadata([{ type: 'text', text }], result),
      structuredContent: { ...envelope(result, text), ...serializeStructured(result) },
    };
  }

  private projectCompact(result: CanonicalResult, _context: ProjectionContext): CallToolResult {
    const text = answerText(result);
    return {
      content: appendTaskMetadata([{ type: 'text', text }], result),
      structuredContent: envelope(result, text),
    };
  }

  private projectArtifact(result: CanonicalResult, _context: ProjectionContext): CallToolResult {
    // Each A2A part is mapped to the most faithful MCP content block so that
    // multimodal responses (image, audio, file) survive the bridge.
    const blocks = answerBlocks(result);
    const text = blocksText(blocks);
    return {
      content: appendTaskMetadata(blocks, result),
      structuredContent: {
        ...envelope(result, text),
        artifacts: result.artifacts.map(describeArtifact),
      },
    };
  }

  private projectRaw(result: CanonicalResult, _context: ProjectionContext): CallToolResult {
    // Preserve every artifact's raw A2A data verbatim. If there is exactly
    // one artifact we emit its data directly so simple responses stay
    // uncluttered; multi-artifact responses emit the full array.
    const payload: unknown =
      result.artifacts.length === 1
        ? result.artifacts[0]!.data
        : result.artifacts.map((a) => a.data);
    // The answer as text comes first: streamed text arrives as many small
    // parts, which a reader of the raw JSON alone would have to reassemble.
    const text = answerText(result);
    return {
      content: appendTaskMetadata(
        [
          { type: 'text', text },
          { type: 'text', text: JSON.stringify(payload) },
        ],
        result,
      ),
      structuredContent: {
        ...envelope(result, text),
        ...serializeStructured(result),
        raw: payload,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers — all pure and deterministic
// ---------------------------------------------------------------------------

/**
 * Walk an A2A artifact's `data` field and append MCP content blocks for
 * every part. The output is multimodal-aware:
 *
 *   text part           → { type: "text",  text }
 *   file part + image   → { type: "image", data: base64, mimeType }
 *   file part + audio   → { type: "audio", data: base64, mimeType }
 *   file part + uri     → { type: "resource", resource: { uri, mimeType? } }
 *   file part + other   → { type: "text", text: "[file: <name>]" }   (no blob; user opt-out)
 *   data part           → { type: "text", text: JSON.stringify(data) }
 *
 * Payloads that are not a Message-shaped object fall back to a single JSON
 * text block so nothing is silently dropped.
 */
function extractBlocks(data: unknown, out: ContentBlock[]): void {
  if (typeof data === 'string') {
    out.push({ type: 'text', text: data });
    return;
  }
  if (data === null || typeof data !== 'object') {
    out.push({ type: 'text', text: JSON.stringify(data) });
    return;
  }
  const obj = data as Record<string, unknown>;
  const parts = obj['parts'];
  if (!Array.isArray(parts)) {
    out.push({ type: 'text', text: JSON.stringify(data) });
    return;
  }

  // A2A streams text as appended parts of one artifact. Consecutive text
  // parts of the same artifact are one text, so they form one block.
  let open: { type: 'text'; text: string } | undefined;
  for (const part of parts) {
    if (part === null || typeof part !== 'object') continue;
    const p = part as Record<string, unknown>;
    const kind = p['kind'];

    if (kind === 'text' && typeof p['text'] === 'string') {
      if (open) {
        open.text += p['text'];
      } else {
        open = { type: 'text', text: p['text'] };
        out.push(open);
      }
      continue;
    }
    open = undefined;

    if (kind === 'data') {
      out.push({ type: 'text', text: JSON.stringify(p['data']) });
      continue;
    }

    if (kind === 'file') {
      const file = (p['file'] as Record<string, unknown> | undefined) ?? {};
      const mimeType = typeof file['mimeType'] === 'string' ? file['mimeType'] : undefined;
      const name = typeof file['name'] === 'string' ? file['name'] : undefined;
      const uri = typeof file['uri'] === 'string' ? file['uri'] : undefined;
      const bytes = typeof file['bytes'] === 'string' ? file['bytes'] : undefined;

      // URI-first: MCP's `resource_link` block surfaces the file to the client
      // as a reference without requiring us to inline bytes.
      if (uri !== undefined) {
        const link: {
          type: 'resource_link';
          uri: string;
          name: string;
          mimeType?: string;
        } = {
          type: 'resource_link',
          uri,
          name: name ?? uri,
        };
        if (mimeType !== undefined) link.mimeType = mimeType;
        out.push(link);
        continue;
      }

      // Inline base64 bytes only get promoted for image/audio — MCP has
      // first-class blocks for those. All other MIME types degrade to a
      // placeholder per the operator's choice (no base64 blobs).
      if (bytes !== undefined && mimeType !== undefined) {
        if (mimeType.startsWith('image/')) {
          out.push({ type: 'image', data: bytes, mimeType });
          continue;
        }
        if (mimeType.startsWith('audio/')) {
          out.push({ type: 'audio', data: bytes, mimeType });
          continue;
        }
      }

      const label = name ?? uri ?? mimeType ?? 'unnamed';
      out.push({ type: 'text', text: `[file: ${String(label)}]` });
    }
  }
}

function answerBlocks(result: CanonicalResult): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  for (const artifact of result.artifacts) extractBlocks(artifact.data, blocks);
  // The MCP CallToolResult schema requires at least one content entry.
  if (blocks.length === 0) {
    const text =
      result.taskId !== undefined
        ? `Task ${result.taskId} (${result.taskState ?? 'unknown'}).`
        : '';
    blocks.push({ type: 'text', text });
  }
  return blocks;
}

/** The answer as plain text: text blocks verbatim, other blocks as a short label. */
function blocksText(blocks: ContentBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case 'text':
          return block.text;
        case 'resource_link':
          return `[file: ${block.name}] ${block.uri}`;
        case 'image':
        case 'audio':
          return `[${block.type}: ${block.mimeType}]`;
        /* c8 ignore next 2 -- extractBlocks emits only the block types above */
        default:
          return '';
      }
    })
    .filter((text) => text !== '')
    .join('\n\n');
}

function answerText(result: CanonicalResult): string {
  return blocksText(answerBlocks(result));
}

/** Fields every successful `structuredContent` carries, in every mode. */
function envelope(result: CanonicalResult, text: string): Record<string, unknown> {
  return { status: result.status, text, ...taskMetadata(result) };
}

/** Artifact summary for `artifact` mode: what each artifact holds, without its payload. */
function describeArtifact(artifact: CanonicalResult['artifacts'][number]): Record<string, unknown> {
  const data =
    artifact.data !== null && typeof artifact.data === 'object'
      ? (artifact.data as Record<string, unknown>)
      : {};
  const name = artifact.name ?? (typeof data['name'] === 'string' ? data['name'] : undefined);
  const parts = Array.isArray(data['parts'])
    ? data['parts'].flatMap((part: unknown) => {
        if (part === null || typeof part !== 'object') return [];
        const p = part as Record<string, unknown>;
        if (typeof p['kind'] !== 'string') return [];
        const file =
          p['file'] !== null && typeof p['file'] === 'object'
            ? (p['file'] as Record<string, unknown>)
            : {};
        return [
          {
            kind: p['kind'],
            ...(typeof file['mimeType'] === 'string' ? { mimeType: file['mimeType'] } : {}),
            ...(typeof file['name'] === 'string' ? { name: file['name'] } : {}),
            ...(typeof file['uri'] === 'string' ? { uri: file['uri'] } : {}),
          },
        ];
      })
    : undefined;
  return {
    type: artifact.type,
    ...(name ? { name } : {}),
    ...(parts ? { parts } : {}),
  };
}

/**
 * Deterministic JSON serialization that skips `undefined` values but preserves
 * everything else the canonical result carries.
 */
function serializeStructured(result: CanonicalResult): Record<string, unknown> {
  // Manually project fields so the output is stable regardless of whether
  // upstream code added optional properties in varying orders.
  const out: Record<string, unknown> = {
    status: result.status,
    artifacts: result.artifacts.map((a) => {
      const artifact: Record<string, unknown> = {
        type: a.type,
        data: a.data,
      };
      if (a.name !== undefined) artifact['name'] = a.name;
      return artifact;
    }),
    metadata: {
      agentUrl: result.metadata.agentUrl,
      skillId: result.metadata.skillId,
      durationMs: result.metadata.durationMs,
      correlationId: result.metadata.correlationId,
      ...(result.metadata.a2aTaskId !== undefined ? { a2aTaskId: result.metadata.a2aTaskId } : {}),
    },
  };
  return out;
}

function taskMetadata(result: CanonicalResult): Record<string, unknown> {
  const { taskId, taskState, sessionId, waiting, metadata, agent } = result;
  // `requestId` is the bridge's own id for the request; `waiting` is the
  // agent's status message and nothing else.
  const { requestId, ...message } = waiting ?? {};
  return {
    ...(taskId !== undefined ? { taskId } : {}),
    ...(taskState !== undefined ? { taskState } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(taskId !== undefined && metadata.a2aTaskId !== undefined
      ? { a2aTaskId: metadata.a2aTaskId }
      : {}),
    ...(waiting !== undefined && agent !== undefined ? { agent } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
    ...(waiting !== undefined ? { waiting: message } : {}),
  };
}

function appendTaskMetadata(content: ContentBlock[], result: CanonicalResult): ContentBlock[] {
  const metadata = taskMetadata(result);
  // In `content` the agent's text already stands between the markers. The JSON
  // block keeps the ids and the non-text parts and does not repeat that text.
  const waiting = metadata['waiting'] as { parts?: unknown[] } | undefined;
  if (waiting) {
    const { message: _message, parts, ...ids } = waiting as Record<string, unknown>;
    const other = (Array.isArray(parts) ? parts : []).filter(
      (part) => (part as { kind?: unknown } | null)?.kind !== 'text',
    );
    metadata['waiting'] = { ...ids, ...(other.length > 0 ? { parts: other } : {}) };
  }
  if (Object.keys(metadata).length > 0)
    content.push({ type: 'text', text: JSON.stringify(metadata) });
  return content;
}
