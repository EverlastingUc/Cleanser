export function receipt(prices: number[]) {
  const total = prices.reduce((sum, price) => sum + price, 0);
  return { total: total };
}
