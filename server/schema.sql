PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = FULL;

CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY,
  ref TEXT UNIQUE NOT NULL,
  customer TEXT,
  amount_due TEXT NOT NULL,
  w_address TEXT UNIQUE NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  event_id TEXT PRIMARY KEY NOT NULL,
  tx_hash TEXT NOT NULL,
  event_index INTEGER NOT NULL,
  ledger INTEGER NOT NULL,
  contract TEXT NOT NULL,
  topic_xdr TEXT NOT NULL,
  value_xdr TEXT NOT NULL,
  UNIQUE (tx_hash, event_index)
);

CREATE TABLE IF NOT EXISTS payments (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES events(event_id),
  from_addr TEXT NOT NULL,
  amount TEXT NOT NULL,
  mux_id TEXT,
  invoice_id INTEGER REFERENCES invoices(id),
  status TEXT NOT NULL CHECK (status IN ('MATCHED','UNMATCHED','RESOLVED')),
  resolved_note TEXT,
  CHECK ((status = 'UNMATCHED') = (invoice_id IS NULL))
);
CREATE INDEX IF NOT EXISTS payments_invoice ON payments(invoice_id);

CREATE TABLE IF NOT EXISTS distributions (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES events(event_id),
  version INTEGER NOT NULL,
  total TEXT NOT NULL,
  legs_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cursor (
  k TEXT PRIMARY KEY NOT NULL,
  start_ledger INTEGER NOT NULL,
  paging_token TEXT
);

CREATE VIEW IF NOT EXISTS invoice_status AS
WITH totals AS (
  SELECT invoice_id, stroop_sum(amount) AS paid
  FROM payments WHERE status IN ('MATCHED','RESOLVED') GROUP BY invoice_id
), balances AS (
  SELECT i.*, COALESCE(t.paid, '0') AS paid
  FROM invoices i LEFT JOIN totals t ON i.id = t.invoice_id
)
SELECT *, CASE
  WHEN paid = '0' THEN 'OPEN'
  WHEN paid = amount_due THEN 'PAID'
  WHEN (length(paid), paid) < (length(amount_due), amount_due) THEN 'PARTIAL'
  ELSE 'OVERPAID'
END AS status FROM balances;

-- Keep operator decisions separate from the classifications rebuilt from XDR.
CREATE TABLE IF NOT EXISTS resolutions (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES payments(event_id),
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  note TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS demo_receipt (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  sha256 TEXT NOT NULL
);
