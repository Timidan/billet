# Billet

Partner bonuses that fund themselves.

**Try it: [billet-app.vercel.app](https://billet-app.vercel.app)**

**Watch it: [51-second film](https://youtu.be/uqEvIjmpaWU)**

Billet is for software sellers who pay sales partners. The partner earns a commission on every sale. When sales reach a target, a higher rate covers the earlier sales too. Billet sets that bonus aside as you sell, so it's there when they earn it. Payments are in USDC on Stellar.

Companies already pay partners this way. [Pixomi AI](https://pixomi.ai/affiliate-program/), [HostArmada](https://hostarmada.com/terms-of-service/affiliate-program/) and [GreenGeeks](https://www.greengeeks.com/legal/atoc) raise the pay on the month's earlier sales when a partner reaches a target. None of those pages says how the extra money is kept ready. None of the three uses Billet.

![A recorded agreement in Billet. A 10 USDC sale paid the partner 101. In total the seller has 800, 0 is set aside and the partner has 200.](docs/agreement.png)

## How to run

You need Node.js 22.13 or newer and pnpm. There are no environment variables to set, and no wallet or keys to bring.

```sh
pnpm install && pnpm start
```

Open http://127.0.0.1:3000. If that port is taken, run `PORT=3001 pnpm start`.

## See it work in a minute

1. Choose **Create an agreement**, then **Create a test agreement**. Your browser makes temporary wallets and puts a contract on Stellar Testnet.
2. Choose **Pay as the test customer** to sell 990 USDC. 91 is set aside.
3. Choose it again to sell the last 10. The partner gets 101 in that transaction: the 91 set aside, plus this 10.

**Partner's view**, **Send a payment link** and **Refund** are on the same page. For agreements, the server only serves files. Your browser talks to Stellar itself.

## The money rule

There is no bonus budget to deposit. On each sale the contract pays the partner what is due and the seller the most they can take, and holds the rest.

- The partner's total is the current rate on all sales so far. A refund never lowers what they already got.
- The seller gets the rest, up to the most they could keep if the next sale landed exactly on any target still ahead.
- Anything above that is set aside. It pays the bonus, or goes back to the seller once it isn't needed, such as when the agreement is closed after the deadline.

So whatever size the next sale is, that sale and the money set aside cover the partner in full. [One test](contracts/retro/src/test.rs) checks this against the test token's balances after every sale and refund in 150 random agreements.

[More on sales, refunds and deadlines](docs/agreements.md).

## What Stellar does here

- **One transaction settles the whole sale.** The customer's payment, the seller's share, the partner's commission and the money set aside all go through together, or none of them do. If a wallet can't receive its share, the contract keeps it for them. [Ten sales on Testnet](https://stellar.expert/explorer/testnet/contract/CAZ2VM3TFWRANVMSHIFRA5KU5LGTN5YFG7TX4I2M3ZXY2TPHI2KO3VLC) settled one after another, five seconds apart.
- **The address proves the code.** [One small contract](contracts/factory/src/lib.rs) with no owner creates each agreement, at an address worked out from Billet's code and the agreement's terms. A matching address means no other code has ever run there, so every sale it shows was really paid in.
- **Every invoice has its own address.** Each sale is paid to a `W…` address, which is the agreement's own address with the invoice number inside it. So the token's own record of the payment carries that number: open the operation details of [this sale](https://stellar.expert/explorer/testnet/tx/9938bbace04d012ed85ebd7c0ffd8be9a882e81f51afd99091af30cf62d1ca2e) and look for `to_muxed_id`. Stellar added these [muxed contract addresses](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md) in Protocol 30, in November 2026.

## Proof on Testnet

On a transaction's page, open the arrow at the end of the call to see the amounts.

| Agreement | What happened |
| --- | --- |
| [CBXFZS…BIK5KU](https://stellar.expert/explorer/testnet/contract/CBXFZSA6UGOAZ3ICTYMOACRG25RTS3T7MLZHWOJCRFQQM5PTIABIK5KU) | [A sale of 10 paid the partner 101](https://stellar.expert/explorer/testnet/tx/9938bbace04d012ed85ebd7c0ffd8be9a882e81f51afd99091af30cf62d1ca2e) |
| [CCEEO6…6MHJ2V](https://stellar.expert/explorer/testnet/contract/CCEEO6QH7WICZ7URGQHY6M6WIX3EDI42N74DMVTQB5655H6OSN6MHJ2V) | [A missed deadline returned 91](https://stellar.expert/explorer/testnet/tx/3353f38975a3a82c267b1c3afca0c430829cf6260c2bb90f700f5eb462e21677). [10 sent without an approval](https://stellar.expert/explorer/testnet/tx/a22fdc935c5e7e011f9bd6ee23124e9dbe7d7ec6329fe6dc246ed214664bb0ae) didn't count as a sale and is still there |
| [CA6JYR…JVAN4O](https://stellar.expert/explorer/testnet/contract/CA6JYREQDTCF4EGLMPV7AVCXF35ZAZTKDZUSJBD7LIR67VHDYWJVAN4O) | [A 990 sale was refunded](https://stellar.expert/explorer/testnet/tx/2442d80babdd9bf00f4e209f758810f3910fb2307ba7196072c0634fa0f0e116) |
| [CB73RO…KBRM63](https://stellar.expert/explorer/testnet/contract/CB73RO57FTG5KN5HXHV2CQZ4DNXSDFZVE22Z4KWX43JGWS5WRUKBRM63) | [A card sale was paid in by the seller](https://stellar.expert/explorer/testnet/tx/024bb15cb19ea5c1d556f49d57a240e0888dfb520eca7ffcd84de450e66a94ea) |
| [CBRJH4…J3T6AH](https://stellar.expert/explorer/testnet/contract/CBRJH42VFDGDT6SCNXB44RKQUVEC2SDWLU3MKQYKVCMKZLHDF2J3T6AH) | [The last of four rates was reached](https://stellar.expert/explorer/testnet/tx/6771720b8241a29e5e59f221a7900cc8b602373aab98747c78eb2be0ee8db9db) |
| [CDVM7M…O3F27X](https://stellar.expert/explorer/testnet/contract/CDVM7M3DWQM6ZCL55WYNFQPYYFSC57EOYRSNSY5WTTCKXPDSH6O3F27X) | [A waiting payout was claimed](https://stellar.expert/explorer/testnet/tx/6b64469d5b87a6d08dd1e84dfee3bf360202a3fd0f690400ffcee91e838e515c) |

[One small contract](https://stellar.expert/explorer/testnet/contract/CBEIQWM7FCQQTEIX7P6TO4PT75REQ46NRECM4HL4OUDQ4O5IABRKAVI4) created all six. `pnpm verify:agreements` checks their addresses and every recorded transaction against Stellar's history.

Those six use test USDC that Billet makes. In [an agreement in Circle's own test USDC](https://stellar.expert/explorer/testnet/contract/CDMHWCRWHW5M5RWCEZ64X7ZXG66INT7O7T4QYAADMNSV562IVVU3POS6), [the same sale of 10](https://stellar.expert/explorer/testnet/tx/72684dd9b8b18b24332642f6ba6f4ecc279612a88bbe4795c3de163a504e4ee1) paid the partner 101 too.

## Limits

- Testnet only, with test money. The contracts have not been audited.
- The contract takes no fee yet. On Mainnet, the seller would pay 2% of each commission, taken by the contract when it pays the partner.
- A commission already paid is not clawed back after a refund. Later sales make it up.
- A commission is paid with the sale. Pixomi AI, HostArmada and GreenGeeks wait at least 15 days, so refunds can be taken off first. If you offer refunds, take the payment your usual way and [record the sale](docs/agreements.md#refunds) once your refund window closes.
- Rates are percentages of the sales total. [HostArmada](https://www.hostarmada.com/blog/hostarmada-affiliate-program-earn-up-to-250-per-sale/) and GreenGeeks pay a fixed amount for each sale, which Billet doesn't do yet.
- The seller chooses which sales to record, and can take a card sale off the total again until the deadline. The partner sees every change.
- Approval keys live in the seller's browser.
- No agreement has been paid with the real Varial (formerly Freighter) wallet extension yet.

## Where things are

| Path | What it does |
| --- | --- |
| [contracts/retro](contracts/retro/src/lib.rs) | The agreement: the money rule, sales, refunds, claims and the deadline |
| [contracts/factory](contracts/factory/src/lib.rs) | Creates each agreement at an address worked out from its code and terms |
| [web/chain.js](web/chain.js) | Everything the agreement pages ask of Stellar |
| [web/commission.js](web/commission.js) | The money rule again, in JavaScript |
| [scripts/agreements.mjs](scripts/agreements.mjs) | Records the Testnet runs above. [server/agreements.mjs](server/agreements.mjs) checks them |
| contracts/treasury, `web/splits.*`, `web/invoice.*` and the rest of server | [Fixed splits](docs/fixed-splits.md), the first version of Billet, from 17 December: one contract with a deposit address for each of 1,000 sample invoices, and real Testnet payments |

## Test

```sh
pnpm test
cargo test --locked --workspace
pnpm build
```

The contract tests need Rust 1.91 or newer, and were run on 1.97.1. `pnpm build` writes a static site to `dist/`. [AGENTS.md](AGENTS.md) covers contract builds.
