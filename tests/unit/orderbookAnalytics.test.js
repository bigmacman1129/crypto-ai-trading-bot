const {
  normalizeBook,
  topOfBook,
  microprice,
  imbalance,
  detectWalls,
  detectGaps,
  detectSweep,
  realizedVolatility,
  analyzeBook,
} = require('../../trade/engines/orderbookAnalytics');

const book = {
  bids: [
    { price: 100, amount: 5 },
    { price: 99.5, amount: 2 },
    { price: 90, amount: 20 },
  ],
  asks: [
    { price: 100.2, amount: 1 },
    { price: 100.4, amount: 1 },
    { price: 108, amount: 4 },
  ],
};

describe('orderbookAnalytics', () => {
  it('normalizes and sorts the book', () => {
    const normalized = normalizeBook({
      bids: [[99, 1], [100, 2]],
      asks: [{ price: 101, amount: 3 }, { price: 100.5, qty: 1 }],
    });
    expect(normalized.bids[0].price).toBe(100);
    expect(normalized.asks[0].price).toBe(100.5);
  });

  it('computes top of book and microprice', () => {
    const top = topOfBook(normalizeBook(book));
    expect(top.mid).toBeCloseTo(100.1);
    expect(top.spreadPercent).toBeGreaterThan(0);
    const micro = microprice(normalizeBook(book));
    expect(micro).toBeGreaterThan(top.bid);
    expect(micro).toBeLessThan(top.ask);
  });

  it('detects bid pressure as positive imbalance', () => {
    const value = imbalance(normalizeBook(book), 2);
    expect(value).toBeGreaterThan(0);
  });

  it('flags walls and gaps', () => {
    const normalized = normalizeBook(book);
    const walls = detectWalls(normalized, 40, 3);
    expect(walls.some((wall) => wall.side === 'bid' && wall.price === 90)).toBe(true);
    const gaps = detectGaps(normalized, 5, 3);
    expect(gaps.some((gap) => gap.side === 'ask')).toBe(true);
  });

  it('detects a bid wall sweep when price trades through', () => {
    const sweep = detectSweep([{ side: 'bid', price: 100 }], 99.4);
    expect(sweep.swept).toBe(true);
  });

  it('estimates realized volatility from mids', () => {
    expect(realizedVolatility([100, 100, 100])).toBe(0);
    expect(realizedVolatility([100, 102, 98, 101])).toBeGreaterThan(0);
  });

  it('returns a full analysis snapshot', () => {
    const snapshot = analyzeBook(book);
    expect(snapshot.microprice).toBeGreaterThan(0);
    expect(snapshot.walls.length).toBeGreaterThan(0);
  });
});
