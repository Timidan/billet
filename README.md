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
- The rest is set aside. It pays the bonus, or returns to the seller after the deadline.

[More on sales, refunds and deadlines](docs/agreements.md).

## Proof on Testnet

| Agreement | What happened |
| --- | --- |
| [CC7NGW…2I7BY](https://stellar.expert/explorer/testnet/contract/CC7NGWAUF5PAXZIBY3YXCPVVG7YYENDUQUAD7ACVMLNKZTCD5WU2I7BY) | [A sale of 10 paid the partner 101](https://stellar.expert/explorer/testnet/tx/89aca17baa4bf71493841278a8598dc83553c5d57db47c6b4bc35666196c42b6) |
| [CALLCQ…BQIWW](https://stellar.expert/explorer/testnet/contract/CALLCQO4N3SDRPTZ3Y4LTRBMTIAUCAGOB6RLGI3YIG6ODU4EJMSBQIWW) | [A missed deadline returned 91](https://stellar.expert/explorer/testnet/tx/d78257f44bb4f04f284d4b5b8b26eb0a4e0f0d7846235fe8010323fb0ae49493) |
| [CD2LQ6…M2LWAZ](https://stellar.expert/explorer/testnet/contract/CD2LQ6D7J7LEHFUALGZUVVQD3L3MSDAX6ZLTTY4QO36UFBR67PM2LWAZ) | [A 990 sale was refunded](https://stellar.expert/explorer/testnet/tx/211c8f2de2733f31bdca6bc9f44ef46a65001f4b79fdd1a800992cd2fe2b656b) |
| [CD646V…EOBIO](https://stellar.expert/explorer/testnet/contract/CD646VR3L72PFMYASVNLDF57HHGXYPXRV22OABAGAZSTIKT4YT3EOBIO) | [A card sale was paid in by the seller](https://stellar.expert/explorer/testnet/tx/9c38feb1ead3d05ee7a645dde33705beb9bd553f734107c3b0cc426ea30db04a) |
| [CAD2CV…4IWU5X](https://stellar.expert/explorer/testnet/contract/CAD2CVUOCUV56COBA2TZZZL2LRHNU5X2SUL74EIBJY3HF3S5VR4IWU5X) | [The last of four rates was reached](https://stellar.expert/explorer/testnet/tx/19889fe14973697ba84cac58c58ed28dd0797a82b73245abeb1492558f7a89fb) |
| [CDQUVJ…IFTTPN](https://stellar.expert/explorer/testnet/contract/CDQUVJGF5RNEP7OUTPQPCMSZVNQMVR3YZOFA4V4L3IZUNAMOHGIFTTPN) | [A waiting payout was claimed](https://stellar.expert/explorer/testnet/tx/3b68e79154df5729554efbbd5c576728be76e6de14fe91e8d25514fd5077b26a) |

`pnpm verify:agreements` checks all six against Stellar's history.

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
