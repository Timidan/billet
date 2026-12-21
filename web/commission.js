// All inputs are integer stroops. Keep enough in the treasury to reach the
// target without clawing back a payment, even if the next sale hits it exactly.
// Custom rates are for offline reviews. The Soroban agreement uses the defaults.
export function allocation(volume, target, expired = false, baseBps = 1000n, bonusBps = 2000n) {
  const reached = volume >= target;
  const partner = volume * (reached ? bonusBps : baseBps) / 10000n;
  const ceiling = target - target * bonusBps / 10000n;
  const publisher = !expired && !reached && volume - partner > ceiling ? ceiling : volume - partner;
  return { publisher, partner, reserve: volume - publisher - partner };
}

// Round the cumulative entitlement, just as the contract does. The sale that
// crosses the target includes the increase on earlier sales in this period.
export function partnerStatement(sales, { target, base, bonus, paid }) {
  let volume = 0n, earned = 0n, excluded = 0n, increase = 0n, reserve = 0n;
  const rows = sales.map(sale => {
    const previous = earned;
    if (sale.status === 'approved') {
      if (volume < target && volume + sale.amount >= target) increase = volume * bonus / 10000n - earned;
      volume += sale.amount;
      const split = allocation(volume, target, false, base, bonus);
      earned = split.partner;
      reserve = split.reserve;
    } else excluded += sale.amount;
    return { ...sale, volume, commission: earned - previous };
  });
  const rate = volume >= target ? bonus : base;
  return { rows, volume, excluded, earned, rate, increase, reserve, due: earned - paid };
}
