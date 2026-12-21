export const escape = value => String(value ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
export const short = value => value.slice(0, 6) + '…' + value.slice(-7);
export const remaining = i => BigInt(i.amount_due) - BigInt(i.paid);

// A ticker can be reused by any issuer. The demo mints its own test USDC.
// https://developers.circle.com/stablecoins/usdc-contract-addresses
export const testnet = 'Test SDF Network ; September 2015';
const circleTestnet = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
export function assetLabel({ symbol, assetIssuer, networkPassphrase }) {
  const native = symbol === 'XLM' && assetIssuer === null && networkPassphrase === testnet;
  const circle = symbol === 'USDC' && assetIssuer === circleTestnet && networkPassphrase === testnet;
  const mark = native ? 'stellar' : circle ? 'usdc' : 'issued';
  const label = networkPassphrase === testnet ? 'Test ' + symbol : symbol;
  return `<span class="asset"><img src="/${mark}.svg" width="32" height="32" alt="">${escape(label)}</span>`;
}

// Keep the network identity visible in both the live ledger and the offline replay.
export function networkHeader(local = false) {
  const network = local ? 'Soroban' : 'Testnet';
  document.querySelector('.network').innerHTML = `
    <button class="network-name" popovertarget="credits" aria-label="Stellar ${network} network information">
      <img src="/stellar.svg" width="32" height="32" alt="">
      <span>Stellar <b>${network}</b></span>
    </button>
    <span id="replay" hidden>Read-only replay</span>
    <div id="credits" popover>
      <strong>Stellar ${network}</strong>
      ${local ? '<p>This local run used the compiled contract with simulated account authorization and signed invoices. No transactions were sent.</p>' : ''}
      <p>Only test assets are used. This is independent software, not affiliated with, sponsored or endorsed by the Stellar Development Foundation.</p>
      <p>“Stellar” is a trademark of the Stellar Development Foundation. All rights reserved.</p>
      <button popovertarget="credits" popovertargetaction="hide">Close</button>
    </div>`;
}
export function money(raw) {
  const digits = String(raw).padStart(8, '0');
  return BigInt(digits.slice(0, -7)).toLocaleString('en-US') + '.' +
    digits.slice(-7).replace(/0+$/, '').padEnd(2, '0');
}
// Plain decimal for URIs: no grouping, no trailing zeros.
export function decimal(raw) {
  const digits = String(raw).padStart(8, '0');
  const fraction = digits.slice(-7).replace(/0+$/, '');
  return BigInt(digits.slice(0, -7)) + (fraction ? '.' + fraction : '');
}

// Without a passphrase wallets may default to Mainnet. Never request an open-ended amount.
export function paymentRequest(row, state) {
  const due = remaining(row);
  if (state.readOnly || row.bonus || row.pending || due <= 0n || state.networkPassphrase !== testnet) return '';
  return 'web+stellar:pay?destination=' + row.w_address + '&amount=' + decimal(due) +
    (state.assetIssuer ? '&asset_code=' + encodeURIComponent(state.symbol) + '&asset_issuer=' + state.assetIssuer : '') +
    '&network_passphrase=' + encodeURIComponent(state.networkPassphrase);
}

export function qrSvg(uri) {
  const code = window.qrcode(0, 'M');
  code.addData(uri, 'Byte');
  code.make();
  return code.createSvgTag(4, 16);
}

// The extension can disappear while a network or access prompt is open.
export async function walletReply(request, timeout = 5000) {
  let timer;
  try {
    return await Promise.race([request, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Wallet timed out. Check your wallet and try again.')), timeout); })]);
  } finally {
    clearTimeout(timer);
  }
}

export async function connectWallet(walletNote, networkPassphrase) {
  const sdk = window.freighterApi;
  walletNote.textContent = 'Looking for Varial (Freighter)…';
  if (!sdk || !(await sdk.isConnected()).isConnected) {
    walletNote.innerHTML = 'Open this page in a browser with Varial (Freighter) installed. Get the extension for <a href="https://chromewebstore.google.com/detail/freighter/bcacfldlkkdogcmkkibnjlakofdplcbk" target="_blank" rel="noopener noreferrer">Chrome</a> or <a href="https://addons.mozilla.org/en-US/firefox/addon/freighter/" target="_blank" rel="noopener noreferrer">Firefox</a>.';
    return;
  }
  const network = await walletReply(sdk.getNetwork());
  if (network.error) throw new Error();
  if (network.networkPassphrase !== testnet || networkPassphrase !== testnet) {
    walletNote.textContent = 'Switch your wallet to Stellar Testnet, then connect again.';
    return;
  }
  walletNote.textContent = 'Approve sharing your public address in the wallet.';
  const { address, error } = await walletReply(sdk.requestAccess(), 90000);
  if (error || !/^G[A-Z2-7]{55}$/.test(address)) {
    walletNote.textContent = 'Wallet access wasn’t granted. Connect again when ready.';
    return;
  }
  await checkWallet(address);
  return address;
}

export async function checkWallet(address) {
  const sdk = window.freighterApi;
  const current = await walletReply(sdk.getNetwork());
  if (current.error || current.networkPassphrase !== testnet || (await sdk.getAddress()).address !== address) {
    throw new Error('Your account or network changed. Reconnect on Stellar Testnet.');
  }
}
