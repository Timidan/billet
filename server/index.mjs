import { isMain } from './main.mjs';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Contract, Keypair, Operation, scValToNative } from '@stellar/stellar-sdk';
import { importInvoices, openDb, resolve } from './ar.mjs';
import { reconcile } from './reconcile.mjs';
import { statements, statementCsv } from './statements.mjs';
import { bigints, readAgreements, replayAgreements } from './agreements.mjs';
import { balance, deposit, explorer, options, pendingPayment, receipts, server, submit, submitPayment, syncThrough } from './testnet.mjs';
import { walletCheckout } from './wallet.mjs';

const web = new URL('../web/', import.meta.url);
const types = { html:'text/html', css:'text/css', js:'text/javascript', svg:'image/svg+xml', woff2:'font/woff2', txt:'text/plain',
  wasm:'application/wasm', json:'application/json' };
const from = createRequire(import.meta.url).resolve;
// Everything the pages load. scripts/build.mjs writes the same list to dist/.
export const files = new Map([
  ...readdirSync(web).map(name => [name === 'home.html' ? 'index.html' : name, new URL(name, web)]),
  ['csv.js', from('csv-parse/browser/esm/sync')],
  ['qr.js', from('qrcode-generator')],
  ['varial.js', from('@stellar/varial-sdk')],
  ['stellar-sdk.js', fileURLToPath(new URL('../node_modules/@stellar/stellar-sdk/dist/stellar-sdk.min.js', import.meta.url))],
  ['agreement.wasm', new URL('../contracts/retro/prebuilt/retro.wasm', import.meta.url)],
]);
export const recorded = () => JSON.stringify(replayAgreements(readAgreements()), bigints);

function testnet(db, config, path) {
  function demoKey() {
    const key = Keypair.fromSecret(readFileSync(path + '.payer', 'utf8'));
    if (key.publicKey() !== config.payer) throw new Error('Payer and receipts belong to different runs');
    return key;
  }
  return {
    balance: () => balance(config),
    async config() {
      // The instance includes reserves for former payees after a split change.
      const { entries } = await server.getLedgerEntries(new Contract(config.treasury).getFootprint());
      const storage = entries[0]?.val.contractData.val.instance.storage;
      if (!storage) throw new Error('Treasury storage unavailable. Try Reconcile again.');
      const fields = new Map(storage.map(({ key, val }) => [scValToNative(key)[0], val]));
      const [version, split] = scValToNative(fields.get('Split'));
      const totalUnclaimed = fields.has('TotalUnclaimed') ? scValToNative(fields.get('TotalUnclaimed')) : 0n;
      return { version, split, totalUnclaimed };
    },
    latestLedger: async () => (await server.getHealth()).latestLedger,
    reconcile: () => reconcile(db, config),
    topUp: (destination, asset, amount) => submit(demoKey(), Operation.payment({ destination, asset, amount }), true),
    async send(to, amount) {
      const key = demoKey();
      const op = to ? deposit(config, config.payer, to, amount) : new Contract(config.treasury).call('distribute');
      const { txHash } = await (to ? submitPayment(db, to, key, op) : submit(key, op));
      const confirmed = { txHash, link: explorer(txHash) };
      try {
        await syncThrough(db, config, txHash);
        return { ...confirmed, synced: true };
      } catch (error) {
        console.error('Post-confirmation reconciliation failed', txHash, error.message);
        return { ...confirmed, synced: false, warning: 'Confirmed on-chain. Click Reconcile to refresh the ledger.' };
      }
    },
  };
}

async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Error('Expected JSON');
  if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw new Error('Invalid origin');
  let raw = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1_000_000) throw new Error('Import exceeds 1 MB');
  }
  return JSON.parse(raw || '{}');
}

