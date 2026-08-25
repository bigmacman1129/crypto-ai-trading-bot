/**
 * Hard risk limits for smart quoting and live arbitrage.
 * @module trade/engines/riskManager
 */

function startOfUtcDay(nowMs) {
  const date = new Date(nowMs);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/**
 * @param {object} [options]
 */
function createRiskManager(options = {}) {
  const settings = {
    maxInventoryBase: options.maxInventoryBase ?? 0,
    maxDailyLossQuote: options.maxDailyLossQuote ?? 0,
    maxOrderQuote: options.maxOrderQuote ?? 0,
    maxNotionalQuote: options.maxNotionalQuote ?? 0,
    cooldownMs: options.cooldownMs ?? 15_000,
    now: options.now || (() => Date.now()),
  };

  const state = {
    halted: false,
    haltReason: '',
    dailyLossQuote: 0,
    dailyPnlQuote: 0,
    dayStartMs: startOfUtcDay(settings.now()),
    lastRejectAt: 0,
    lastRejectReason: '',
    openNotionalQuote: 0,
  };

  function rollDay() {
    const now = settings.now();
    const dayStart = startOfUtcDay(now);
    if (dayStart !== state.dayStartMs) {
      state.dayStartMs = dayStart;
      state.dailyLossQuote = 0;
      state.dailyPnlQuote = 0;
      if (state.haltReason === 'daily_loss_limit') {
        state.halted = false;
        state.haltReason = '';
      }
    }
  }

  function reject(reason) {
    state.lastRejectAt = settings.now();
    state.lastRejectReason = reason;
    return { ok: false, reason };
  }

  function canPlace(order) {
    rollDay();
    const now = settings.now();

    if (state.halted) {
      return reject(state.haltReason || 'halted');
    }

    if (state.lastRejectAt && (now - state.lastRejectAt) < settings.cooldownMs) {
      return reject(`cooldown (${state.lastRejectReason})`);
    }

    if (settings.maxDailyLossQuote > 0 && state.dailyLossQuote >= settings.maxDailyLossQuote) {
      return reject('daily_loss_limit');
    }

    const price = +order.price || 0;
    const baseAmount = +order.baseAmount || 0;
    const quoteNotional = +order.quoteNotional || (price * baseAmount);

    if (!(quoteNotional > 0) || !(baseAmount > 0)) {
      return reject('invalid_size');
    }

    if (settings.maxOrderQuote > 0 && quoteNotional > settings.maxOrderQuote) {
      return reject('max_order_quote');
    }

    if (settings.maxNotionalQuote > 0 && (state.openNotionalQuote + quoteNotional) > settings.maxNotionalQuote) {
      return reject('max_open_notional');
    }

    const inventory = +order.inventoryBase || 0;
    if (settings.maxInventoryBase > 0) {
      const nextInventory = order.side === 'buy' ?
        inventory + baseAmount :
        inventory - baseAmount;
      if (Math.abs(nextInventory) > settings.maxInventoryBase) {
        return reject('max_inventory');
      }
    }

    return { ok: true, quoteNotional };
  }

  function registerOpen(quoteNotional) {
    state.openNotionalQuote += Math.max(+quoteNotional || 0, 0);
  }

  function registerClose(quoteNotional) {
    state.openNotionalQuote = Math.max(0, state.openNotionalQuote - Math.max(+quoteNotional || 0, 0));
  }

  function recordPnl(deltaQuote) {
    rollDay();
    const delta = +deltaQuote || 0;
    state.dailyPnlQuote += delta;
    if (delta < 0) {
      state.dailyLossQuote += Math.abs(delta);
    }
    if (settings.maxDailyLossQuote > 0 && state.dailyLossQuote >= settings.maxDailyLossQuote) {
      state.halted = true;
      state.haltReason = 'daily_loss_limit';
    }
  }

  function halt(reason = 'manual') {
    state.halted = true;
    state.haltReason = reason;
  }

  function resume() {
    state.halted = false;
    state.haltReason = '';
    state.lastRejectAt = 0;
  }

  function snapshot() {
    rollDay();
    return {
      ...state,
      limits: { ...settings, now: undefined },
    };
  }

  function configure(next) {
    Object.assign(settings, next);
  }

  return {
    canPlace,
    registerOpen,
    registerClose,
    recordPnl,
    halt,
    resume,
    snapshot,
    configure,
  };
}

module.exports = {
  createRiskManager,
  startOfUtcDay,
};
