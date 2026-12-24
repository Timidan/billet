// Writes the whole site to dist/, with the recorded data saved as files.
// Links are relative, so it works from any plain file server or subfolder. Only
// 404.html, which can show up at any address, expects the top of a domain.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { files } from '../server/index.mjs';
import { start } from './preview.mjs';

const dist = process.argv[2] ?? fileURLToPath(new URL('../dist/', import.meta.url));
const { app, root } = await start(0);
async function save(path) {
  const response = await fetch(root + '/' + path);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  const body = Buffer.from(await response.arrayBuffer());
  const to = dist + '/' + path;
  mkdirSync(dirname(to), { recursive:true });
  writeFileSync(to, body);
  return body;
}
for (const name of files.keys()) await save(name);
const saved = {};
for (const name of ['recorded.json', ...['state', 'invoices', 'payments', 'distributions', 'statements'].map(n => `api/${n}.json`)]) saved[name] = JSON.parse(await save(name));
for (const { w_address } of saved['api/invoices.json']) await save(`api/pay/${w_address}.json`);
for (const { event_id } of saved['api/statements.json']) await save(`api/statements/${event_id}.csv`);
app.close();
app.closeAllConnections();
console.log('Built ' + dist);
