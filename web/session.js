// What this browser remembers, and the wallets it can sign with. Temporary keys
// only ever exist on Testnet and never leave this browser.
import { ChainError, localWallet, passphrase, sdk, sha256 } from './chain.js';
import { checkWallet, connectWallet, escape, load, saved, walletReply } from './common.js';

function store(name, value) {
  try { localStorage.setItem(name, JSON.stringify(value)); }
  catch { throw new ChainError('This browser blocks saved data, which Billet needs for its test wallets. Allow it or leave private browsing.'); }
}
export const secretOf = address => load('billet.keys', {})[address];
export const keepKeys = pairs => store('billet.keys', { ...load('billet.keys', {}), ...Object.fromEntries(pairs.map(k => [k.publicKey(), k.secret()])) });
export const savedDeal = id => saved().find(d => d.id === id);
export const keepDeal = deal => store('billet.agreements', [{ ...savedDeal(deal.id), ...deal }, ...saved().filter(d => d.id !== deal.id)]);

// A sent transaction whose result this browser hasn't seen. It is saved before sending.
export const pendingOn = id => load('billet.pending', {})[id];
export function keepPending(id, sent) {
  const { [id]:_, ...rest } = load('billet.pending', {});
  store('billet.pending', sent ? { ...rest, [id]:sent } : rest);
}

// Two unpaid links must never share a number, so count what was handed out as well as what was paid.
export function nextInvoice(id, last, item) {
  const kept = savedDeal(id), invoice = Math.max(last, kept?.issued ?? 0) + 1;
  keepDeal({ id, issued:invoice, ...item && { items:{ ...kept?.items, [invoice]:item } } });
  return invoice;
}

export async function contractCode() {
  const response = await fetch('agreement.wasm');
  if (!response.ok) throw new ChainError('Could not load the contract file. Reload the page.');
  const wasm = new Uint8Array(await response.arrayBuffer());
  return { wasm, hash:sha256(wasm) };
}

let connected;
export const connectedAddress = () => connected?.address;
export async function connect(note) {
  // The account can change in Varial after this page connected, so look again.
  if (connected) try { await checkWallet(connected.address); return connected; } catch { connected = null; }
  const address = await connectWallet(note, passphrase).catch(error => { throw new ChainError(error.message || 'Varial had a problem. Open it and check it works, then try again.'); });
  if (!address) return null;
  note.textContent = '';
  return connected = { address, async sign(tx) {
    try { await checkWallet(address); } catch (error) { connected = null; throw new ChainError(error.message); }
    note.textContent = 'Review and sign in Varial.';
    const result = await walletReply(window.freighterApi.signTransaction(tx.toXDR(), { address, networkPassphrase:passphrase }), 150000)
      .catch(error => { throw new ChainError(error.message); });
    if (result.error || !result.signedTxXdr) {
      throw new ChainError(result.error?.code === -4 ? 'Varial closed or declined the request. Nothing was sent. Try again when ready.' :
        'Varial couldn’t open this request. Nothing was sent. Update it to version 5.52 or newer, refresh this page and try again.');
    }
    note.textContent = 'Signed. Waiting for Stellar…';
    const signed = sdk.TransactionBuilder.fromXDR(result.signedTxXdr, passphrase);
    if (sha256(signed.hash()) !== sha256(tx.hash())) throw new ChainError('Varial returned a different transaction. Nothing was sent.');
    return signed;
  } };
}

// The wallet for one address: a temporary one kept here, or the user's own.
export async function walletFor(address, note) {
  const secret = secretOf(address);
  if (secret) return localWallet(secret);
  const wallet = await connect(note);
  if (!wallet) return null;
  if (wallet.address !== address) {
    connected = null;
    throw new ChainError(`This needs the wallet ${address.slice(0, 5)}…${address.slice(-5)}. Switch accounts in Varial and try again.`);
  }
  return wallet;
}

// Run one action at a time. Problems are always written next to the buttons.
let working = false;
export async function run(note, root, work) {
  if (working) return;
  working = true;
  const from = document.activeElement, buttons = [...root.querySelectorAll('button,input')].filter(b => !b.disabled);
  buttons.forEach(b => { b.disabled = true; });
  note.classList.remove('problem');
  note.textContent = '';
  try { return await work(); }
  catch (error) {
    if (!(error instanceof ChainError)) console.error(error);
    note.classList.add('problem');
    note.textContent = error instanceof ChainError ? error.message : 'Something went wrong. Refresh the page and try again.';
  } finally {
    working = false;
    buttons.forEach(b => { b.disabled = false; });
    // Give the keyboard its place back. Not on a redrawn payment button, where a stray Space would pay again.
    if (document.activeElement === document.body) (from?.isConnected ? from : root.querySelector(`[data-do=check],[data-refund="${from?.dataset.refund}"]`))?.focus({ preventScroll:true });
    if (note.textContent) note.scrollIntoView({ block:'nearest' });
  }
}
export const isWorking = () => working;

// Resolves to whether the user agreed. With `fields`, a yes is what they typed.
export function ask(title, lines, action, fields = []) {
  const dialog = document.createElement('dialog');
  dialog.innerHTML = `<form method="dialog"><h2>${escape(title)}</h2>${lines.map(line => `<p>${escape(line)}</p>`).join('')}
    ${fields.map(([name, label, value]) => `<label>${escape(label)}<input name="${name}" value="${escape(value)}" maxlength="60" autocomplete="off"></label>`).join('')}
    <div class="row">${action ? `<button class="button primary" value="yes">${escape(action)}</button>` : ''}<button class="button" value="">${action ? 'Cancel' : 'Close'}</button></div></form>`;
  // The second half of a double-click must not answer before anyone has read this.
  dialog.onclick = event => { if (event.detail > 1) event.preventDefault(); };
  // Nor must a held Enter key.
  dialog.onkeydown = event => { if (event.repeat && event.key === 'Enter') event.preventDefault(); };
  document.body.append(dialog);
  dialog.showModal();
  return new Promise(done => { dialog.onclose = () => {
    dialog.remove();
    done(dialog.returnValue === 'yes' && (!fields.length || Object.fromEntries([...new FormData(dialog.querySelector('form'))].map(([name, value]) => [name, value.trim()]))));
  }; });
}

export async function copy(button, text) {
  try { await navigator.clipboard.writeText(text); button.textContent = 'Copied'; }
  catch { window.prompt('Copy this link', text); }
}
