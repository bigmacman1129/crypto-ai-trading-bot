/**
 * Inventory-aware quote engine (Avellaneda–Stoikov style, practical REST version).
 * @module trade/engines/quoteEngine
 */

/**
 * @param {object} input
 * @param {number} input.mid Fair / micro price
 * @param {number} input.bestBid
 * @param {number} input.bestAsk
 * @param {number} input.sigma Realized vol of log-returns (fraction)
 * @param {number} input.inventory Base inventory vs target (positive = long)
 * @param {number} input.maxInventory Inventory that maps to full skew
 * @param {number} input.minSpreadPercent Floor half-spread * 2 in percent of mid
 * @param {number} input.maxSpreadPercent Cap
 * @param {number} [input.gamma=0.15] Inventory aversion
 * @param {number} [input.tick=0]
 * @return {{ bid: number, ask: number, reservationPrice: number, halfSpread: number, inventorySkew: number, reason?: string } | null}
 */
function computeQuotes(input) {
  const mid = +input.mid;
  const bestBid = +input.bestBid;
  const bestAsk = +input.bestAsk;
  const sigma = Math.max(0, +input.sigma || 0);
  const inventory = +input.inventory || 0;
  const maxInventory = Math.max(+input.maxInventory || 0, 1e-12);
  const minSpreadPercent = Math.max(+input.minSpreadPercent || 0, 0);
  const maxSpreadPercent = Math.max(+input.maxSpreadPercent || minSpreadPercent, minSpreadPercent);
  const gamma = input.gamma ?? 0.15;
  const tick = Math.max(+input.tick || 0, mid * 1e-8);

  if (!(mid > 0) || !(bestBid > 0) || !(bestAsk > 0) || bestAsk <= bestBid) {
    return null;
  }

  const invNorm = Math.max(-1, Math.min(1, inventory / maxInventory));
  const reservationPrice = mid * (1 - (gamma * invNorm * Math.max(sigma, 0.0001)));

  const volHalf = mid * sigma;
  const minHalf = mid * (minSpreadPercent / 100) / 2;
  const maxHalf = mid * (maxSpreadPercent / 100) / 2;
  const halfSpread = Math.min(maxHalf, Math.max(minHalf, volHalf));
  const inventorySkew = invNorm * halfSpread * 0.85;

  let bid = reservationPrice - halfSpread - inventorySkew;
  let ask = reservationPrice + halfSpread - inventorySkew;

  // Maker constraint: never cross the live spread.
  bid = Math.min(bid, bestAsk - tick);
  ask = Math.max(ask, bestBid + tick);

  if (!(bid > 0) || !(ask > bid)) {
    return null;
  }

  return {
    bid,
    ask,
    reservationPrice,
    halfSpread,
    inventorySkew,
    invNorm,
    spreadPercent: ((ask - bid) / mid) * 100,
  };
}

/**
 * Quote size from a quote budget and optional imbalance tilt.
 * @param {object} input
 * @return {{ bidBase: number, askBase: number }}
 */
function sizeQuotes(input) {
  const quoteBudget = Math.max(+input.quoteBudget || 0, 0);
  const mid = Math.max(+input.mid || 0, 1e-12);
  const imbalance = Math.max(-1, Math.min(1, +input.imbalance || 0));
  const minBase = Math.max(+input.minBase || 0, 0);
  const maxBase = Math.max(+input.maxBase || minBase, minBase);

  const baseBudget = quoteBudget > 0 ? quoteBudget / mid : maxBase;
  const tilt = imbalance * 0.25;
  let bidBase = baseBudget * (1 + tilt);
  let askBase = baseBudget * (1 - tilt);

  bidBase = clamp(bidBase, minBase, maxBase);
  askBase = clamp(askBase, minBase, maxBase);

  return { bidBase, askBase };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Requote when mid moved enough or inventory flipped.
 * @param {object} current
 * @param {object} next
 * @param {number} thresholdPercent
 * @return {boolean}
 */
function shouldRequote(current, next, thresholdPercent = 0.05) {
  if (!current || !next) return true;
  const mid = next.mid || current.mid;
  if (!(mid > 0)) return true;
  const bidMove = Math.abs(next.bid - current.bid) / mid * 100;
  const askMove = Math.abs(next.ask - current.ask) / mid * 100;
  return bidMove >= thresholdPercent || askMove >= thresholdPercent;
}

module.exports = {
  computeQuotes,
  sizeQuotes,
  shouldRequote,
};
