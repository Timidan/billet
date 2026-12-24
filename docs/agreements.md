# How an agreement works

## The money rule

An agreement has one to five rates. The first applies from zero. Each later one starts at a target, in total sales after refunds. Rates never go down.

- **Partner:** the total at the current rate, on every sale so far. It never falls below what they already got.
- **Seller:** the rest, up to the most they could keep if the very next sale landed exactly on any target still ahead.
- **Set aside:** everything else. It is the most any target still ahead could need, on top of the sale that reaches it.

With 10%, then 20% from 1,000 USDC:

| | Sales | Seller | Set aside | Partner |
| --- | ---: | ---: | ---: | ---: |
| After a 990 sale | 990 | 800 | 91 | 99 |
| After 10 more | 1,000 | 800 | 0 | 200 |
| Or the deadline passes | 990 | 891 | 0 | 99 |

The same rule is written once in [Rust](../contracts/retro/src/lib.rs) for the contract and once in [JavaScript](../web/commission.js) for the pages and the verifier.

## Opening an agreement

The seller's wallet signs the terms and the approval key. The contract refuses terms the named seller didn't sign.

One small contract, the [factory](../contracts/factory/src/lib.rs), creates every agreement. It works out the address from the agreement's code and terms, and Stellar lets nobody else create a contract there. The site checks the address whenever it opens an agreement. A match means Billet's code has run there from the start, so only that code has ever changed the sales and the money set aside. The factory has no owner, and its code can't be changed.

An issuer can give itself the power to take its own token back. So the page also asks the USDC token about the agreement's money, and refuses to open an agreement if that money is frozen or could be taken back. The token has no record of the agreement before the first sale, so until then the page checks the issuer's account.

The same seller and terms always give the same address, so trying again after a lost reply can't make a second agreement.

## Sales

The seller approves each invoice with a key kept in their browser. The approval covers the network, agreement, invoice number, amount and deadline. It travels in the payment link after the `#`, which browsers don't send to a server. Each number can be paid once. The page checks the approval before it shows a pay button, and the contract checks it again. An approval can also name the only wallet that may pay. Links made on the site don't.

The link can also carry the seller's business name and what the sale is for. The same key signs them for that one invoice, so the page refuses a link with a changed name or item. A link without them shows the invoice number instead. They are not on Stellar, so the page says they were typed by whoever made the link and shows the seller's address.

A customer pays to a `W…` address that carries the invoice number, so the USDC token's own record says which invoice was paid. A transfer sent without an approval never counts as a sale. Both sides sign the contract's `return_surplus` to return it. The site has no button for that.

For a sale taken by card, the seller pays the amount in. Their own share comes back in the same transaction.

If the approval key is lost, the seller can replace it with their wallet. Unpaid links made with the old key stop working.

## Refunds

The seller can refund a sale until the deadline. The full amount leaves the seller's wallet, which can be more than that sale paid them. The partner keeps the commission already paid, and later sales make it up before the partner earns more. The money set aside stays as it is until the next sale or the deadline. If the customer's wallet can't take USDC any more, or the deadline has passed, refund them outside Billet.

The seller decides which card sales count, and can take one off the total again until the deadline. That moves no money, because the customer paid and is refunded elsewhere. The partner's page keeps showing the sale, marked as refunded.

A commission is paid as soon as the sale is. If you offer refunds, take the payment your usual way and choose **Record a card sale** once your refund window closes. Your partner is paid then. Until then the sale doesn't count toward the target and nothing is set aside for it, so set a deadline that leaves time to record it.

## Deadline

An agreement is with one partner and ends at its deadline. For a program that starts again each month, make a new one for each partner every month.

After the deadline nobody can pay or refund. Anyone can close the agreement, which sends the money set aside to the seller.

If a wallet can't receive USDC, its share waits in the contract for that person to claim. The other side is still paid.

## What the site keeps

Agreements need no backend. The page reads them from Stellar's Testnet RPC. The contract must run the bundled [WASM](../contracts/retro/prebuilt/retro.wasm) at the address its code and terms give. Temporary wallet keys, approval keys, names and what each sale was for are kept in the browser's local storage. Clearing it loses them.

Every sale is stored in the contract. The page lists invoice numbers up to 9,999 and shows the total of any higher ones. Transaction links come from RPC events, which Testnet keeps for about seven days. After that the page links to the contract instead. Testnet itself is reset from time to time, which clears everything, including the factory. [AGENTS.md](../AGENTS.md) says how to put it back.

The deadline is limited to 150 days on the form because stored records can only be kept alive for about six months at a time.

## Record a new run

```sh
pnpm demo:agreements data/my-run.json
pnpm verify:agreements data/my-run.json
BILLET_AGREEMENTS=data/my-run.json pnpm start
```

The run uses throwaway accounts and takes several minutes, because one agreement waits for its deadline. Add `--offline` to the verifier to check only the saved signatures, transfers, contract events and agreement addresses. Without it, the verifier also compares every recorded transaction, the factory, the deployed code and the terms with Stellar Testnet history.

## Check a past month

The page linked from the home page and the footer works out a partner's commission from a CSV of past sales with `date,partner,invoice,amount_usdc,status`. Use `approved`, `pending` or `refunded` for the status. It runs in the browser, sends no payments and saves nothing. **Use these rates in an agreement** fills in the new agreement form, with the partner's name.

## Static build

`pnpm build` writes the whole site to `dist/`. Its links are relative, so any file server can serve it at the top of a domain or in a subfolder. Only `404.html`, the page for a wrong address, expects the top of a domain.
