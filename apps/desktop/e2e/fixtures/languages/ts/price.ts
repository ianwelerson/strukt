export interface Price {
  amount: number;
  currency: string;
}
export function total(p: Price): number {
  return p.amount;
}
