import { close, none, sell } from './commission.js';
import { fmt, picture, recorded, runs, unit } from './picture.js';

const $ = selector => document.querySelector(selector);
const levels = [{ min:0n, bps:1000 }, { min:1000n * unit, bps:2000 }];
const target = levels[1].min;
const at = sales => sell(levels, none, sales);

// The first picture: 990 sold, then the target reached or missed.
let sales = 990n * unit, ending = null;
const paint = picture($('#picture'), { slide:value => { sales = value; ending = null; render(); } });
function render(play = false) {
  const before = at(sales), due = target - sales;
  const reached = due ? sell(levels, before, due) : before;
  const extra = reached.partner_total - before.partner_total;
  paint(ending === 'reached' ? reached : ending === 'missed' ? close(before) : before, levels, play);
  const [title, detail] = !due ? ['Target reached.', 'Your partner has 20% of every sale.'] :
    ending === 'reached' ? [`That ${fmt(due)} USDC sale paid your partner ${fmt(extra)}.`, before.held ?
      `${fmt(extra - before.held)} came from the sale and ${fmt(before.held)} was already set aside.` : 'The sale covered the whole bonus.'] :
    ending === 'missed' ? [before.held ? `Deadline missed. The ${fmt(before.held)} set aside goes back to you.` : 'Deadline missed. No bonus is due.',
      `Your partner keeps the ${fmt(before.partner_total)} they earned.`] :
    [`${fmt(due)} USDC to go.`, `At 1,000 the rate goes from 10% to 20% on every sale, so your partner gets ${fmt(extra)} more.`];
  $('#story').replaceChildren(Object.assign(document.createElement('strong'), { textContent:title }), detail);
  $('#last').textContent = `Add the last ${fmt(due)} USDC sale`;
  $('#last').hidden = !due || ending === 'reached';
  $('#miss').hidden = !due || ending === 'missed';
  $('#again').hidden = !ending && sales === 990n * unit;
}
$('#last').onclick = () => { ending = 'reached'; render(true); $('#miss').focus({ preventScroll:true }); };
$('#miss').onclick = () => { ending = 'missed'; render(true); $('#again').focus({ preventScroll:true }); };
$('#again').onclick = () => { sales = 990n * unit; ending = null; render(true); $('#last').focus({ preventScroll:true }); };
render();

// Three small drawings, all worked out by the same money rule.
const hatch = id => `<defs><pattern id="${id}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(28)"><rect width="1.8" height="6" fill="#f7f5ef"/></pattern></defs>`;
function stack(id, s, x, y, scale, thick, across) {
  let from = 0;
  return [[s.seller_total, '#f7f5ef'], [s.held, `url(#${id})`], [s.partner_total, '#ff7749']].map(([part, fill]) => {
    const size = Number(part / unit) * scale, start = from;
    from += size;
    return across ? `<rect x="${x + start}" y="${y}" width="${size}" height="${thick}" fill="${fill}"/>` :
      `<rect x="${x}" y="${y - start - size}" width="${thick}" height="${size}" fill="${fill}"/>`;
  }).join('');
}
$('#terms').innerHTML = `<path d="M0 104H214V46H320" fill="none" stroke="#ff7749" stroke-width="5"/><path d="M214 46V126" stroke="currentColor" stroke-dasharray="3 4"/>
  <text x="0" y="90">10% on every sale</text><text x="214" y="32">20%</text><text x="214" y="145" text-anchor="middle">1,000 USDC</text>`;
$('#grow').innerHTML = hatch('h1') + [300n, 600n, 900n, 990n].map((v, i) =>
  stack('h1', at(v * unit), 6 + i * 82, 126, .12, 60) + `<text x="${36 + i * 82}" y="145" text-anchor="middle">${v}</text>`).join('');
$('#ends').innerHTML = `<text x="0" y="24">Target reached</text>${stack('h1', at(target), 0, 34, .32, 30, true)}
  <text x="0" y="98">Deadline missed</text>${stack('h1', close(at(990n * unit)), 0, 108, .32, 30, true)}`;

// Pixomi AI's published rates, drawn to scale.
const steps = [[0, 1000, 20], [1000, 3000, 30], [3000, 5000, 40], [5000, 6200, 50]];
$('#stairs').innerHTML = steps.map(([from, to, rate], i) => {
  const x = from * 760 / 6200, width = (to - from) * 760 / 6200 - 3, height = rate * 3.8;
  return `<rect x="${x}" y="${214 - height}" width="${width}" height="${height}" fill="${i === 3 ? '#df4921' : '#1c1b18'}"/>
    <text x="${x + 12}" y="${214 - height + 30}" fill="#f7f5ef">${rate}%</text>${from ? `<text x="${x}" y="240" fill="currentColor">$${from.toLocaleString('en-US')}</text>` : ''}`;
}).join('');

// HostArmada's published example is in dollars per sale.
const slips = $('.slips');
let count = 10;
$('#engraving').innerHTML = Array.from({ length:32 }, (_, i) => `<ellipse rx="53" ry="19" transform="rotate(${i * 180 / 32})"/>`).join('');
$('#receipts').innerHTML = Array.from({ length:11 }, (_, i) =>
  `<g><rect x="-85" y="-121" width="170" height="242" fill="transparent"/>
    <g><use href="#slip"/><text x="-69" y="-83">${String(i + 1).padStart(2, '0')}</text><text class="price" text-anchor="middle"></text></g></g>`).join('');
function showSales() {
  const all = count === 11;
  slips.classList.toggle('eleven', all);
  $('#gain').textContent = all ? '$1,210' : '$800';
  $('#gain-note').textContent = all ? 'for 11 sales. The last one added $410.' : 'for 10 sales';
  $('#slip-toggle').textContent = all ? 'Back to 10 sales' : 'Add the 11th sale';
  slips.setAttribute('aria-label', $('#slip-toggle').textContent);
  document.querySelectorAll('#receipts > g').forEach((ticket, i) => {
    const offset = i - (count - 1) / 2;
    ticket.style.transform = `translate(${380 + 480 * offset / (count - 1)}px, ${155 + 2 * offset ** 2}px) rotate(${offset * 4}deg)`;
    ticket.querySelector('.price').textContent = i === 10 ? '$110' : all ? '+$30' : '$80';
  });
}
slips.onclick = $('#slip-toggle').onclick = () => { count = 21 - count; showSales(); };
showSales();

try { runs($('#runs'), await recorded(), ['bonus', 'missed', 'refund', 'waiting']); }
catch { $('#runs').textContent = 'The recorded agreements didn’t load. Refresh the page.'; }
