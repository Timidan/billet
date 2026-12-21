# Billet

Billet helps software publishers pay sales partners in USDC. It matches payments to invoices, sets aside money for bonuses and gives both sides a statement they can check.

**How can a 10 USDC sale release 101 USDC in commission?** A distributor earns 10% until approved sales reach 1,000 USDC before a deadline. Then the rate rises to 20% on every eligible sale, including earlier ones. The treasury sets aside just enough to honor that promise without asking the publisher to repay anything.

## How to run

Use Node.js 22.12+ or Node 24 LTS with pnpm. On Node 22.12 use pnpm 10. The preview needs no wallet, environment variables or API keys. From the repository root run

```sh
pnpm install --frozen-lockfile && pnpm preview
```

1. Open [Before final payment](http://127.0.0.1:3000/agreements?outcome=before). Of 990 test USDC, the publisher received 800, the partner received 99 and the contract held 91.
2. Choose **Target reached**. A [signed sale of 10](https://stellar.expert/explorer/testnet/tx/77200ed160044a507d536d811b81ed6f1939f8145c91a618d6d22db5399608f2) released 101 to the partner in the same transaction.
3. Choose **Direct transfer**, then **Deadline passed**. The same amount sent without approval earned no commission. The publisher received the reserve.

These are read-only replays of two Stellar Testnet agreements. Run `pnpm verify:agreements --offline` in another terminal to check the saved signatures and settlement events. The homepage calculator simulates changes. To sign a new payment, use the [wallet checkout](#pay-with-a-wallet).

## Replay the distributor agreement

On the [Billet homepage](http://127.0.0.1:3000), drag the spiral to split a 100 USDC payment. Choose **Try a sales bonus**, **Add 10 USDC sale** and **View statement** to check the bonus payout. **Copy link** saves the bonus example in a URL. **View invoices** opens the invoice replay.

In [Agreements](http://127.0.0.1:3000/agreements), inspect a settlement, export a CSV, or enter a different target and payment in the calculator. All amounts below are in test USDC.

| Outcome | Eligible sales | Publisher paid | Distributor paid | Commission reserve | Excluded |
| --- | ---: | ---: | ---: | ---: | ---: |
| Before the final payment | 990 | 800 | 99 | 91 | 0 |
| An approved 10 reaches the target | 1,000 | 800 | 200 | 0 | 0 |
| A direct 10 arrives without approval | 990 | 800 | 99 | 91 | 10 |
| A direct 10 arrives and the deadline passes | 990 | 891 | 99 | 0 | 10 |

When the target is reached, the final 10 and the 91 reserve pay the distributor the remaining 101. If the target is missed, anyone can call `settle()` at the cutoff to release the 91 to the publisher. Both recipients must authorize the return of the separate 10.

The [bundled receipts](scripts/agreement-example.json) record two Stellar Testnet deployments. Inspect the [qualifying payment](https://stellar.expert/explorer/testnet/tx/77200ed160044a507d536d811b81ed6f1939f8145c91a618d6d22db5399608f2) and [release at expiry](https://stellar.expert/explorer/testnet/tx/2fbdcc73d2f119fe47cf96bf2c114de8954acbbf9941bd02114080a6ff47b434). Run `pnpm verify:agreements` to check the receipts against [Stellar Testnet transaction history](https://developers.stellar.org/docs/data/apis/horizon/api-reference/retrieve-a-transaction). Run `pnpm verify:agreements --offline` to check the signatures, recalculate the entitlements and compare them with the recorded contract and transfer events. Run `cargo test --locked -p retro` to exercise the contract and `pnpm build:agreements` to compare the rebuilt WASM with the bundled bytes.

### How an invoice qualifies

Each [agreement](contracts/retro/src/lib.rs) has its own contract, fixed recipients, publisher verification key, asset, target and deadline. The publisher signs the network, contract address, invoice ID, payer, amount and deadline off chain. The payer authorizes `pay()` with that approval and the invoice’s `W…` address. The Stellar Asset Contract records the invoice ID in the transfer. Issuance costs no ledger writes. Each paid invoice adds one persistent key to prevent reuse. A new agreement leaves earlier invoices bound to their original terms.

Direct transfers never earn commission under this agreement. If a recipient cannot receive a payout, their share stays claimable. Publishers approve underlying sales and handle refunds separately.

### Run the agreement on Stellar Testnet

This [automated run](scripts/agreements.mjs) signs and pays invoices, then saves the results for browser replay. For a wallet payment, use the checkout below. The following commands create four disposable accounts, issue a test asset named USDC, deploy two agreements and wait for the second deadline. They need internet access. Stop the previous preview before starting another on the same port.

```sh
pnpm demo:agreements
pnpm verify:agreements data/agreement-run.json
BILLET_AGREEMENTS=data/agreement-run.json pnpm preview
```

The verifier checks the deployment addresses and WASM hashes in the original transactions. It reconstructs each contract result from the recorded events and compares it with the result stored by Stellar. This works beyond the RPC event window while Horizon retains the transactions. The runner preserves an existing receipt. For another run, pass a new filename to `pnpm demo:agreements` and use that path in the next two commands.

## Why Stellar

**Stellar carries the invoice ID with the payment.** A [W address](https://stellar.org/blog/developers/introducing-bell-protocol-30-on-stellar) combines the treasury address with an invoice ID. The Stellar Asset Contract records that ID in the transfer event, so the buyer can skip the memo. [Compare three equal Testnet deposits](http://127.0.0.1:3000/app?compare=deposits) and choose **Reveal invoice IDs**. Matching updates the books. The fixed-share treasury splits even unmatched funds.

**Soroban funds the bonus as sales arrive.** A spreadsheet can show what a partner earned. The separate bonus contract checks the publisher’s signature, holds funds and pays both parties under the agreed rule. In the [recorded Testnet settlement](http://127.0.0.1:3000/agreements?outcome=reached), the last 10 USDC sale releases 91 USDC held from earlier sales. The partner receives 101 USDC without asking the publisher to send money back.

## Review a partner payout

Open [Partner payouts](http://127.0.0.1:3000/payouts). The example partner earned 200 USDC and already received 99, leaving 101 to pay. Under **CSV format**, download the sample and replace the rows with your own monthly sales.

Use one row per unique invoice with `date,partner,invoice,amount_usdc,status`. Only `approved` sales count. Mark pending sales `pending` and full refunds `refunded` on the original sale date. Choose a partner and month, enter your rates and prior payments, then print or export that partner’s statement. Set both rates equal for a flat commission.

Change an invoice’s status to review a late refund or approve a pending sale. The CSV keeps both the original and reviewed statuses. If the rate drops, Billet recalculates earlier commissions and flags any overpayment. Check the agreement before recovering money.

The review runs in your tab. It sends no payments and saves no records. Each import replaces the review. Export your changes before leaving.

## Compare fixed-share invoices

For an 80/20 agreement with no sales target, the publisher can use one shared treasury for all invoices.

One distributor’s wallet pays three invoices for 100 test USDC each. The sender, asset, amount and treasury are identical. With one payment per invoice and no other references, six assignments fit. Each invoice’s Stellar deposit address carries its own ID.

| Payment on Stellar Testnet | Deposit ID | Invoice | Received |
| --- | ---: | --- | ---: |
| [9fa99e…628c98](https://stellar.expert/explorer/testnet/tx/9fa99eb44fb0434b184394e29007b918e628081085e65726fc9e6c13a9628c98) | 1 | INV-0001 | 100.00 |
| [b70beb…af9e2a](https://stellar.expert/explorer/testnet/tx/b70bebe433d853b3a85164782957caa275160c2431a4b0b653cb3060d1af9e2a) | 2 | INV-0002 | 100.00 |
| [6632d5…6f5caa](https://stellar.expert/explorer/testnet/tx/6632d5903fafdcc3d71cbd282ec9c91d69f864684cb150150c51a90f716f5caa) | 3 | INV-0003 | 100.00 |

Open [the invoice ledger](http://127.0.0.1:3000/app). Choose **Compare deposits**, then **Reveal invoice IDs**. Open **Latest statement** to trace all eight deposits through the first split. Select a reference to inspect the invoice or download the CSV for the whole batch.

The preview rebuilds 1,000 synthetic invoices, replays the [recorded Testnet events](scripts/testnet-example.json) in memory and checks them against the saved snapshot. Once installed, it works offline with no wallet or signing key. Explorer links need internet access.

Open [Testnet activity](http://127.0.0.1:3000/app?view=activity) to inspect the contracts and transactions on Stellar Expert. **Connect wallet** uses Varial (formerly Freighter) on Stellar Testnet to match your public address against deposits and payouts in this ledger. Matching happens in the browser. It requests no signature and sends no funds.

### Follow the first fixed-share settlement

The [December 17 Testnet deployment](https://stellar.expert/explorer/testnet/tx/1cfcdacbc3cad5923345fb1af55f0f9fad2c6f2b29810be8b6d00d0486074604) used treasury `CDVQDOID7B3KM2VY2WU26IOAA32DKID26LUBPE3CJ35KQQ2LYA26RYFF` and test asset contract `CAIWO2ZIHABNXRBN7YVFM5IRDCGWQPRXIJPEIZRU7YBUENQEAZK2CI4Z`.

| Evidence | Result in test USDC |
| --- | --- |
| [Direct transfer](https://stellar.expert/explorer/testnet/tx/966e4790eda7f46a622e3d990c930819ae705c5d6ce75c3c5b5043eece5dd2b7) and [contract payment](https://stellar.expert/explorer/testnet/tx/dd7ae80f7ea860993c99f274e60e86d5c32a8b011fc82d4052e1f58f716cc4c3) | 40 and 60 closed INV-0004. INV-0005 received 120 against 100 due. |
| [First distribution](https://stellar.expert/explorer/testnet/tx/49bcbf2c7d7fc490dd545c6e77e36c8db41680c083aa4f7a50a6fd2826563d3a) | Six matched deposits, one manual assignment and one unknown ID totaled 520.0000003. The publisher received 416.0000003 immediately. The contract reserved 104 for the distributor, who lacked a trustline. |
| [Partner replaced](https://stellar.expert/explorer/testnet/tx/984ace423fdc799fcefa469b55b55e8ca14f49dac489edced14ec5f0034c31d4) | Future payments follow split v2. The original distributor kept its claim. |
| [Original partner paid](https://stellar.expert/explorer/testnet/tx/caf9075639b75a94f4b91a9fb0e55922a7cb44ede60771f5974538177c3dcc72) | The distributor opened a trustline and claimed the 104. Outstanding reserves and the treasury balance both reached zero. |

The [statement](server/statements.mjs) groups deposits between distributions in ledger order. The CSV has one row per receipt or allocated share. Sum receipts and allocations separately. A later claim is recorded on the reserved share’s row. Invoice assignments reflect the current books. A later correction leaves the payout unchanged.

**Who should use it?** Partners who agree to split every deposit. Anyone can trigger a payout to the configured recipients, including funds from partial, excess or unassigned deposits. A dispute does not freeze the money. Partners arrange refunds separately.

## Run a fresh fixed-share Testnet demo

Stop the preview before using the same port. With dependencies installed, run

```sh
pnpm demo && pnpm verify && pnpm web
```

Open [the local dashboard](http://127.0.0.1:3000/app). The demo uses Friendbot, a disposable issuer for the test asset named USDC, a local payer and the bundled contract. It needs internet access. No real funds, API keys, wallet setup, environment variables or Rust installation are required. Run `pnpm web` alone to reopen your ledger.

The treasury retains three instance keys through invoice import and payments. A deliberate process exit before the first credits commit checks that replay credits each payment once. The default demo verifies 13 events in 10 transactions. The [verifier](scripts/verify.mjs) rebuilds the accounts from saved events, compares the event bytes with Stellar RPC and checks that all deposits equal successful payouts, claims and remaining funds. Use the hashes in your own `demo-receipts.json` while RPC history covers the run.

### Pay with a wallet

Open **Payer page** on an unpaid invoice in `pnpm web`. Select Stellar Testnet in Varial (formerly Freighter) and connect. New accounts can get free Testnet XLM from Friendbot right in checkout. For the default demo, approve the issuer’s trustline in Varial, then select **Receive** to get the missing Test USDC from the demo account (up to 100 per request). These steps leave the invoice open.

Check the invoice, issuer and maximum XLM fee, then choose **Sign and pay** and confirm in Varial. Billet links the confirmed transaction on the receipt. A different issuer’s USDC cannot cover the payment.

For an external signer, select **Use another signer**, enter the public G address and copy the unsigned XDR. Review and sign it in the wallet on Testnet. For example, Stellar CLI accepts the unsigned envelope on standard input with `stellar tx sign --network testnet --sign-with-key buyer`. Paste only the signed envelope into Billet and submit. Billet checks the transaction hash, payer signature and current invoice balance. If confirmation is pending, wait for the ledger before retrying.

For a new bonus invoice, set `BILLET_BUYER` to your wallet’s public G address in the same shell. The default demo issues test USDC. Checkout can set up the trustline and supply the 10 units needed for this invoice. Stop any server on the same port, then run

```sh
export BILLET_DB=data/wallet-trial.sqlite BILLET_FILE=data/wallet-trial.json
pnpm demo
pnpm demo:invoice
pnpm web
```

**Agreements → Open wallet invoice** opens the approved buyer’s 10-unit payment. The [invoice script](scripts/bonus-invoice.mjs) deploys a new agreement with a 24-hour deadline and pays the first 990 from the demo account. Only the approved buyer’s contract payment qualifies. The receipt shows the partner transfer from that same transaction. Use fresh database and receipt paths for each trial.

To use a funded Testnet wallet with native XLM instead, replace the demo command with `BILLET_TOKEN=CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC pnpm demo`.

A new Testnet account used the checkout API to [activate](https://stellar.expert/explorer/testnet/tx/7c75ccb0503a36a587c88028f979fceb11f0c941d39bc44dd68931c8e6a5f3ef), [approve the trustline](https://stellar.expert/explorer/testnet/tx/d224727152196ce4ae3fb8ded9e9e3cc0cb1c0a58d9b4f775b291f68812eb840), [receive 10 test USDC](https://stellar.expert/explorer/testnet/tx/cddaa97a6ff70ffd3ca362393e04508bf43376e510e12df8947b4f21636667c8) and [pay the invoice that released 101](https://stellar.expert/explorer/testnet/tx/ce254fb25e447839458bdbecb98eacea5d7543a9fbe51038e1c2d31a60256d4b). A disposable SDK signer approved the trustline and payment.

In the [Testnet USDC checkout](https://stellar.expert/explorer/testnet/tx/24f7ce860a7f4726209fbdb9007670da9312134f82b7b795862a7b2edcbe8c18), a separate Stellar CLI wallet [paid 10 and released 101 to the partner](https://stellar.expert/explorer/testnet/tx/d908594d74064e42fff4fc9c355fb1975944b0c14e3df3d7d398bbe51ca5fab0). It also [paid a 100-unit invoice](https://stellar.expert/explorer/testnet/tx/0e9a46d6d43fb5e61959efd456c1a27966681450980c62e9683512b725d6f197) that the fixed-share treasury [split 20/80](https://stellar.expert/explorer/testnet/tx/cef7bfce0803f3f78fd10b0d4c5b42aecf7cc9faf4e547e1c741ecc705319415).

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
| [Distributor agreement](contracts/retro/src/lib.rs) | Applies the retroactive commission to approved sales and protects pending payouts. The [agreement verifier](server/agreements.mjs) replays both settlement outcomes independently. |
| [Treasury](contracts/treasury/src/lib.rs) | Holds the admin, token and versioned split. Anyone can distribute. The admin can update the split after each previous share has been paid or reserved for its recipient. |
| [Receivables](server/ar.mjs) | Generates muxed addresses and derives open, partial, paid and overpaid states with exact integer arithmetic. |
| [Reconciler](server/reconcile.mjs) | Commits raw event XDR, credits, distributions and the RPC cursor together. The CLI exits with code 3 when RPC history no longer covers the starting ledger or saved cursor. |
| [Verifier](scripts/verify.mjs) | Replays the raw records and saved assignments in memory, compares transaction hashes and event bytes with RPC, and checks that deposits equal successful payouts, redeemed claims and the remaining treasury balance. |
| [Dashboard](server/index.mjs) | Serves the ledger and local QR encoder, serializes transactions and limits demo operations to ten per minute per client IP. |

## Fixed-share payouts and claims

Anyone can trigger a distribution to the configured recipients. The split applies to the whole available balance, including partial, excess and unmatched deposits. The admin can change the split for future deposits once all earlier shares have been paid or reserved. Each payout rounds shares down to whole stroops and gives the last recipient the remainder. Assigning a deposit later cannot reverse a payout. Merchants and partners handle refunds separately.

If a recipient lacks a trustline or authorization, the treasury reserves that share and pays the other recipients. Each unpaid share lives in a persistent entry keyed by recipient. Only the total reserve adds a key to the shared instance. Once the recipient can receive the asset again, they can check `claimable(payee)` and authorize `claim(payee)` even after the merchant changes the split.

The treasury takes no fee. We would offer hosted reconciliation for a flat monthly subscription. The local dashboard has no login. Keep it on loopback. It shows distributions and claims. The demo script calls `set_split` and `claim` with disposable signers. These operations and refunds have no dashboard controls.

See [AGENTS.md](AGENTS.md) for local tests, verification options and the reproducible build check.
