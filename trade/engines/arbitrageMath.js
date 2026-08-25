/**
 * Cross-exchange and triangular arbitrage math. No I/O.
 * @module trade/engines/arbitrageMath
 */

/**
 * @typedef {{ venue: string, pair: string, bid: number, ask: number, feePercent?: number }} VenueQuote
 * @typedef {{ pair: string, bid: number, ask: number }} PairQuote
 */

function feeFactor(feePercent) {
  return Math.max(0, 1 - ((+feePercent || 0) / 100));
}

function feeBump(feePercent) {
  return 1 + ((+feePercent || 0) / 100);
}

/**
 * Buy on the cheap ask, sell on the rich bid. Fees are taker on both legs.
 * @param {VenueQuote[]} quotes
 * @param {{ minNetEdgePercent?: number, maxNotionalQuote?: number }} [options]
 * @return {object[]}
 */
function findCrossExchangeOpportunities(quotes, options = {}) {
  const minNetEdgePercent = options.minNetEdgePercent ?? 0.35;
  const maxNotionalQuote = options.maxNotionalQuote ?? Infinity;
  const byPair = {};

  (quotes || []).forEach((quote) => {
    if (!quote?.pair || !(quote.bid > 0) || !(quote.ask > 0) || quote.ask <= 0) return;
    if (quote.ask < quote.bid) return;
    const pair = quote.pair.toUpperCase();
    byPair[pair] = byPair[pair] || [];
    byPair[pair].push({
      ...quote,
      pair,
      feePercent: quote.feePercent ?? 0,
    });
  });

  const opportunities = [];

  Object.keys(byPair).forEach((pair) => {
    const venues = byPair[pair];
    venues.forEach((buyLeg) => {
      venues.forEach((sellLeg) => {
        if (buyLeg.venue === sellLeg.venue) return;

        const buyCost = buyLeg.ask * feeBump(buyLeg.feePercent);
        const sellProceeds = sellLeg.bid * feeFactor(sellLeg.feePercent);
        const netEdgePercent = ((sellProceeds - buyCost) / buyCost) * 100;
        if (netEdgePercent < minNetEdgePercent) return;

        const notional = Number.isFinite(maxNotionalQuote) ? maxNotionalQuote : buyLeg.ask;
        opportunities.push({
          type: 'cross-exchange',
          pair,
          buyVenue: buyLeg.venue,
          sellVenue: sellLeg.venue,
          buyAsk: buyLeg.ask,
          sellBid: sellLeg.bid,
          netEdgePercent,
          grossEdgePercent: ((sellLeg.bid - buyLeg.ask) / buyLeg.ask) * 100,
          notionalQuote: notional,
          estimatedProfitQuote: notional * (netEdgePercent / 100),
        });
      });
    });
  });

  return opportunities.sort((a, b) => b.netEdgePercent - a.netEdgePercent);
}

/**
 * Convert `amount` of fromCoin into toCoin using bid (sell base) or ask (buy base).
 * @param {number} amount
 * @param {string} fromCoin
 * @param {string} toCoin
 * @param {Record<string, PairQuote>} rates
 * @param {number} feePercent
 * @return {{ amount: number, pair: string, side: 'buy' | 'sell', price: number } | null}
 */
function hop(amount, fromCoin, toCoin, rates, feePercent) {
  const direct = `${fromCoin}/${toCoin}`;
  const inverse = `${toCoin}/${fromCoin}`;
  const fee = feeFactor(feePercent);

  if (isValidQuote(rates[direct]) && rates[direct].bid > 0) {
    return {
      amount: amount * rates[direct].bid * fee,
      pair: direct,
      side: 'sell',
      price: rates[direct].bid,
    };
  }

  if (isValidQuote(rates[inverse]) && rates[inverse].ask > 0) {
    return {
      amount: (amount / rates[inverse].ask) * fee,
      pair: inverse,
      side: 'buy',
      price: rates[inverse].ask,
    };
  }

  return null;
}

function isValidQuote(quote) {
  return quote && quote.bid > 0 && quote.ask > 0 && quote.ask >= quote.bid;
}

/**
 * @param {Record<string, PairQuote>} ratesByPair
 * @param {string[]} coins
 * @param {{ feePercent?: number, minNetEdgePercent?: number, startAmount?: number }} [options]
 * @return {object[]}
 */
function findTriangularOpportunities(ratesByPair, coins, options = {}) {
  const feePercent = options.feePercent ?? 0.2;
  const minNetEdgePercent = options.minNetEdgePercent ?? 0.35;
  const startAmount = options.startAmount ?? 1;
  const unique = [...new Set((coins || []).map((coin) => coin.toUpperCase()))];
  const opportunities = [];

  for (let i = 0; i < unique.length; i += 1) {
    for (let j = 0; j < unique.length; j += 1) {
      for (let k = 0; k < unique.length; k += 1) {
        if (i === j || j === k || i === k) continue;
        const a = unique[i];
        const b = unique[j];
        const c = unique[k];

        const hop1 = hop(startAmount, a, b, ratesByPair, feePercent);
        if (!hop1) continue;
        const hop2 = hop(hop1.amount, b, c, ratesByPair, feePercent);
        if (!hop2) continue;
        const hop3 = hop(hop2.amount, c, a, ratesByPair, feePercent);
        if (!hop3) continue;

        const netEdgePercent = ((hop3.amount - startAmount) / startAmount) * 100;
        if (netEdgePercent < minNetEdgePercent) continue;

        opportunities.push({
          type: 'triangular',
          cycle: `${a} -> ${b} -> ${c} -> ${a}`,
          startCoin: a,
          startAmount,
          endAmount: hop3.amount,
          netEdgePercent,
          hops: [hop1, hop2, hop3],
        });
      }
    }
  }

  return opportunities.sort((a, b) => b.netEdgePercent - a.netEdgePercent);
}

module.exports = {
  feeFactor,
  feeBump,
  hop,
  findCrossExchangeOpportunities,
  findTriangularOpportunities,
};
