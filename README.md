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
3. **Follow a deferred payout.** In **Distributions**, find the **Split v1** row. The seller received 416.0000003 test USDC. The original partner lacked a trustline, so the treasury reserved its 104 USDC share. The merchant replaced that partner in **Split v2**. The former partner opened a trustline and recovered the original share. Follow the transaction link in the **Claim** row to check that payment. The treasury now holds zero.

`pnpm verify` rebuilds the ledger from stored events, checks the event bytes against Stellar RPC and compares deposits with payouts and the remaining balance. The default run checks 13 events across 10 transactions. Compare the deposit ID and assigned invoice printed beside each transaction. The demo saves addresses, storage measurements and transaction links in `demo-receipts.json`. Use your run’s hashes for live verification because RPC history expires.

### Testnet example from December 17, 2026

The [treasury deployment](https://stellar.expert/explorer/testnet/tx/1cfcdacbc3cad5923345fb1af55f0f9fad2c6f2b29810be8b6d00d0486074604) created `CDVQDOID7B3KM2VY2WU26IOAA32DKID26LUBPE3CJ35KQQ2LYA26RYFF` for test USDC asset contract `CAIWO2ZIHABNXRBN7YVFM5IRDCGWQPRXIJPEIZRU7YBUENQEAZK2CI4Z`. Each run creates its own treasury.

Follow the [first invoice payment](https://stellar.expert/explorer/testnet/tx/9fa99eb44fb0434b184394e29007b918e628081085e65726fc9e6c13a9628c98), [version 1 payout](https://stellar.expert/explorer/testnet/tx/49bcbf2c7d7fc490dd545c6e77e36c8db41680c083aa4f7a50a6fd2826563d3a), [split change](https://stellar.expert/explorer/testnet/tx/984ace423fdc799fcefa469b55b55e8ca14f49dac489edced14ec5f0034c31d4), [former partner’s claim](https://stellar.expert/explorer/testnet/tx/caf9075639b75a94f4b91a9fb0e55922a7cb44ede60771f5974538177c3dcc72) and [version 2 payout](https://stellar.expert/explorer/testnet/tx/fc13d67fb2df99475015d823a52352c689fa9d4868737301b5533cdcd49f2175). The last transaction comes from the dashboard exercise below.

### Try the ledger

1. Search for `INV-0007` with **All statuses** selected. Choose **Underpay** and click **Demo pay**. The local Testnet payer sends 40 USDC. Choose **Exact** and click **Demo pay** again to settle the remaining 60 USDC.
2. Check the two addresses under **Split v2**. Choose **Distribute** and open **Distributions**. The merchant receives 20 USDC and the seller receives 80. **Reconcile** reads new RPC events, including transfers made outside the dashboard.
3. Return to **Invoices** and import this short CSV as `correction.csv`. It creates a two-stroop invoice. The earlier deposit for unknown ID `999999` remains unmatched.

   ```csv
   ref,customer,amount_due
   ADJ-0001,Harbor Tools,2
   ```

4. For this exercise, assume the customer confirmed that the two-stroop deposit belongs to `ADJ-0001`. Open **Unmatched**, enter that reference, add the note `Demo customer confirmed ADJ-0001` and click **Assign**. Switch to **Resolved** and open the reference. It should show **Paid** and the note. The assignment moves no funds.
5. Search for `ADJ-0001` in **Invoices** and choose **Export CSV**. The report contains one row for 0.0000002 USDC.

Imports accept CSV or a JSON array with `ref`, `customer` and `amount_due`. Use a unique reference and a positive integer string in stroops. One USDC is `"10000000"`. Exports show decimal asset units in `paid_units` and `amount_due_units`.

The QR code encodes a Stellar Testnet payment request for the invoice address, remaining amount and asset. External wallet payment from a scanned code has not been tested.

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

Anyone can trigger a distribution to the configured recipients. The split applies to the whole available balance, including partial, excess and unmatched deposits. Each payout rounds shares down to whole stroops and gives the last recipient the remainder. Assigning a deposit later cannot reverse a payout. Merchants and partners handle refunds separately.

If a recipient lacks a trustline or authorization, the treasury reserves that share and pays the other recipients. Each unpaid share lives in a persistent entry keyed by recipient. Only the total reserve adds a key to the shared instance. Once the recipient can receive the asset again, they can check `claimable(payee)` and authorize `claim(payee)` even after the merchant changes the split.

The local dashboard has no login. Keep it on loopback. It shows distributions and claims. The demo script calls `set_split` and `claim` with disposable signers. These operations and refunds have no dashboard controls.

See [AGENTS.md](AGENTS.md) for local tests, verification options and the reproducible build check.
