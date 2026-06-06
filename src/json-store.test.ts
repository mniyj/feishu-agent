import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readJsonFile, writeJsonFileAtomic } from './json-store.js';

test('writeJsonFileAtomic writes readable JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-agent-store-'));
  const path = join(dir, 'state.json');

  writeJsonFileAtomic(path, { version: 1, items: ['a'] });
  assert.deepEqual(readJsonFile(path, { version: 0, items: [] }), {
    version: 1,
    items: ['a'],
  });
});

test('readJsonFile backs up corrupt JSON and returns fallback', () => {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-agent-store-'));
  const path = join(dir, 'state.json');
  writeFileSync(path, '{bad');

  const fallback = { version: 1, items: [] };
  assert.deepEqual(readJsonFile(path, fallback), fallback);
  assert.equal(readdirSync(dir).some((name) => name.startsWith('state.json.corrupt-')), true);
});
