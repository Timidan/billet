# How an agreement works

## The money rule

An agreement has one to five rates. The first applies from zero. Each later one starts at a target, in total sales after refunds. Rates never go down.

- **Partner:** the total at the current rate, on every sale so far. It never falls below what they already got.
- **Seller:** the most they could keep if the very next sale landed exactly on any target still ahead.
- **Set aside:** everything else. It is what the next target would need.

With 10%, then 20% from 1,000 USDC:

| | Sales | Seller | Set aside | Partner |
| --- | ---: | ---: | ---: | ---: |
| After a 990 sale | 990 | 800 | 91 | 99 |
| After 10 more | 1,000 | 800 | 0 | 200 |
| Or the deadline passes | 990 | 891 | 0 | 99 |

The same rule is written once in [Rust](../contracts/retro/src/lib.rs) for the contract and once in [JavaScript](../web/commission.js) for the pages and the verifier.

## Sales

The seller approves each invoice with a key kept in their browser. The approval covers the network, agreement, invoice number, amount, deadline and, if they choose, one paying wallet. It travels in the payment link after the `#`, which browsers don't send to a server. Each number can be paid once. The page checks the approval before it shows a pay button, and the contract checks it again.

A customer pays to a `W…` address that carries the invoice number, so Stellar's own token records which invoice was paid. A transfer sent without an approval never counts as a sale. Both sides must sign to return it.

For a sale taken by card, the seller pays the amount in. Their own share comes back in the same transaction.

If the approval key is lost, the seller can replace it with their wallet. Unpaid links made with the old key stop working.

## Refunds

The seller can refund a sale until the deadline. The full amount leaves the seller's wallet, which can be more than that sale paid them. The partner keeps the commission already paid, and later sales make it up before the partner earns more. After the deadline, refunds happen outside Billet.

## Deadline

After the deadline nobody can pay or refund. Anyone can close the agreement, which sends the money set aside to the seller.

If a wallet can't receive USDC, its share waits in the contract for that person to claim. The other side is still paid.

## What the site keeps

The site has no backend. Agreements are read from Stellar's Testnet RPC. The contract's code must match the bundled [WASM](../contracts/retro/prebuilt/retro.wasm), so a look-alike can't pass for an agreement. Temporary wallet keys and approval keys stay in the browser's local storage. Clearing it loses them.

Every sale is stored in the contract. Transaction links come from RPC events, which Testnet keeps for about seven days. After that the page links to the contract instead. Testnet itself is reset from time to time, which clears everything.

The deadline is limited to 150 days on the form because stored records can only be kept alive for about six months at a time.

## Record a new run

```sh
pnpm demo:agreements data/my-run.json
pnpm verify:agreements data/my-run.json
BILLET_AGREEMENTS=data/my-run.json pnpm start
```

The run uses throwaway accounts and takes several minutes, because one agreement waits for its deadline. Add `--offline` to the verifier to check only the saved signatures, transfers and contract events. Without it, the verifier also compares every transaction, the deployed code and the terms with Stellar Testnet history.

## Check a past month

The page linked in the footer works out a partner's commission from a CSV of past sales with `date,partner,invoice,amount_usdc,status`. Use `approved`, `pending` or `refunded` for the status. It runs in the browser, sends no payments and saves nothing. **Use these rates in an agreement** fills in the new agreement form.

## Static build

`pnpm build` writes the whole site to `dist/`. All links are relative, so any file server can serve it at the top of a domain or in a subfolder.
