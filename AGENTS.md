# Billet runbook

Run commands from the repository root with Node.js 22.12+ or Node 24 LTS and pnpm. Use pnpm 10 on Node 22.12. The repository includes the treasury WASM and its SHA-256 file.

## Local checks

```sh
pnpm install --frozen-lockfile
pnpm test
cargo test -p treasury
```

The Node tests use temporary SQLite databases, local XDR fixtures and loopback HTTP. The Rust tests use the Soroban test environment. Neither suite submits transactions. With dependencies cached, use `pnpm install --offline --frozen-lockfile` and `cargo test --locked --offline -p treasury`.

## Contract build

Use Rust 1.97.1, the committed Cargo.lock and Stellar CLI 30.0.1.

```sh
export PATH="$HOME/.local/bin:$PATH"
rustup target add wasm32v1-none
pnpm build:contract
(cd contracts/treasury/prebuilt && sha256sum -c treasury.wasm.sha256)
```

The build compares the optimized output at `target/wasm32v1-none/release/treasury.wasm` against the prebuilt bytes and checksum. Investigate a mismatch before replacing either file.

## Testnet demonstration

```sh
pnpm install && pnpm demo && pnpm verify
pnpm web
```

The demo funds new accounts, issues test USDC, deploys a SAC and treasury, exercises both deposit paths and distributes the balance. It uses no existing wallet. With `BILLET_TOKEN` set to the native Testnet SAC, the demo uses funded XLM. An existing non-native Testnet SAC requires funding the printed payer address with at least 521 units within five minutes. The default issuer handles funding automatically.

`pnpm dev` and `pnpm web` start the same server at http://127.0.0.1:3000. Use `PORT` for the listening port and `PUBLIC_HOST` for the public hostname behind a proxy.

## Verification

```sh
pnpm verify
pnpm verify --offline
```

Live verification needs the Testnet RPC and retained transaction data. The offline command checks the receipt snapshot, reconstructed rows and saved closing balance. A mismatch exits nonzero. To isolate a run, use matching paths for all commands.

```sh
pnpm demo --db data/run.sqlite --file data/receipts.json
pnpm verify --db data/run.sqlite --file data/receipts.json
pnpm web --db data/run.sqlite --file data/receipts.json
```

Use **Reconcile** before verifying external deposits. The reconciler CLI exits with code 3 when the starting ledger predates retained history or the RPC rejects an expired cursor. Restore the missing range from an RPC with sufficient history, then resume from the saved position.
