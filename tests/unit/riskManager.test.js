const { createRiskManager } = require('../../trade/engines/riskManager');

describe('riskManager', () => {
  it('rejects oversized orders', () => {
    const risk = createRiskManager({ maxOrderQuote: 10 });
    const result = risk.canPlace({ side: 'buy', baseAmount: 2, price: 10 });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('max_order_quote');
  });

  it('blocks inventory from exceeding the cap', () => {
    const risk = createRiskManager({ maxInventoryBase: 5 });
    const result = risk.canPlace({
      side: 'buy',
      baseAmount: 3,
      price: 1,
      inventoryBase: 4,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('max_inventory');
  });

  it('halts after daily loss and recovers the next UTC day', () => {
    let now = Date.UTC(2026, 0, 1, 12);
    const risk = createRiskManager({
      maxDailyLossQuote: 5,
      now: () => now,
    });

    risk.recordPnl(-5);
    expect(risk.canPlace({ side: 'buy', baseAmount: 1, price: 1 }).ok).toBe(false);

    now = Date.UTC(2026, 0, 2, 1);
    const nextDay = risk.canPlace({ side: 'buy', baseAmount: 1, price: 1 });
    expect(nextDay.ok).toBe(true);
  });

  it('applies a cooldown after a reject', () => {
    let now = 1_000_000;
    const risk = createRiskManager({
      maxOrderQuote: 1,
      cooldownMs: 1000,
      now: () => now,
    });

    expect(risk.canPlace({ side: 'buy', baseAmount: 5, price: 1 }).ok).toBe(false);
    now += 100;
    expect(risk.canPlace({ side: 'buy', baseAmount: 0.1, price: 1 }).reason).toMatch(/cooldown/);
    now += 1000;
    expect(risk.canPlace({ side: 'buy', baseAmount: 0.1, price: 1 }).ok).toBe(true);
  });
});
