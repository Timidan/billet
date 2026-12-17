# Billet

Billet helps a merchant’s finance team reconcile Stellar payments when every receipt follows the same revenue split. A distributor can pay three 100 USDC invoices from one wallet. The sender, asset, amount and receiving treasury look identical on all three transfers. Billet gives each invoice a different deposit address on one Soroban treasury. The team can see which invoices are settled, investigate unmatched deposits and export the ledger.

The treasury takes no fee. The proposed business model is a flat monthly subscription for merchants who want hosted reconciliation. The demo runs locally and does not bill anyone.

## How to run

Use Node.js 22.12+ or Node 24 LTS with pnpm. For Node 22.12, use pnpm 10. The default demo needs internet access and no environment variables. Run this command from the repository root.

```sh
pnpm install --frozen-lockfile && pnpm demo && pnpm verify && pnpm web
```

Open [Billet on localhost](http://127.0.0.1:3000) once the server starts. The demo uses the bundled contract, Friendbot and a disposable Stellar Testnet issuer for the test asset named USDC. It creates its own payer and submits real Testnet transactions. No wallet, API key, Rust installation or real funds are required. Run `pnpm web` alone to reopen the same ledger.

### What to check

1. **Match identical payments.** The demo imports 1,000 invoices. The treasury has three instance keys before and after import. The reconciler stops deliberately before committing the first credits. After restart, `INV-0001` through `INV-0003` each show one 100 USDC payment from the same payer. Open each reference to compare senders and transactions. With just those three invoices and no references, six assignments fit the same payer and amount. The three deposit IDs identify one assignment.
2. **Review exceptions.** Open `INV-0004` and compare its transaction links with the demo output for a direct 40 USDC transfer and a 60 USDC call to `pay()`. `INV-0005` has a 20 USDC excess. The **Unmatched** view separates one unknown invoice ID from a plain deposit assigned to `INV-0006` using a simulated payer confirmation under **Resolved**.
3. **Check the payout.** In **Distributions**, compare the two recipients with the transaction. The first gets 20% rounded down to whole stroops. The second gets the rest. The initial run receives and distributes 5,200,000,003 stroops, leaving zero.

`pnpm verify` rebuilds the ledger from stored events, checks the event bytes against Stellar RPC and compares deposits with payouts and the remaining balance. The initial run checks 11 events across 9 transactions. Compare the deposit ID and assigned invoice printed beside each transaction. The demo saves addresses, storage measurements and transaction links in `demo-receipts.json`.

### Testnet example from December 17, 2026

The [treasury deployment](https://stellar.expert/explorer/testnet/tx/8f62e74e769f32e21f2062847c96bd9ee97a315003281d3bc3622265da9ff479) created `CBC2WBLC2NFIAP2TU7LLJEPAGKOODNGVQTHZO4XPQTHFJQ7KSYDWUAXZ` with test USDC asset contract `CAYCN2IGRXPTCGRPDY5KJHKFVFMJVIV5NMWZQXRBWUCRHHNPE45YLBQN`. Follow the [first invoice payment](https://stellar.expert/explorer/testnet/tx/d8b67907a39b41ba46cf48c3afbd7848c87acdac5b1df30f41f4f34447b6d433) and the [split payout](https://stellar.expert/explorer/testnet/tx/6bd880705af4add442bb9bf922b2bbafdeae40d1e509914b8490b0faf5911bcb). Each demo run creates a fresh treasury.

### Try the ledger

1. Search for `INV-0007` with **All statuses** selected. Choose **Underpay** and click **Demo pay**. The local Testnet payer sends 40 USDC. Choose **Exact** and click **Demo pay** again to settle the remaining 60 USDC.
2. Choose **Distribute** and open **Distributions**. The new payout divides 100 USDC into 20 and 80. **Reconcile** reads new RPC events, including transfers made outside the dashboard.
3. Return to **Invoices** and import this short CSV as `correction.csv`. It creates a two-stroop invoice. The earlier deposit for unknown ID `999999` remains unmatched.

   ```csv
   ref,customer,amount_due
   ADJ-0001,Harbor Tools,2
   ```

4. For this exercise, assume the customer confirmed that the two-stroop deposit belongs to `ADJ-0001`. Open **Unmatched**, enter that reference, add the note `Demo customer confirmed ADJ-0001` and click **Assign**. Switch to **Resolved** and open the reference. It should show **Paid** and the note. The assignment moves no funds.
5. Search for `ADJ-0001` in **Invoices** and choose **Export CSV**. The report contains one row for 0.0000002 USDC.

Imports accept CSV or a JSON array with `ref`, `customer` and `amount_due`. Use a unique reference and a positive integer string in stroops. One USDC is `"10000000"`. Exports show decimal asset units in `paid_units` and `amount_due_units`.

The QR code encodes a Stellar payment request for the invoice address. External wallet payment from a scanned code has not been tested.

## Why a W address?

A memo can identify an invoice, but it travels separately from the destination. [Stellar documents the missing memo problem](https://stellar.org/blog/developers/muxed-accounts-faq) and how a muxed `M…` address carries an identifier for a classic account. [Protocol 30’s muxed contract addresses](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md) (`W…`) carry the invoice ID and the treasury destination together. The address identifies the invoice. Anyone with the address can pay it.

The Stellar Asset Contract (SAC) records the base `C…` destination and the invoice ID in the transfer event. A direct transfer and a call to `pay()` produce the same accounting record. The invoice lives in SQLite, so issuing another address requires no contract storage write.

| Component | Responsibility |
| --- | --- |
| [Treasury](contracts/treasury/src/lib.rs) | Holds the admin, token and versioned split. Anyone can distribute. The admin can update the split after each previous share has been paid or reserved for its recipient. |
| [Receivables](server/ar.mjs) | Generates muxed addresses and derives open, partial, paid and overpaid states with exact integer arithmetic. |
| [Reconciler](server/reconcile.mjs) | Commits raw event XDR, credits, distributions and the RPC cursor together. The CLI exits with code 3 when RPC history no longer covers the starting ledger or saved cursor. |
| [Verifier](scripts/verify.mjs) | Replays the raw records and saved assignments in memory, compares transaction hashes and event bytes with RPC, and checks that deposits equal successful payouts, redeemed claims and the remaining treasury balance. |
| [Dashboard](server/index.mjs) | Serves the ledger and local QR encoder, serializes transactions and limits demo operations to ten per minute per client IP. |

## Payouts and claims

The split applies to the whole available treasury balance, including partial, excess and unmatched deposits. Assigning a deposit changes the invoice ledger only. Anyone can trigger a distribution to the configured recipients.

If a recipient loses their trustline or authorization, the treasury reserves that share and pays the other recipients. The reserved amount stays in the treasury across split changes. The recipient can check `claimable(payee)` and authorize `claim(payee)` once they can receive the asset again.

See [AGENTS.md](AGENTS.md) for local tests, verification options and the reproducible build check.
