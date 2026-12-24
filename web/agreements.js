import { ChainError, readAgreement } from './chain.js';
import { nextLevel } from './commission.js';
import { escape, saved, short } from './common.js';
import { examples, fmt, recorded, runs, strip, when } from './picture.js';
import { contractCode, pendingOn } from './session.js';

const $ = selector => document.querySelector(selector);
const mine = saved().filter(d => d.deadline);
function left(deadline) {
  const seconds = deadline - Date.now() / 1000;
  if (seconds <= 0) return 'Passed';
  if (seconds < 60) return 'Under a minute left';
  const [unit, size] = seconds >= 86400 ? ['day', 86400] : seconds >= 3600 ? ['hour', 3600] : ['minute', 60];
  return new Intl.NumberFormat('en', { style:'unit', unit, unitDisplay:'long' }).format(Math.floor(seconds / size)) + ' left';
}

// Names and deadlines are saved here, so show them at once. The amounts come from each contract.
$('#mine table').hidden = !mine.length;
$('#mine p').hidden = mine.length;
$('#mine tbody').innerHTML = mine.map(({ id, title, partnerName, deadline }) => `<tr>
  <td><a href="agreement.html?id=${escape(id)}">${escape(partnerName || title)}</a><small>${escape(partnerName ? title : short(id))}</small>${pendingOn(id) ? '<small class="problem">Your last transaction isn’t confirmed yet</small>' : ''}</td>
  <td>Reading from Stellar…</td><td data-name="Partner got"></td><td data-name="Set aside"></td>
  <td data-name="Deadline">${left(deadline)}<small>${when(deadline)}</small></td></tr>`).join('');
// What there is to do changes when a deadline passes.
const next = Math.min(...mine.map(d => d.deadline * 1000 - Date.now()).filter(ms => ms > 0)) + 1000;
if (next < 2 ** 31) setTimeout(() => location.reload(), next);
const code = contractCode();
code.catch(() => {});
mine.forEach(async ({ id, deadline }, i) => {
  const { cells } = $('#mine tbody').rows[i];
  try {
    const { status } = await readAgreement(id, (await code).hash, false);
    const { sales, held, partner_total, partner_owed, seller_owed, closed } = status, target = nextLevel(status.levels, sales)?.min;
    cells[1].innerHTML = (target ? `${fmt(sales)} of ${fmt(target)} USDC` : `${fmt(sales)} USDC, target reached`) + strip(status, target);
    cells[1].dataset.name = 'Sold';
    cells[2].textContent = `${fmt(partner_total - partner_owed)} USDC`;
    cells[3].textContent = `${fmt(held)} USDC`;
    if (closed) cells[4].firstChild.textContent = 'Closed';
    const todo = pendingOn(id) ? '' : seller_owed ? `${fmt(seller_owed)} USDC to claim` :
      !closed && held && deadline * 1000 < Date.now() ? `${fmt(held)} USDC to release` :
      partner_owed ? `${fmt(partner_owed)} USDC for your partner to claim` : '';
    if (todo) cells[0].append(Object.assign(document.createElement('small'), { className:'problem', textContent:todo }));
  } catch (error) {
    if (!(error instanceof ChainError)) console.error(error);
    cells[1].textContent = error instanceof ChainError ? error.message : 'This one didn’t load. Refresh the page.';
    cells[1].colSpan = 3;
    cells[3].remove();
    cells[2].remove();
  }
});

try { runs($('#runs'), await recorded(), Object.keys(examples)); }
catch { $('#runs').textContent = 'The recorded agreements didn’t load. Refresh the page.'; }
