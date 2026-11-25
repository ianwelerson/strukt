export interface Line {
  sku: string;
  qty: number;
  price: number;
}

/** The cart total in cents. Promo codes take a percentage off before tax. */
export function total(lines: Line[], promoPercent = 0, taxRate = 0.2): number {
  const sub = lines.reduce((n, l) => n + l.qty * l.price, 0);
  const off = Math.round((sub * promoPercent) / 100);
  return Math.round((sub - off) * (1 + taxRate));
}
