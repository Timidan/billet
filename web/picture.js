import { createRail } from './rail.js';
import { escape, money } from './common.js';

export const unit = 10_000_000n;
export const fmt = value => (value < 0n ? '−' : '') + money(value < 0n ? -value : value).replace(/\.00$/, '');
export const percent = bps => Number(bps) / 100 + '%';
export const units = text => {
  // Many people write 49.50 as 49,50, so commas may only group thousands.
  const [, whole, fraction = ''] = /^(\d{1,9}|\d{1,3}(?:,\d{3}){1,2})(?:\.(\d{1,7}))?$/.exec(text.trim()) ?? [];
  return whole ? BigInt(whole.replaceAll(',', '') + fraction.padEnd(7, '0')) : null;
};
export const still = matchMedia('(prefers-reduced-motion: reduce)');
export const you = { seller:'You', partner:'Your partner' };
const share = (part, whole) => Math.max(0, Math.min(100, Number(part * 1000000n / whole) / 10000));

// Sales so far against the furthest target: what the seller has, what is set aside, what the partner has.
export function picture(root, { names = you, label, slide } = {}) {
  root.innerHTML = `<div class="instrument"><canvas class="rail" aria-hidden="true"></canvas>
      <div class="bar" aria-hidden="true"><span class="pub"></span><span class="hold"></span><span class="dist"></span></div>
      ${slide ? `<input type="range" min="0" max="1000" aria-label="Sales so far">` : ''}</div>
    <ol class="marks"></ol>
    <dl class="accounting">
      <div><dt><i class="pub"></i>${escape(names.seller)}</dt><dd><span></span> USDC</dd></div>
      <div><dt><i class="hold"></i>Set aside</dt><dd><span></span> USDC</dd></div>
      <div><dt><i class="dist"></i>${escape(names.partner)}</dt><dd><span></span> USDC</dd></div>
    </dl>`;
  const slider = root.querySelector('input');
  const paint = createRail(root.querySelector('canvas'), slider ?? root.querySelector('canvas'));
  const bars = root.querySelectorAll('.bar span'), figures = root.querySelectorAll('dd span');
  const marks = root.querySelector('.marks');
  let goal = unit, shown, timer, frame;
  if (slider) slider.oninput = () => slide(goal * BigInt(slider.value) / 1000n / unit * unit);

  function count(from, to) {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    const write = values => values.forEach((value, i) => { figures[i].textContent = fmt(value); });
    if (!from || still.matches) return write(to);
    const start = performance.now();
    const step = now => {
      const t = Math.max(0, Math.min(1, (now - start) / 550)), ease = BigInt(Math.round((1 - (1 - t) ** 3) * 1000));
      write(to.map((value, i) => t === 1 ? value : from[i] + (value - from[i]) * ease / 1000n / unit * unit));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    // Background tabs pause animation. The amounts must still be right.
    timer = setTimeout(() => write(to), 700);
  }

  // `play` sweeps the sheets and counts the amounts, for changes that move money.
  return (status, levels, play = false) => {
    const { sales, seller_total, held, partner_total } = status;
    const last = levels.at(-1).min;
    goal = last > sales ? last : sales || 1000n * unit;
    // After refunds the partner can be ahead of sales. Never draw more than was sold.
    const partner = partner_total > sales ? sales : partner_total;
    const seller = sales - held - partner > 0n ? sales - held - partner : 0n;
    [seller, held, partner].forEach((part, i) => { bars[i].style.flexBasis = share(part, goal) + '%'; });
    paint(share(sales, goal), share(seller, goal), share(held, goal), play ? {} : shown?.key, 100);
    let edge = -100;
    marks.replaceChildren(...levels.slice(1).toReversed().map(({ min, bps }) => {
      const mark = document.createElement('li');
      mark.textContent = `${percent(bps)} from ${fmt(min)}`;
      mark.className = sales >= min ? 'reached' : '';
      mark.style.left = share(min, goal) + '%';
      return mark;
    }));
    // Drop a label that would run into the next target's.
    edge = Infinity;
    for (const mark of marks.children) {
      const { left, right } = mark.getBoundingClientRect();
      if (right > edge - 6 || left < root.getBoundingClientRect().left - 1) {
        mark.textContent = mark.textContent.split(' ')[0];
        mark.hidden = mark.getBoundingClientRect().right > edge - 6;
      }
      if (!mark.hidden) edge = mark.getBoundingClientRect().left;
    }
    const totals = [seller_total, held, partner_total];
    count(play && shown?.totals, totals);
    shown = { totals, key:play ? null : shown?.key };
    if (slider) {
      slider.value = String(share(sales, goal) * 10);
      slider.setAttribute('aria-valuetext', `${fmt(sales)} USDC sold. ${names.seller} ${fmt(seller_total)}, set aside ${fmt(held)}, ${names.partner} ${fmt(partner_total)}.`);
    }
  };
}

// A flat strip of the same three shares, for lists.
export function strip({ sales, seller_total, held, partner_total }, goal = sales) {
  const parts = [seller_total, held, partner_total > sales ? sales : partner_total].map(part => share(part > 0n ? part : 0n, goal || 1n));
  const fills = ['var(--ink)', 'url(#hatched)', 'var(--red)'];
  let x = 0;
  return `<svg aria-hidden="true"><defs><pattern id="hatched" width="5" height="14" patternUnits="userSpaceOnUse" patternTransform="skewX(-25)"><rect width="1.6" height="14" fill="#484641"/></pattern></defs>
    ${parts.map((width, i) => { const rect = `<rect x="${x}%" width="${width}%" height="100%" fill="${fills[i]}"/>`; x += width; return rect; }).join('')}</svg>`;
}

export function termsText([base, ...targets], partner) {
  const rises = new Intl.ListFormat('en').format(targets.map(({ min, bps }) => `${percent(bps)} at ${fmt(min)}`));
  return `${partner} ${partner === 'You' ? 'earn' : 'earns'} ${percent(base.bps)} on every sale${rises && `, rising to ${rises} USDC. The rate reached covers earlier sales too`}.`;
}
export const titleOf = ([base, ...targets]) => percent(base.bps) + (targets.length ? `, then ${targets.map(l => percent(l.bps)).join(', ')} from ${targets.map(l => fmt(l.min)).join(', ')} USDC` : ' on every sale');

export const explorer = (type, id) => `https://stellar.expert/explorer/testnet/${type}/${id}`;
export const tx = (hash, text = 'Transaction') => hash ? `<a class="tx" href="${explorer('tx', hash)}" target="_blank" rel="noopener">${text}</a>` : '';
export const when = seconds => new Date(seconds * 1000).toLocaleString(undefined, { dateStyle:'medium', timeStyle:'short' });
// Whole numbers travel as strings in recorded.json.
export const recorded = async () => JSON.parse(await (await fetch('recorded.json')).text(),
  (key, value) => typeof value === 'string' && /^-?\d+$/.test(value) ? BigInt(value) : value);
export const examples = {
  bonus:['The last 10 USDC sale paid 101', '990 sold, then a sale of 10 reached the target and paid the partner’s whole bonus.'],
  missed:['A missed deadline sent 91 back', 'The target wasn’t reached. The money set aside went to the seller.'],
  refund:['A refund after the bonus was paid', 'The partner kept their commission. The next sales made it up before paying more.'],
  card:['A sale paid by card', 'The seller paid it in. Their share came straight back in the same transaction.'],
  levels:['Four rates based on Pixomi AI’s', 'Six test sales, up to 5,000 USDC. Pixomi AI has no part in Billet.'],
  waiting:['A payout that waited', 'The partner’s wallet couldn’t receive USDC yet. They claimed the money later.'],
};
export function runs(root, { deals }, names) {
  root.innerHTML = deals.filter(d => names.includes(d.name)).map(({ name, steps }) => {
    const { hash, status } = steps.at(-1);
    return `<div><div><a href="agreement.html?example=${name}">${examples[name][0]}</a><p>${examples[name][1]}</p></div>${strip(status)}${tx(hash)}</div>`;
  }).join('');
}
