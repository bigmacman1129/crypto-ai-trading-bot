const { computeQuotes, sizeQuotes, shouldRequote } = require('../../trade/engines/quoteEngine');

describe('quoteEngine', () => {
  const base = {
    mid: 100,
    bestBid: 99.9,
    bestAsk: 100.1,
    sigma: 0,
    inventory: 0,
    maxInventory: 50,
    minSpreadPercent: 0.2,
    maxSpreadPercent: 2,
    tick: 0.01,
  };

  it('quotes inside the spread when flat', () => {
    const quotes = computeQuotes(base);
    expect(quotes.bid).toBeLessThan(quotes.ask);
    expect(quotes.bid).toBeLessThanOrEqual(base.bestAsk);
    expect(quotes.ask).toBeGreaterThanOrEqual(base.bestBid);
  });

  it('cheapens the ask when inventory is long', () => {
    const flat = computeQuotes(base);
    const long = computeQuotes({ ...base, inventory: 40 });
    expect(long.ask).toBeLessThan(flat.ask);
    expect(long.bid).toBeLessThan(flat.bid);
  });

  it('widens quotes when volatility rises', () => {
    const calm = computeQuotes(base);
    const wild = computeQuotes({ ...base, sigma: 0.02 });
    expect(wild.spreadPercent).toBeGreaterThan(calm.spreadPercent);
  });

  it('tilts size toward the bid when imbalance is positive', () => {
    const sizes = sizeQuotes({
      quoteBudget: 100,
      mid: 100,
      imbalance: 0.8,
      minBase: 0.1,
      maxBase: 5,
    });
    expect(sizes.bidBase).toBeGreaterThan(sizes.askBase);
  });

  it('requotes only after a meaningful move', () => {
    const current = { bid: 99.9, ask: 100.1, mid: 100 };
    expect(shouldRequote(current, { ...current, bid: 99.91 }, 0.2)).toBe(false);
    expect(shouldRequote(current, { ...current, bid: 99.5 }, 0.2)).toBe(true);
  });
});
