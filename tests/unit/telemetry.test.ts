import { describe, it, expect } from 'vitest';
import { setOtelTracer, getOtelTracer, type OtelTracerLike } from '../../src/core/telemetry.js';

describe('OTEL tracer registry', () => {
  it('holds no tracer until one is registered and forgets it again', () => {
    setOtelTracer(undefined);
    expect(getOtelTracer()).toBeUndefined();
    const tracer: OtelTracerLike = { startSpan: () => ({ setAttribute() {}, end() {} }) };
    setOtelTracer(tracer);
    expect(getOtelTracer()).toBe(tracer);
    setOtelTracer(undefined);
    expect(getOtelTracer()).toBeUndefined();
  });
});
