import { isMain } from './main.mjs';
import { encodeMuxedContractAddress, StrKey } from '@stellar/stellar-sdk';
import { immediate, openDb } from './ar.mjs';
import { decodeEvent, getEvents } from './stellar.mjs';

// Shared by atomic RPC page ingestion and independent replay into a fresh database.
export function recordEvents(db, config, events) {
  const { treasury } = config;
  const insert = db.prepare(`INSERT INTO events
    (event_id, tx_hash, event_index, ledger, contract, topic_xdr, value_xdr)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`);
  const invoice = db.prepare('SELECT id FROM invoices WHERE w_address = ? AND created_ledger <= ?');
  invoice.setReadBigInts(true);
  const payment = db.prepare(`INSERT INTO payments
    (event_id, from_addr, amount, mux_id, invoice_id, status) VALUES (?, ?, ?, ?, ?, ?)`);
  const credited = db.prepare('DELETE FROM pending_payments WHERE tx_hash = ?');
  const claim = db.prepare('INSERT INTO claims VALUES (?, ?, ?)');
  const distribution = db.prepare('INSERT INTO distributions VALUES (?, ?, ?, ?)');
  for (const event of events) {
    // RPC ids are ledger-position + "-" + zero-padded event index within the tx.
    const index = /^\d+-(\d+)$/.exec(event.id);
    if (!index) throw new Error('Invalid RPC event id');
    const result = insert.run(event.id, event.txHash, Number(index[1]), event.ledger,
      event.contractId, JSON.stringify(event.topic), event.value);
    if (!result.changes) continue;
    const data = decodeEvent(event, config);
    if (!data) continue;
    if ('payee' in data) {
      claim.run(event.id, data.payee, data.amount.toString());
    } else if ('amount' in data) {
      const mux = data.mux?.toString() ?? null;
      const id = mux === null ? null : invoice.get(encodeMuxedContractAddress(treasury, mux), event.ledger)?.id ?? null;
      payment.run(event.id, data.from, data.amount.toString(), mux, id, id === null ? 'UNMATCHED' : 'MATCHED');
      credited.run(event.txHash);
    } else {
      const legs = data.legs.map(([address, amount]) => [address, amount.toString()]);
      distribution.run(event.id, data.version, data.total.toString(), JSON.stringify(legs));
    }
  }
}

export async function reconcile(db, config, crashAfterEvents = false) {
  const { treasury, token, startLedger } = config;
  if (!StrKey.isValidContract(treasury) || !StrKey.isValidContract(token) ||
      !Number.isSafeInteger(startLedger) || startLedger < 1) {
    throw new Error('Set TREASURY, TOKEN and START_LEDGER');
  }
  const key = treasury + ':' + token;
  db.prepare('INSERT OR IGNORE INTO cursor(k, start_ledger) VALUES (?, ?)').run(key, startLedger);
  const position = db.prepare('SELECT * FROM cursor WHERE k = ?');
  const advance = db.prepare('UPDATE cursor SET paging_token = ? WHERE k = ? AND paging_token IS ?');

  while (true) {
    const current = position.get(key);
    const { events, cursor } = await getEvents(config, current);
    if (!Array.isArray(events) || !cursor) throw new Error('Invalid RPC event page');
    if (cursor === current.paging_token) {
      if (!events.length) return;
      throw new Error('Stalled RPC cursor');
    }
    immediate(db, () => {
      if (events.length) {
        recordEvents(db, config, events);
        if (crashAfterEvents) process.exit(2);
      }
      if (!advance.run(cursor, key, current.paging_token).changes) throw new Error('Concurrent cursor update');
    });
    // Even an empty page can move the cursor forward through quiet ledgers.
    if (!events.length) return;
  }
}

if (isMain(import.meta.url)) {
  const { BILLET_DB, RPC_URL, TREASURY, TOKEN, START_LEDGER } = process.env;
  const db = openDb(BILLET_DB ?? 'billet.sqlite');
  try {
    await reconcile(db, {
      url: RPC_URL ?? 'https://soroban-testnet.stellar.org',
      treasury: TREASURY, token: TOKEN, startLedger: Number(START_LEDGER),
    }, process.argv.includes('--crash-after-events'));
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.code === 'GAP' ? 3 : 1;
  } finally {
    db.close();
  }
}
