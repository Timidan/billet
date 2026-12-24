import { BusyError, ChainError, UnsureError, agreementId, circleIssuer, ensureCode, friendbot, openTrial, operations, readAgreement, sdk, submit, tokenOf, usdc, wallets } from './chain.js';
import { none, sell } from './commission.js';
import { escape, saved } from './common.js';
import { fmt, picture, termsText, titleOf, unit, units } from './picture.js';
import { connect, contractCode, keepDeal, keepKeys, run, savedDeal } from './session.js';

const $ = selector => document.querySelector(selector);
const form = $('#form'), note = $('#message');
const day = 86400, longest = 150 * day;
const pad = n => String(n).padStart(2, '0');
const local = ms => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function addTarget(min = '', rate = '') {
  const row = document.createElement('div');
  row.className = 'line target';
  row.innerHTML = `<label>At <span class="field"><input class="wide" name="min" inputmode="decimal" autocomplete="off" value="${escape(min)}"> USDC</span></label>
    <label>every sale earns <span class="field"><input name="rate" inputmode="decimal" autocomplete="off" value="${escape(rate)}">%</span></label>
    <button type="button" class="link">Remove</button>`;
  row.querySelector('button').onclick = () => { row.remove(); update(true); };
  $('#targets').append(row);
}
function fill(base, targets) {
  form.elements.base.value = base;
  $('#targets').replaceChildren();
  targets.forEach(([min, rate]) => addTarget(min, rate));
}
const pixomi = () => fill('20', [['1,000', '30'], ['3,000', '40'], ['5,000', '50']]);

const bps = text => /^\d{1,3}(\.\d{1,2})?$/.test(text.trim()) && Number(text) <= 100 ? Math.round(Number(text) * 100) : null;

// The same limits the contract sets, checked before anything is signed.
function read() {
  const bad = (input, message) => ({ input, message });
  const { base, deadline } = form.elements;
  const levels = [{ min:0n, bps:bps(base.value) }];
  if (levels[0].bps === null) return bad(base, 'Enter a rate from 0 to 100%.');
  for (const row of document.querySelectorAll('.target')) {
    const [min, rate] = row.querySelectorAll('input');
    const level = { min:units(min.value), bps:bps(rate.value) }, last = levels.at(-1);
    if (!level.min) return bad(min, 'Enter the target in USDC.');
    if (level.min <= last.min) return bad(min, 'Each target must be higher than the one before.');
    if (level.bps === null) return bad(rate, 'Enter a rate from 0 to 100%.');
    if (level.bps < last.bps) return bad(rate, 'The rate can’t go down at a higher target.');
    levels.push(level);
  }
  if (levels.length < 2) return bad($('#add'), 'Add at least one target.');
  // Trial wallets get ten times the last target in test USDC.
  if (levels.at(-1).min > 10_000_000n * unit) return bad([...document.querySelectorAll('[name=min]')].at(-1), 'Keep targets at 10,000,000 USDC or less.');
  const at = Math.floor(new Date(deadline.value).getTime() / 1000), now = Date.now() / 1000;
  if (!(at > now + 60)) return bad(deadline, 'Choose a deadline at least a minute from now.');
  if (at > now + longest) return bad(deadline, 'Choose a deadline within 150 days. Testnet doesn’t keep records much longer.');
  return { levels, deadline:at };
}

let levels, sales;
const paint = picture($('#picture'), { slide:value => { sales = value; draw(); } });
function draw() {
  const goal = levels.at(-1).min;
  const now = sell(levels, none, sales), next = levels.find(l => l.min > sales);
  paint(now, levels);
  const [title, detail] = next ? (due => [
    `The ${fmt(due)} USDC sale that reaches ${fmt(next.min)} pays your partner ${fmt(sell(levels, now, due).partner_total - now.partner_total)}.`,
    `This is after ${fmt(sales)} USDC in sales. Drag the picture to see any other amount.`])(next.min - sales) :
    ['Every target is reached.', `Your partner has ${fmt(now.partner_total)} of ${fmt(goal)} USDC in sales.`];
  $('#story').replaceChildren(Object.assign(document.createElement('strong'), { textContent:title }), detail);
}
function update(reset) {
  const terms = read();
  document.querySelectorAll('[aria-invalid]').forEach(i => i.removeAttribute('aria-invalid'));
  $('#problem').textContent = terms.message ?? '';
  if (terms.message) terms.input.setAttribute('aria-invalid', 'true');
  $('#add').hidden = document.querySelectorAll('.target').length > 3;
  if (terms.levels) {
    levels = terms.levels;
    if (reset || !sales || sales > levels.at(-1).min) sales = levels.at(-1).min * 99n / 100n;
    draw();
  }
  return terms;
}
form.oninput = event => { if (event.target.type !== 'range') update(true); };
form.onsubmit = event => event.preventDefault();
$('#add').onclick = () => { addTarget(); update(); $('#targets .target:last-child input').focus(); };
$('#pixomi').onclick = () => { pixomi(); update(true); };
document.querySelectorAll('[data-days]').forEach(button => {
  // datetime-local has no seconds, so round up to keep the time promised.
  button.onclick = () => { form.elements.deadline.value = local(Math.ceil((Date.now() + button.dataset.days * day * 1000) / 60000) * 60000); update(); };
});

