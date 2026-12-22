// The contract's money rule in integer units. A level is { min, bps }: from
// `min` in net sales, every sale earns `bps`. Totals use the contract's names.
export const none = { sales:0n, seller_total:0n, partner_total:0n, held:0n };
export const levelAt = (levels, sales) => levels.findLast(l => sales >= l.min) ?? levels[0];
export const nextLevel = (levels, sales) => levels.find(l => l.min > sales);
const commission = (volume, bps) => volume * BigInt(bps) / 10000n;
const most = (a, b) => a > b ? a : b;
const withHeld = s => ({ ...s, held:s.sales - s.seller_total - s.partner_total });

// The partner's total never falls. The seller stops at the most they could keep
// if the next sale landed exactly on any target still ahead.
export function sell(levels, before, amount) {
  const sales = before.sales + amount;
  const partner_total = most(before.partner_total, commission(sales, levelAt(levels, sales).bps));
  let seller_total = sales - partner_total;
  for (const { min, bps } of levels.filter(l => l.min > sales)) {
    const most_kept = min - most(before.partner_total, commission(min, bps));
    if (most_kept < seller_total) seller_total = most_kept;
  }
  return withHeld({ sales, seller_total, partner_total });
}

// The buyer is paid back from the seller's own wallet. Commission already paid stays paid.
export const refund = (before, amount) => withHeld({ ...before,
  sales:before.sales - amount, seller_total:before.seller_total - amount });

export const close = before => ({ ...before, seller_total:before.seller_total + before.held, held:0n });

// Round the cumulative total, just as the contract does. The sale that crosses
// the target includes the increase on earlier sales in this period.
export function partnerStatement(sales, { target, base, bonus, paid }) {
  const levels = [{ min:0n, bps:base }, { min:target, bps:bonus }];
  let total = none, excluded = 0n, increase = 0n;
  const rows = sales.map(sale => {
    const before = total;
    if (sale.status === 'approved') {
      total = sell(levels, before, sale.amount);
      if (before.sales < target && total.sales >= target) increase = commission(before.sales, bonus) - before.partner_total;
    } else excluded += sale.amount;
    return { ...sale, volume:total.sales, commission:total.partner_total - before.partner_total };
  });
  return { rows, volume:total.sales, excluded, earned:total.partner_total, rate:levelAt(levels, total.sales).bps,
    increase, reserve:total.held, due:total.partner_total - paid };
}
