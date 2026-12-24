# Fixed splits

For an 80/20 agreement with no target, a seller can use one shared treasury for every invoice. This was the first version of Billet. It is a separate contract and a local ledger, linked from the footer as **Fixed splits**.

The links below open its read-only replay on the live site. `pnpm start` serves the same pages from your computer.

## Compare fixed-share invoices

One partner’s wallet pays three invoices for 100 test USDC each. The sender, asset, amount and treasury are identical. With one payment per invoice and no other references, six assignments fit. Each invoice’s Stellar deposit address carries its own ID.

| Payment on Stellar Testnet | Deposit ID | Invoice | Received |
| --- | ---: | --- | ---: |
| [9fa99e…628c98](https://stellar.expert/explorer/testnet/tx/9fa99eb44fb0434b184394e29007b918e628081085e65726fc9e6c13a9628c98) | 1 | INV-0001 | 100.00 |
| [b70beb…af9e2a](https://stellar.expert/explorer/testnet/tx/b70bebe433d853b3a85164782957caa275160c2431a4b0b653cb3060d1af9e2a) | 2 | INV-0002 | 100.00 |
| [6632d5…6f5caa](https://stellar.expert/explorer/testnet/tx/6632d5903fafdcc3d71cbd282ec9c91d69f864684cb150150c51a90f716f5caa) | 3 | INV-0003 | 100.00 |

Open [the invoice ledger](https://billet-app.vercel.app/splits.html). Choose **Compare deposits**, then **Reveal invoice IDs**. Open **Latest statement** to trace all eight deposits through the first split. Select a reference to inspect the invoice or download the CSV for the whole batch.

The preview rebuilds 1,000 synthetic invoices, replays the [recorded Testnet events](../scripts/testnet-example.json) in memory and checks them against the saved snapshot. Once installed, it works offline with no wallet or signing key. Explorer links need internet access.

Open [Testnet activity](https://billet-app.vercel.app/splits.html?view=activity) to inspect the contracts and transactions on Stellar Expert. **Connect wallet** uses Varial (formerly Freighter) on Stellar Testnet to match your public address against deposits and payouts in this ledger. Matching happens in the browser. It requests no signature and sends no funds.

### Follow the first fixed-share settlement

The [December 17 Testnet deployment](https://stellar.expert/explorer/testnet/tx/1cfcdacbc3cad5923345fb1af55f0f9fad2c6f2b29810be8b6d00d0486074604) used treasury `CDVQDOID7B3KM2VY2WU26IOAA32DKID26LUBPE3CJ35KQQ2LYA26RYFF` and test asset contract `CAIWO2ZIHABNXRBN7YVFM5IRDCGWQPRXIJPEIZRU7YBUENQEAZK2CI4Z`.

| Evidence | Result in test USDC |
| --- | --- |
| [Direct transfer](https://stellar.expert/explorer/testnet/tx/966e4790eda7f46a622e3d990c930819ae705c5d6ce75c3c5b5043eece5dd2b7) and [contract payment](https://stellar.expert/explorer/testnet/tx/dd7ae80f7ea860993c99f274e60e86d5c32a8b011fc82d4052e1f58f716cc4c3) | 40 and 60 closed INV-0004. INV-0005 received 120 against 100 due. |
| [First distribution](https://stellar.expert/explorer/testnet/tx/49bcbf2c7d7fc490dd545c6e77e36c8db41680c083aa4f7a50a6fd2826563d3a) | Six matched deposits, one manual assignment and one unknown ID totaled 520.0000003. The seller received 416.0000003 immediately. The contract reserved 104 for the partner, who lacked a trustline. |
| [Partner replaced](https://stellar.expert/explorer/testnet/tx/984ace423fdc799fcefa469b55b55e8ca14f49dac489edced14ec5f0034c31d4) | Future payments follow split v2. The original partner kept its claim. |
| [Original partner paid](https://stellar.expert/explorer/testnet/tx/caf9075639b75a94f4b91a9fb0e55922a7cb44ede60771f5974538177c3dcc72) | The partner opened a trustline and claimed the 104. Outstanding reserves and the treasury balance both reached zero. |

The [statement](../server/statements.mjs) groups deposits between distributions in ledger order. The CSV has one row per receipt or allocated share. Sum receipts and allocations separately. A later claim is recorded on the reserved share’s row. Invoice assignments reflect the current books. A later correction leaves the payout unchanged.

**Who should use it?** Partners who agree to split every deposit. Anyone can trigger a payout to the configured recipients, including funds from partial, excess or unassigned deposits. A dispute does not freeze the money. Partners arrange refunds separately.

## Run a fresh fixed-share Testnet demo

Stop the preview before using the same port. With dependencies installed, run

```sh
pnpm demo && pnpm verify && pnpm web
```

Open [the local dashboard](http://127.0.0.1:3000/splits.html). The demo uses Friendbot, a disposable issuer for the test asset named USDC, a local payer and the bundled contract. It needs internet access. No real funds, API keys, wallet setup, environment variables or Rust installation are required. Run `pnpm web` alone to reopen your ledger.

The treasury retains three instance keys through invoice import and payments. A deliberate process exit before the first credits commit checks that replay credits each payment once. The default demo verifies 13 events in 10 transactions. The [verifier](../scripts/verify.mjs) rebuilds the accounts from saved events, compares the event bytes with Stellar RPC and checks that all deposits equal successful payouts, claims and remaining funds. Use the hashes in your own `demo-receipts.json` while RPC history covers the run.

### Pay with a wallet

Open **Payer page** on an unpaid invoice in `pnpm web`. Select Stellar Testnet in Varial (formerly Freighter) and connect. New accounts can get free Testnet XLM from Friendbot right in checkout. For the default demo, approve the issuer’s trustline in Varial, then select **Receive** to get the missing Test USDC from the demo account (up to 100 per request). These steps leave the invoice open.

Check the invoice, issuer and maximum XLM fee, then choose **Sign and pay** and confirm in Varial. Billet links the confirmed transaction on the receipt. A different issuer’s USDC cannot cover the payment.

For an external signer, select **Use another signer**, enter the public G address and copy the unsigned XDR. Review and sign it in the wallet on Testnet. For example, Stellar CLI accepts the unsigned envelope on standard input with `stellar tx sign --network testnet --sign-with-key buyer`. Paste only the signed envelope into Billet and submit. Billet checks the transaction hash, payer signature and current invoice balance. If confirmation is pending, wait for the ledger before retrying.

To use a funded Testnet wallet with native XLM instead, replace the demo command with `BILLET_TOKEN=CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC pnpm demo`.

### Check the payer experience

Open **Payer page** for `INV-0007`. Keep it open while you choose **Underpay** and **Demo pay** in the dashboard. After the 40 payment confirms, the page refreshes the balance and QR to request 60. Select **Exact** and **Demo pay** to settle it. The payer page removes the payment request and offers a receipt with both transaction links. The invoice detail also has **Copy link**. These are local links. Keep this single-operator server on loopback.

In a separate Testnet run we [sent 40](https://stellar.expert/explorer/testnet/tx/09ecdae4f064c8eb0e560f9a9108cfee4204b371affeb99426d70e8084fe1e88), decoded the refreshed QR, checked the issuer, network and W address, then [sent the remaining 60](https://stellar.expert/explorer/testnet/tx/8abc02954ca754874f8aae3351abae18ee00ecc8c663563afa8c847bfbc3eb03) using a separate Stellar CLI wallet. The browser confirmed both transfers automatically. The [second distribution](https://stellar.expert/explorer/testnet/tx/57de8455e3c1cff3555ef83275236674302405872c9194e0b845d53e312f06d9) paid 20 and 80 to the new pair. The verifier checked 18 events in 13 transactions across both batches.

External wallets need Testnet support, this run’s test asset and a Stellar Asset Contract transfer to a muxed contract address. The CLI exercise used decoded fields. Direct handling of the wallet link and camera scanning depend on the wallet.

### Reconcile a late assignment

1. After settling `INV-0007`, choose **Distribute**. Open **Distributions** and check the second statement. Each run creates a different treasury and disposable accounts.
2. Return to **Invoices** and import this short CSV as `correction.csv`. It creates a two-stroop invoice. The earlier deposit for unknown ID `999999` remains unmatched.

   ```csv
   ref,customer,amount_due
   ADJ-0001,Harbor Tools,2
   ```

3. For this exercise, assume the customer confirmed that the two-stroop deposit belongs to `ADJ-0001`. Open **Unmatched**, enter that reference, add the note `Demo customer confirmed ADJ-0001` and click **Assign**. Switch to **Resolved** and open the reference. It should show **Paid** and the note. The assignment moves no funds.
4. Search for `ADJ-0001` in **Invoices** and choose **Export CSV**. The report contains one row for 0.0000002 USDC.

Imports accept CSV or a JSON array with `ref`, `customer` and `amount_due`. Use a unique reference and a positive integer string in stroops. One USDC is `"10000000"`. Exports show decimal asset units in `paid_units` and `amount_due_units`.

Open the first statement again. The deposit now points to `ADJ-0001` and the partner amounts are unchanged.

## Why a W address?

A memo can identify an invoice, but it travels separately from the destination. [Stellar documents the missing memo problem](https://stellar.org/blog/developers/muxed-accounts-faq) and how a muxed `M…` address carries an identifier for a classic account. [Protocol 30’s muxed contract addresses](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md) (`W…`) carry the invoice ID and the treasury destination together. The address identifies the invoice. Anyone with the address can pay it.

The Stellar Asset Contract (SAC) records the base `C…` destination and the invoice ID in the transfer event. In the fixed-share treasury, a direct transfer and a call to `pay()` produce the same accounting record. The invoice lives in SQLite, so issuing another address requires no contract storage write.

| Component | Responsibility |
| --- | --- |
| [Treasury](../contracts/treasury/src/lib.rs) | Holds the admin, token and versioned split. Anyone can distribute. The admin can update the split after each previous share has been paid or reserved for its recipient. |
| [Receivables](../server/ar.mjs) | Generates muxed addresses and derives open, partial, paid and overpaid states with exact integer arithmetic. |
| [Reconciler](../server/reconcile.mjs) | Commits raw event XDR, credits, distributions and the RPC cursor together. The CLI exits with code 3 when RPC history no longer covers the starting ledger or saved cursor. |
| [Verifier](../scripts/verify.mjs) | Replays the raw records and saved assignments in memory, compares transaction hashes and event bytes with RPC, and checks that deposits equal successful payouts, redeemed claims and the remaining treasury balance. |
| [Dashboard](../server/index.mjs) | Serves the ledger and local QR encoder, serializes transactions and limits demo operations to ten per minute per client IP. |

## Fixed-share payouts and claims

Anyone can trigger a distribution to the configured recipients. The split applies to the whole available balance, including partial, excess and unmatched deposits. The admin can change the split for future deposits once all earlier shares have been paid or reserved. Each payout rounds shares down to whole stroops and gives the last recipient the remainder. Assigning a deposit later cannot reverse a payout. Merchants and partners handle refunds separately.

If a recipient lacks a trustline or authorization, the treasury reserves that share and pays the other recipients. Each unpaid share lives in a persistent entry keyed by recipient. Only the total reserve adds a key to the shared instance. Once the recipient can receive the asset again, they can check `claimable(payee)` and authorize `claim(payee)` even after the merchant changes the split.

The local dashboard has no login. Keep it on loopback. It shows distributions and claims. The demo script calls `set_split` and `claim` with disposable signers. These operations and refunds have no dashboard controls.