const query = new URLSearchParams(location.search);
form.elements.deadline.value = local(Date.now() + 30 * day * 1000);
if (query.get('example') === 'pixomi') pixomi();
else fill(query.get('base') ?? '10', [[query.get('target') || '1,000', query.get('bonus') ?? '20']]);
update(true);
// A name from the past month page comes after the #, which browsers never send to a server.
$('#partner-name').value = new URLSearchParams(location.hash.slice(1)).get('partner')?.slice(0, 60) ?? '';
$('#business').value = saved().find(d => d.business)?.business ?? '';

// A problem with the terms is already written under them, so go there.
function checked() {
  const { input } = update();
  if (!input) return true;
  input.focus({ preventScroll:true });
  $('.terms').scrollIntoView({ block:'nearest' });
}

// Show each step as it happens, with the seconds it took.
function progress(names) {
  $('#progress').hidden = false;
  const list = $('#progress .steps');
  list.innerHTML = names.map(name => `<li>${escape(name)}<span></span></li>`).join('');
  let current = -1, started;
  const seconds = () => ((performance.now() - started) / 1000).toFixed(0) + ' s';
  const clock = setInterval(() => { if (current >= 0) list.children[current].lastChild.textContent = seconds(); }, 1000);
  $('#progress').scrollIntoView({ block:'nearest' });
  return {
    step(i) {
      if (current >= 0) {
        list.children[current].className = 'done';
        list.children[current].lastChild.textContent = 'Done, ' + seconds();
      }
      current = i;
      started = performance.now();
      if (list.children[i]) list.children[i].className = 'now';
      else clearInterval(clock);
    },
    stop() { clearInterval(clock); if (list.children[current]) list.children[current].lastChild.textContent = 'Stopped'; },
  };
}
// It's safe to try again, so say what became of this one.
const stopped = error => error instanceof UnsureError ? new ChainError('Stellar stopped answering before confirming your agreement. No sale was made and nothing was added to your list. Try again.') :
  error instanceof BusyError ? new ChainError('Stellar Testnet is busy or out of reach. Nothing was added to your list. Try again in a moment.') : error;
const finish = deal => {
  keepDeal({ title:titleOf(deal.levels), partnerName:$('#partner-name').value.trim(), business:$('#business').value.trim(), ...deal, levels:undefined });
  location.href = 'agreement.html?id=' + deal.id;
};

$('#trial').onclick = () => checked() && run(note, document, async () => {
  const terms = read();
  const shown = progress(['Get free Testnet funds', 'Make wallets for you, your partner and a customer', 'Put the agreement on Stellar']);
  try {
    const { wasm } = await contractCode();
    const deal = await openTrial({ ...terms, wasm }, shown.step, keepKeys);
    shown.step(3);
    finish({ ...terms, id:deal.id, hash:deal.hash, customer:deal.customer, role:'seller' });
  } catch (error) { shown.stop(); throw stopped(error); }
});

$('#own').onclick = () => checked() && run(note, document, async () => {
  const terms = read(), partner = $('#partner').value.trim();
  if (!sdk.StrKey.isValidEd25519PublicKey(partner)) {
    $('#partner').focus();
    throw new ChainError('Enter your partner’s Stellar address. It starts with G and has 56 characters.');
  }
  const wallet = await connect(note);
  if (!wallet) return;
  if (wallet.address === partner) throw new ChainError('That is your own address. Enter your partner’s.');
  const shown = progress(['Check your wallet', 'Get your wallet ready for test USDC', 'Put the agreement on Stellar']);
  try {
    shown.step(0);
    const asset = usdc(circleIssuer);
    let [mine] = await wallets([wallet.address], asset);
    if (!mine.active) await friendbot(wallet.address);
    shown.step(1);
    if (mine.usdc === null) await submit(wallet, operations.trust(asset));
    shown.step(2);
    // The approval key signs payment links, so customers' links don't need your wallet each time.
    const signer = sdk.Keypair.random();
    keepKeys([signer]);
    const { wasm } = await contractCode();
    const made = { ...terms, signer:signer.publicKey(), partner, token:tokenOf(circleIssuer), wasmHash:await ensureCode(wallet, wasm) };
    // The same terms have the same address. If an earlier try went through after all, open that one.
    const id = agreementId(wallet.address, made);
    const { hash } = await submit(wallet, operations.deploy(wallet.address, made)).catch(error => {
      if (!/ExistingValue/.test(error.cause?.message)) throw error;
      if (savedDeal(id)) throw new ChainError('You already have an agreement with this partner, these rates and this deadline. Open it from Agreements, or change the deadline to make another.');
      return readAgreement(id, made.wasmHash, false);
    });
    shown.step(3);
    finish({ ...terms, id, hash, role:'seller' });
  } catch (error) { shown.stop(); throw stopped(error); }
});

// Both start switched off in the page, so a press before this script has loaded isn't lost.
$('#trial').disabled = $('#own').disabled = false;
