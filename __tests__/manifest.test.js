// soundbase-plugin.json is valid against the plugin contract, and stays in step
// with driver/models.js.
//   node --test __tests__/manifest.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { validateManifest } from '@soundbase/plugin-contract';
import { PRODUCTS } from '../driver/models.js';

const manifest = JSON.parse(readFileSync(new URL('../soundbase-plugin.json', import.meta.url), 'utf8'));

test('manifest validates against the contract', () => {
  const result = validateManifest(manifest);
  assert.ok(result.ok, 'validateManifest: ' + (result.errors ?? []).join('; '));
});

test('manifest products match driver/models.js', () => {
  const manifestIds = manifest.products.map((p) => p.deviceTypeId).sort();
  const modelIds = PRODUCTS.map((p) => p.deviceTypeId).sort();
  assert.deepEqual(manifestIds, modelIds);
});

test('every state key a layout binds is declared', () => {
  const declared = new Set(manifest.stateKeys.map((k) => (typeof k === 'string' ? k : k.key)));
  for (const p of manifest.products) {
    for (const node of [...p.layout.channel, ...p.layout.device]) {
      for (const bind of [node.bind, node.visibleWhen?.bind].filter(Boolean)) {
        assert.ok(declared.has(bind.split('.').slice(0, bind.startsWith('x.') ? 3 : 1).join('.')), `${p.deviceTypeId}: ${bind}`);
      }
    }
  }
});

test('the manufacturer logo files exist and are small enough for the host', () => {
  for (const p of manifest.products) {
    for (const file of Object.values(p.manufacturer.logo)) {
      const size = statSync(new URL(`../${file}`, import.meta.url)).size;
      assert.ok(size > 0 && size <= 64 * 1024, `${file}: ${size} bytes`);
    }
  }
});
