# Billet runbook

## Token display

Show the token logo and ticker together by the main amount in simulators, invoices and settlements. In a single-asset table, show the ticker once in the header. Keep the ticker accessible if space calls for an icon alone. For payments match the network, code and issuer before choosing a logo. Show demo-issued assets with the test label and generic coin mark. Keep the issuer visible to payers.

The app uses the [official USDC artwork](https://www.circle.com/pressroom). Circle asks for it at 32 px or larger, in its own blue, with the trademark line that is in every footer. [Licenses](web/licenses.txt) lists where the artwork, fonts and libraries come from. Check [Circle’s Stellar Testnet issuer](https://developers.circle.com/stablecoins/usdc-contract-addresses) before updating the payment display.

## Words in the interface

Use you, your partner, customer, sale, set aside, target and deadline. Keep one menu on every page: How it works, Agreements, New agreement. The payment page has no menu, because customers open it.

## Local checks

Run commands from the repository root with Node.js 22.13 or newer and pnpm. The repository includes all three contracts' WASM and SHA-256 files.

```sh
pnpm install --frozen-lockfile
pnpm test
cargo test --locked --workspace
```

The Node tests use temporary SQLite databases, local XDR fixtures and loopback HTTP. The Rust tests use the Soroban test environment. Neither suite submits transactions. With dependencies cached, use `pnpm install --offline --frozen-lockfile` and `cargo test --locked --offline --workspace`.

## Contract build

Use Rust 1.97.1, the committed Cargo.lock and Stellar CLI 30.0.1.

```sh
export PATH="$HOME/.local/bin:$PATH"
rustup target add wasm32v1-none
pnpm build:contract
pnpm build:agreements
(cd contracts/treasury/prebuilt && sha256sum -c treasury.wasm.sha256)
(cd contracts/retro/prebuilt && sha256sum -c retro.wasm.sha256)
(cd contracts/factory/prebuilt && sha256sum -c factory.wasm.sha256)
```

The builds compare all three contracts in `target/wasm32v1-none/release/` against their prebuilt bytes and checksums. Investigate any mismatch before replacing files.

## Agreements

`pnpm start` serves the site and the read-only replays. The agreement pages talk to Testnet from the browser through `web/chain.js`, which the scripts and tests also use. `web/commission.js` must match the contract's money rule. After changing the contract, rebuild it, copy the built file over `contracts/retro/prebuilt/retro.wasm`, update its `.sha256`, record a new run, replace `scripts/agreement-example.json` and the Testnet links in the README, then restart the server. See [docs/agreements.md](docs/agreements.md).

`contracts/factory` creates every agreement. After a Testnet reset, or after changing the factory, create it again with a throwaway key:

```sh
stellar keys generate billet-factory --network testnet --fund --overwrite
stellar contract deploy --wasm contracts/factory/prebuilt/factory.wasm --source billet-factory --network testnet
```

Put the address and the last transaction it prints in `factory` in `web/chain.js`, then record a new run as above. Agreements made through an earlier factory stop opening.

`pnpm build` writes the static site to `dist/`.

## Fixed splits on Testnet

```sh
pnpm install --frozen-lockfile && pnpm demo && pnpm verify && pnpm web
```

The demo funds new accounts, issues test USDC, deploys a SAC and treasury, and exercises both deposit paths. The original partner opens a trustline only after the merchant changes the split. The demo checks the reserved share before and after rotation, then has the former partner redeem it. It uses no existing wallet.

The default issuer handles funding automatically. With `BILLET_TOKEN` set to the native Testnet SAC, the demo uses funded XLM and pays both recipients directly. XLM needs no trustline, so this path skips rotation and redemption. An existing non-native Testnet SAC requires funding the printed payer with at least 521 units within five minutes and allowing the demo accounts to receive that asset.

Transient requests use up to three attempts with backoff. After a lost submission response, the client checks the transaction hash before resending the same signed envelope. A lost Friendbot response can leave a funded account without a funding link in the receipt.

`pnpm dev` and `pnpm web` start the same server at http://127.0.0.1:3000. Use `PORT` for the listening port. Keep this single-operator demo local. It stores the disposable signing key beside the database in a file ending in `.payer`.

If a payment loses its RPC response, click **Reconcile** before retrying. Billet records the signed transaction hash before sending. It blocks another payment to that address until the credit is recorded, the transaction fails, or RPC history covers the submission window and shows the transaction expired without inclusion.

## Verification

```sh
pnpm verify:agreements
```

This checks the six recorded agreements against Stellar's history. Add `--offline` to check only the saved copies.

For Fixed splits, run `pnpm demo` first. Then:

```sh
pnpm verify
pnpm verify --offline
```

Live verification needs the Testnet RPC and retained transaction data. Use the fresh run’s hashes for verification. If the RPC has aged out an older example, run a new demo with separate paths as shown below. Offline verification replays all local rows and checks the saved closing balance through the last event in the receipt. Run without `--offline` to verify later deposits and the current balance against Testnet. A mismatch exits nonzero.

```sh
pnpm demo --db data/run.sqlite --file data/receipts.json
pnpm verify --db data/run.sqlite --file data/receipts.json
pnpm web --db data/run.sqlite --file data/receipts.json
```

Use **Reconcile** before verifying external deposits. The reconciler CLI exits with code 3 when the starting ledger predates retained history or the RPC rejects an expired cursor. Restore the missing range from an RPC with sufficient history, then resume from the saved position.
