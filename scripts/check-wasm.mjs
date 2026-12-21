import { isMain } from '../server/main.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

const name = isMain(import.meta.url) && process.argv[2] === 'retro' ? 'retro' : 'treasury';
const prebuilt = `contracts/${name}/prebuilt/${name}.wasm`;
const built = `target/wasm32v1-none/release/${name}.wasm`;

export function checkedWasm(file = existsSync(prebuilt) ? prebuilt : built) {
  const wasm = readFileSync(file);
  const expected = readFileSync(prebuilt + '.sha256', 'utf8').split(/\s/)[0];
  assert.equal(createHash('sha256').update(wasm).digest('hex'), expected, file + ' checksum mismatch');
  return wasm;
}

if (isMain(import.meta.url)) {
  assert.ok(checkedWasm(built).equals(checkedWasm(prebuilt)));
  console.log('Rebuilt WASM matches prebuilt and SHA-256');
}
