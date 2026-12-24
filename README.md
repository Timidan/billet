# Billet

Partner bonuses that fund themselves.

Billet is for software sellers who pay sales partners. The partner earns a commission on every sale. When sales reach a target, a higher rate covers the earlier sales too. Billet sets that bonus aside as you sell, so it's there when they earn it. Payments are in USDC on Stellar.

## How to run

You need Node.js 22.13 or newer and pnpm. There are no environment variables to set, and no wallet or keys to bring.

```sh
pnpm install && pnpm start
```

Open http://127.0.0.1:3000.

## See it work in a minute

1. Choose **Create an agreement**, then **Create a test agreement**. Your browser makes temporary wallets and puts a contract on Stellar Testnet.
2. Choose **Pay as the test customer** to sell 990 USDC. 91 is set aside.
3. Choose it again to sell the last 10. The partner gets 101 in that transaction.

**Partner's view**, **Send a payment link** and **Refund** are on the same page. The local server only serves the pages. Your browser talks to Stellar itself.

## The money rule

- The partner's total is the current rate on all sales so far, and never goes down.
- The seller gets what they could keep if the next sale landed exactly on a target.
- The rest is set aside. It pays the bonus, or goes back to the seller once it isn't needed, such as after the deadline.

[More on sales, refunds and deadlines](docs/agreements.md).

## Proof on Testnet

| Agreement | What happened |
| --- | --- |
| [CBXFZS…BIK5KU](https://stellar.expert/explorer/testnet/contract/CBXFZSA6UGOAZ3ICTYMOACRG25RTS3T7MLZHWOJCRFQQM5PTIABIK5KU) | [A sale of 10 paid the partner 101](https://stellar.expert/explorer/testnet/tx/9938bbace04d012ed85ebd7c0ffd8be9a882e81f51afd99091af30cf62d1ca2e) |
| [CCEEO6…6MHJ2V](https://stellar.expert/explorer/testnet/contract/CCEEO6QH7WICZ7URGQHY6M6WIX3EDI42N74DMVTQB5655H6OSN6MHJ2V) | [A missed deadline returned 91](https://stellar.expert/explorer/testnet/tx/3353f38975a3a82c267b1c3afca0c430829cf6260c2bb90f700f5eb462e21677) |
| [CA6JYR…JVAN4O](https://stellar.expert/explorer/testnet/contract/CA6JYREQDTCF4EGLMPV7AVCXF35ZAZTKDZUSJBD7LIR67VHDYWJVAN4O) | [A 990 sale was refunded](https://stellar.expert/explorer/testnet/tx/2442d80babdd9bf00f4e209f758810f3910fb2307ba7196072c0634fa0f0e116) |
| [CB73RO…KBRM63](https://stellar.expert/explorer/testnet/contract/CB73RO57FTG5KN5HXHV2CQZ4DNXSDFZVE22Z4KWX43JGWS5WRUKBRM63) | [A card sale was paid in by the seller](https://stellar.expert/explorer/testnet/tx/024bb15cb19ea5c1d556f49d57a240e0888dfb520eca7ffcd84de450e66a94ea) |
| [CBRJH4…J3T6AH](https://stellar.expert/explorer/testnet/contract/CBRJH42VFDGDT6SCNXB44RKQUVEC2SDWLU3MKQYKVCMKZLHDF2J3T6AH) | [The last of four rates was reached](https://stellar.expert/explorer/testnet/tx/6771720b8241a29e5e59f221a7900cc8b602373aab98747c78eb2be0ee8db9db) |
| [CDVM7M…O3F27X](https://stellar.expert/explorer/testnet/contract/CDVM7M3DWQM6ZCL55WYNFQPYYFSC57EOYRSNSY5WTTCKXPDSH6O3F27X) | [A waiting payout was claimed](https://stellar.expert/explorer/testnet/tx/6b64469d5b87a6d08dd1e84dfee3bf360202a3fd0f690400ffcee91e838e515c) |

[One small contract](https://stellar.expert/explorer/testnet/contract/CBEIQWM7FCQQTEIX7P6TO4PT75REQ46NRECM4HL4OUDQ4O5IABRKAVI4) created all six. It has no owner, and the address of each agreement shows that Billet's code has run there from the start. `pnpm verify:agreements` checks this and every recorded transaction against Stellar's history.

## Limits

- Testnet only, with test money. The contracts have not been audited.
- A commission already paid is not clawed back after a refund. Later sales make it up.
- There is no waiting period for refunds before a commission is paid.
- Approval keys live in the seller's browser.
- Paying with the real Varial extension and with Circle's test USDC hasn't been tried yet. The runs above use test USDC that Billet issues.

## Test

```sh
pnpm test
cargo test --locked --workspace
pnpm build
```

`pnpm build` writes a static site to `dist/`. [AGENTS.md](AGENTS.md) covers contract builds. [Fixed splits](docs/fixed-splits.md) covers the earlier 80/20 treasury and invoice ledger.
