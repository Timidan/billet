# Billet

Billet reconciles Stellar USDC payments against invoices and splits the proceeds between recipients. A business, anchor or payment processor can collect hundreds of identical payments into one Soroban treasury and still tell which customer paid which invoice.

The merchant pays a flat monthly subscription for invoice management, exception handling and reconciliation. The treasury takes no percentage of deposits.

## How to run

Use Node.js 22.12+ or Node 24 LTS with pnpm. For Node 22.12, use pnpm 10. Run these commands from the repository root.

```sh
pnpm install && pnpm demo && pnpm verify
pnpm web
```

Open [Billet on localhost](http://127.0.0.1:3000). No wallet, API key or Rust installation is required. The demo uses Stellar Testnet, Friendbot and a fresh test asset named USDC issued by a disposable account. Allow several ledger closes for funding, deployment and payments.

The demo imports 1,000 invoices, compares the treasury's instance keys before and after, and forces the reconciler to exit before its first commit. After restart, three 100 USDC deposits from the same payer must settle three different invoices. A 40 USDC deposit and a 60 USDC contract payment complete invoice four. Invoice five receives 120 USDC. Two deposits arrive without a known invoice and the demo assigns one.

The treasury sends 20% to payee B and the remaining 80% plus any rounding remainder to payee A. The demo checks both balance changes and a zero closing balance. It prints transaction links and writes the public addresses, storage measurements, hashes and replay checksums to `demo-receipts.json`.

### Try the ledger

1. Filter by **Open**. Copy a deposit address or scan its QR code. Select **Underpay**, click **Pay**, then choose **Exact** on the same invoice to settle its remaining balance.
2. Open **Unmatched**, select the invoice reference for a deposit and click **Assign**.
3. Choose **Distribute** and open **Distributions** for the recipient amounts and transaction link. **Reconcile** reads new RPC events, including transfers made outside the dashboard.

Import a JSON array or a CSV file with columns `ref,customer,amount_due`. Use a unique reference and a positive decimal string in stroops. One USDC is `"10000000"`.

## Why a W address?

A memo travels separately from the destination. Losing it can leave the merchant with an unidentified deposit. A Stellar `M…` address carries an identifier for a classic account. CAP-84's `W…` address carries the identifier for a **contract**. Each invoice gets its own address while the same treasury holds the funds and enforces the payout split.

The Stellar Asset Contract (SAC) records the base `C…` destination and the invoice ID in the transfer event. A direct transfer and a call to `pay()` produce the same accounting record. The invoice lives in SQLite, so issuing another address requires no contract storage write.

| Component | Responsibility |
| --- | --- |
| [Treasury](contracts/treasury/src/lib.rs) | Holds the admin, token and versioned split. Anyone can distribute. The admin can update the split after each previous share has been paid or reserved for its recipient. |
| [Receivables](server/ar.mjs) | Generates muxed addresses and derives open, partial, paid and overpaid states with exact integer arithmetic. |
| [Reconciler](server/reconcile.mjs) | Commits raw event XDR, credits, distributions and the RPC cursor together. The CLI exits with code 3 when RPC history no longer covers the starting ledger or saved cursor. |
| [Verifier](scripts/verify.mjs) | Replays the raw records and saved assignments in memory, compares transaction hashes and event bytes with RPC, and checks that deposits equal successful payouts, redeemed claims and the remaining treasury balance. |
| [Dashboard](server/index.mjs) | Serves the ledger and local QR encoder, serializes transactions and limits demo operations to ten per minute per client IP. |

## Payouts and claims

If a recipient loses their trustline or authorization, the treasury reserves that share and pays the other recipients. The reserved amount stays in the treasury across split changes. The recipient can check `claimable(payee)` and authorize `claim(payee)` once they can receive the asset again.

See [AGENTS.md](AGENTS.md) for local tests, verification options and the reproducible build check.
