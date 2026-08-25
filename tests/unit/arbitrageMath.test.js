const {
  hop,
  findCrossExchangeOpportunities,
  findTriangularOpportunities,
} = require('../../trade/engines/arbitrageMath');

describe('arbitrageMath', () => {
  it('finds a net-positive cross-exchange spread after fees', () => {
    const opps = findCrossExchangeOpportunities([
      { venue: 'Azbit', pair: 'ADM/USDT', bid: 0.020, ask: 0.021, feePercent: 0.2 },
      { venue: 'NonKYC', pair: 'ADM/USDT', bid: 0.023, ask: 0.024, feePercent: 0.1 },
    ], { minNetEdgePercent: 0.3, maxNotionalQuote: 50 });

    expect(opps[0].buyVenue).toBe('Azbit');
    expect(opps[0].sellVenue).toBe('NonKYC');
    expect(opps[0].netEdgePercent).toBeGreaterThan(0.3);
    expect(opps[0].estimatedProfitQuote).toBeGreaterThan(0);
  });

  it('ignores same-venue and inverted books', () => {
    const opps = findCrossExchangeOpportunities([
      { venue: 'Azbit', pair: 'ADM/USDT', bid: 0.02, ask: 0.021, feePercent: 0.2 },
    ], { minNetEdgePercent: 0.01 });
    expect(opps).toEqual([]);
  });

  it('converts through inverse pairs', () => {
    const result = hop(100, 'USDT', 'BTC', {
      'BTC/USDT': { bid: 50000, ask: 50010 },
    }, 0);
    expect(result.side).toBe('buy');
    expect(result.amount).toBeCloseTo(100 / 50010);
  });

  it('detects a triangular cycle', () => {
    const rates = {
      'BTC/USDT': { bid: 50000, ask: 50010 },
      'ETH/BTC': { bid: 0.05, ask: 0.0501 },
      'ETH/USDT': { bid: 2520, ask: 2525 },
    };
    const opps = findTriangularOpportunities(rates, ['USDT', 'BTC', 'ETH'], {
      feePercent: 0,
      minNetEdgePercent: 0.2,
      startAmount: 1,
    });
    expect(opps.length).toBeGreaterThan(0);
    expect(opps[0].cycle).toContain('USDT');
    expect(opps[0].netEdgePercent).toBeGreaterThan(0.2);
  });
});
