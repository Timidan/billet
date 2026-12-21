import { scValToNative, xdr } from '@stellar/stellar-sdk';

const sum = rows => rows.reduce((total, row) => total + BigInt(row.amount), 0n);
const decode = value => scValToNative(xdr.ScVal.fromXdr(value, 'base64'));

// The contract distributes all unreserved funds. A batch therefore starts just
// after the preceding distributed event, even within the same transaction.
export function statements(db, config) {
  const rows = db.prepare(`SELECT e.*, p.from_addr, p.amount, p.mux_id, p.invoice_id, p.status,
    p.resolved_note, i.ref, i.status AS invoice_status, d.version, d.total, d.legs_json,
    c.payee, c.amount AS redeemed FROM events e
    LEFT JOIN payments p USING(event_id) LEFT JOIN invoice_status i ON i.id = p.invoice_id
    LEFT JOIN distributions d USING(event_id) LEFT JOIN claims c USING(event_id)
    ORDER BY e.event_id`);
  const batches = [], owed = new Map();
  let payments = [], reserves = [];
  for (const row of rows.iterate()) {
    const { event_id, ledger, tx_hash, version, payee } = row;
    if (row.from_addr) {
      const { from_addr, amount, mux_id, invoice_id, status, resolved_note, ref, invoice_status } = row;
      payments.push({ event_id, ledger, tx_hash, from_addr, amount, mux_id, invoice_id, status,
        resolved_note, ref, invoice_status });
    } else if (payee) {
      // claim() redeems every open share for this payee, across split versions.
      const shares = owed.get(payee) ?? [];
      if (sum(shares) !== BigInt(row.redeemed)) throw new Error('Incomplete reserve history for claim ' + tx_hash);
      for (const share of shares) share.claim_hash = tx_hash;
      owed.delete(payee);
    } else if (version != null) {
      if (reserves.some(r => r.tx_hash !== tx_hash || r.version !== version)) {
        throw new Error('Missing distribution for reserved payout');
      }
      const paid = JSON.parse(row.legs_json).map(([payee, amount]) =>
        ({ payee, amount, kind: 'paid', claim_hash: null }));
      const received = sum(payments), reserved = sum(reserves);
      const change = version === 1 && config.transactions?.find(t => t.step === 'Rotate split' && t.ledger > ledger);
      batches.push({ number: batches.length + 1, event_id, ledger, tx_hash, version,
        payments, payouts: [...paid, ...reserves], received: String(received), paid: row.total,
        reserved: String(reserved), change_hash: change?.txHash ?? null,
        balanced: received === sum(paid) + reserved && sum(paid) === BigInt(row.total) });
      payments = [];
      reserves = [];
    } else if (row.contract === config.treasury) {
      const [name, split, recipient] = JSON.parse(row.topic_xdr).map(decode);
      if (name !== 'unclaimed') continue;
      const share = { payee: recipient, amount: String(decode(row.value_xdr)), kind: 'reserved',
        version: split, tx_hash, claim_hash: null };
      reserves.push(share);
      if (!owed.has(recipient)) owed.set(recipient, []);
      owed.get(recipient).push(share);
    }
  }
  for (const batch of batches) {
    const claimed = sum(batch.payouts.filter(p => p.claim_hash));
    batch.claimed = String(claimed);
    batch.outstanding = String(BigInt(batch.reserved) - claimed);
  }
  return batches;
}

function units(amount) {
  const digits = amount.padStart(8, '0');
  return digits.slice(0, -7) + '.' + digits.slice(-7);
}

// One row per receipt or allocated share. A later claim is evidence on the
// reserved row so it cannot be counted again as another allocation.
export function statementCsv(batch, config) {
  const header = ['distribution_event', 'split_version', 'asset', 'issuer', 'type', 'invoice',
    'invoice_status', 'assignment', 'note', 'mux_id', 'account', 'amount_units', 'event_id',
    'transaction', 'claim_transaction', 'distribution_transaction', 'balanced'];
  const rows = [
    ...batch.payments.map(p => ['receipt', p.ref, p.invoice_status, p.status, p.resolved_note,
      p.mux_id, p.from_addr, units(p.amount), p.event_id, p.tx_hash, '']),
    ...batch.payouts.map(p => [p.claim_hash ? 'claimed' : p.kind, '', '', '', '', '', p.payee,
      units(p.amount), batch.event_id, batch.tx_hash, p.claim_hash]),
  ];
  const quote = v => '"' + String(v ?? '').replace(/^(?=\s*[=+@-]|[\t\r\n])/, "'").replaceAll('"', '""') + '"';
  return [header, ...rows.map(row => [batch.event_id, batch.version, config.symbol,
    config.issuer, ...row, batch.tx_hash, batch.balanced])].map(r => r.map(quote).join(',')).join('\r\n') + '\r\n';
}
