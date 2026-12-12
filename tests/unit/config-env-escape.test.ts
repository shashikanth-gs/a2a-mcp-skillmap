import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ConfigLoadError, loadConfig } from '../../src/config/loader.js';

const dir = mkdtempSync(join(tmpdir(), 'skillmap-config-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const OPEN = '$' + '{';

function load(token: string, env: Record<string, string>) {
  const filePath = join(dir, 'config-' + Math.random().toString(36).slice(2) + '.json');
  writeFileSync(
    filePath,
    JSON.stringify({ agents: [{ url: 'https://a.example', auth: { mode: 'bearer', token } }] }),
  );
  return loadConfig({ filePath, env }).agents[0]!.auth.token;
}

describe('environment references in a config file', () => {
  it('substitutes a reference and applies a fallback', () => {
    expect(load(OPEN + 'TOKEN}', { TOKEN: 'secret' })).toBe('secret');
    expect(load(OPEN + 'TOKEN:-spare}', {})).toBe('spare');
  });

  it('fails on a reference to a variable that is not set', () => {
    expect(() => load(OPEN + 'TOKEN}', {})).toThrow(ConfigLoadError);
  });

  it('keeps an escaped reference as literal text and does not read the environment for it', () => {
    // "$${NAME}" in the file stands for the literal characters "${NAME}".
    expect(load('abc$' + OPEN + 'NAME}xyz', { NAME: 'never used' })).toBe(
      'abc' + OPEN + 'NAME}xyz',
    );
    expect(load('$' + OPEN + 'UNSET}', {})).toBe(OPEN + 'UNSET}');
    // An escape and a real reference in one value.
    expect(load('$' + OPEN + 'A}-' + OPEN + 'B}', { B: 'b' })).toBe(OPEN + 'A}-b');
  });
});