export function createApp(db, config, actions) {
  const readOnly = actions.readOnly === true;
  const hosts = new Set(['127.0.0.1', 'localhost']);
  const limits = new Map();
  let queue = Promise.resolve();
  function enqueue(job) {
    const work = queue.then(job);
    queue = work.catch(() => {});
    return work;
  }

  // Several open invoice tabs can share one RPC pass. Never race the merchant's cursor.
  let refresh;
  async function payerInvoice(address, queued = false) {
    const asset = {symbol:config.symbol, assetIssuer:config.issuer ?? null, networkPassphrase:config.network, readOnly};
    const row = db.prepare('SELECT id FROM invoices WHERE w_address = ?').get(address);
    if (!row) return null;
    if (queued) await actions.reconcile();
    else if (!readOnly) {
      refresh ??= enqueue(actions.reconcile).finally(() => { refresh = null; });
      await refresh;
    }
    const invoice = db.prepare('SELECT ref, w_address, amount_due, paid, status FROM invoice_status WHERE id = ?').get(row.id);
    const payments = db.prepare(`SELECT e.tx_hash, e.ledger, p.amount, p.status FROM payments p JOIN events e USING(event_id)
      WHERE p.invoice_id = ? ORDER BY e.event_id`).all(row.id);
    return { ...invoice, payments, ...asset, pending:readOnly ? undefined : await pendingPayment(db, address) };
  }
  const checkout = walletCheckout(db, config, address => payerInvoice(address, true), actions.topUp);

  async function treasuryState() {
    const [{ split, version, totalUnclaimed }, funds] = await Promise.all([actions.config(), actions.balance()]);
    const available = funds - totalUnclaimed;
    if (available < 0n) throw new Error('Treasury balance changed. Reconcile and try again.');
    return { split, version, balance: String(funds), totalUnclaimed: String(totalUnclaimed), available: String(available) };
  }

  async function change(path, input) {
    if (['/api/wallet/prepare', '/api/wallet/submit', '/api/wallet/setup'].includes(path)) return checkout(path, input);
    if (path === '/api/invoices/import') {
      const { last } = db.prepare('SELECT COALESCE(MAX(ledger), 0) AS last FROM events').get();
      // The latest known ledger is closed, even if its deposits have not been indexed locally.
      const createdLedger = Math.max(await actions.latestLedger(), last) + 1;
      const format = input.csv ? 'csv' : 'json';
      return { imported: importInvoices(db, config.treasury, input.rows ?? input.csv ?? input, format, createdLedger) };
    }
    if (path === '/api/resolve') {
      const invoice = db.prepare('SELECT id FROM invoices WHERE ref = ?').get(input.ref);
      if (!invoice) throw new Error('Enter an existing invoice reference');
      resolve(db, input.eventId, invoice.id, input.note || 'Assigned to ' + input.ref);
      return { status: 'RESOLVED' };
    }
    if (path === '/api/reconcile') {
      await actions.reconcile();
      return { reconciled: true };
    }
    if (path === '/api/demo/distribute') {
      if ((await treasuryState()).available === '0') throw new Error('No funds to distribute');
      return actions.send();
    }
    if (path === '/api/demo/pay') {
      // An external payment may have landed since the dashboard last refreshed.
      await actions.reconcile();
      const invoice = db.prepare('SELECT * FROM invoice_status WHERE id = ?').get(input.id);
      if (!invoice) throw new Error('Unknown invoice');
      if (input.expectedPaid !== invoice.paid) {
        throw new Error('Payment history changed. Check the remaining amount before paying again.');
      }
      const due = BigInt(invoice.amount_due) - BigInt(invoice.paid);
      if (due <= 0n) throw new Error('Invoice already settled');
      const amount = new Map([['exact', due], ['underpay', due * 2n / 5n],
        ['overpay', due + (due + 4n) / 5n]]).get(input.mode ?? 'exact');
      if (!amount) throw new Error('Choose a valid payment amount');
      return actions.send(invoice.w_address, amount);
    }
    throw new Error('Unknown action');
  }

  return createServer(async (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self' https://soroban-testnet.stellar.org https://friendbot.stellar.org; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const json = (data, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    try {
      const host = req.headers.host?.toLowerCase().replace(/:\d+$/, '');
      // The recorded ledger is public and can't be changed, so any address may show it.
      if (!readOnly && !hosts.has(host)) return json({ error: 'Invalid Host' }, 403);
      // The static build saves each reply as a .json file, so pages ask for that name here too.
      const path = new URL(req.url, 'http://localhost').pathname.replace(/^(\/api\/.+)\.json$/, '$1');
      if (path === '/favicon.ico') { res.writeHead(204); return res.end(); }
      const name = path === '/' ? 'index.html' : path.slice(1);
      if (req.method === 'GET' && files.has(name)) {
        const type = types[extname(name).slice(1)];
        res.setHeader('Content-Type', type.startsWith('text/') ? type + '; charset=utf-8' : type);
        return res.end(readFileSync(files.get(name)));
      }
      if (req.method === 'GET' && path === '/recorded.json') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.end(recorded());
      }
      if (!path.startsWith('/api/')) {
        res.writeHead(404, { 'Content-Type':'text/html; charset=utf-8' });
        return res.end(readFileSync(files.get('404.html')));
      }
      if (!config) return json({ error: 'Run pnpm demo, then restart pnpm web to open your ledger.' }, 503);
      if (req.method === 'GET') {
        if (path.startsWith('/api/pay/')) {
          const invoice = await payerInvoice(path.slice('/api/pay/'.length));
          return invoice ? json(invoice) : json({ error: 'Invoice not found' }, 404);
        }
        if (path === '/api/statements') return json(statements(db, config));
        const csv = /^\/api\/statements\/(\d+-\d+)\.csv$/.exec(path);
        if (csv) {
          const batch = statements(db, config).find(b => b.event_id === csv[1]);
          if (!batch) return json({ error: 'Statement not found' }, 404);
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="billet-statement-' + batch.number + '.csv"' });
          return res.end(statementCsv(batch, config));
        }
        if (path === '/api/state') {
          const { treasury, token, storage, symbol, issuer, network, url } = config;
          const setup = (config.transactions ?? [])
            .filter(t => ['Deploy treasury', 'Deploy SAC', 'Rotate split'].includes(t.step))
            .map(({ step, ledger, txHash }) => ({ step, ledger, txHash }));
          return json({ treasury, token, ...await treasuryState(), storage, symbol, readOnly, setup,
            assetIssuer: issuer ?? null, networkPassphrase: network, rpcUrl: url });
        }
        if (path === '/api/invoices') return json(db.prepare('SELECT * FROM invoice_status ORDER BY id').all());
        if (path === '/api/payments' || path === '/api/distributions') {
          const source = path === '/api/payments' ? 'payments' : `(
            SELECT event_id, version, total, legs_json, 'distribution' AS kind FROM distributions
            UNION ALL
            SELECT event_id, NULL, amount, json_array(json_array(payee, amount)), 'claim' FROM claims
          )`;
          const rows = db.prepare(`SELECT t.*, e.tx_hash, e.ledger FROM ${source} t JOIN events e USING(event_id)
            ORDER BY e.event_id DESC`).all();
          return json(rows.map(r => ({ ...r, link: explorer(r.tx_hash) })));
        }
      }
      if (req.method !== 'POST') return json({ error: 'Not found' }, 404);
      if (readOnly) return json({ error: 'Read-only Testnet replay' }, 403);
      const input = await body(req);
      if (path.startsWith('/api/demo/') || path.startsWith('/api/wallet/')) {
        const now = Date.now();
        const ip = req.socket.remoteAddress;
        for (const [key, times] of limits) if (times.at(-1) <= now - 60000) limits.delete(key);
        const recent = (limits.get(ip) ?? []).filter(t => t > now - 60000);
        if (recent.length >= 10) return json({ error: '10 demo requests per minute. Try again shortly.' }, 429);
        limits.set(ip, [...recent, now]);
      }
      json(await enqueue(() => change(path, input)));
    } catch (err) {
      json({ error: err.message }, 400);
    }
  });
}

if (isMain(import.meta.url)) {
  const args = options();
  if (args.offline) throw new Error('Use pnpm verify --offline for local replay');
  const config = existsSync(args.file) && existsSync(args.db) ? receipts(args.file) : null;
  const db = config && openDb(args.db);
  if (db && !db.prepare('SELECT 1 FROM cursor WHERE k = ?').get(config.treasury + ':' + config.token)) {
    throw new Error('Database and receipts belong to different runs');
  }
  const host = process.env.HOST || '127.0.0.1';
  if (process.env.PUBLIC_HOST || !['127.0.0.1', 'localhost'].includes(host)) {
    throw new Error('The writable demo requires loopback. Use pnpm start or the static build for read-only access.');
  }
  const port = Number(process.env.PORT || 3000);
  const app = createApp(db, config, testnet(db, config, args.db));
  app.listen(port, host, () => {
    console.log(`Billet · http://${host}:${app.address().port}`);
    if (!config) console.log('Run pnpm demo and restart to load Testnet receipts.');
  });
}
