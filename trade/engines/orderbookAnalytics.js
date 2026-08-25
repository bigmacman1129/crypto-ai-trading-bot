/**
 * Pure order-book microstructure helpers used by smart quoting, signals, and tests.
 * @module trade/engines/orderbookAnalytics
 */

/**
 * @typedef {{ price: number, amount: number }} BookLevel
 * @typedef {{ bids: BookLevel[], asks: BookLevel[] }} OrderBook
 */

/**
 * @param {any} book
 * @return {OrderBook}
 */
function normalizeBook(book) {
  const toLevel = (level) => {
    if (Array.isArray(level)) {
      return { price: +level[0], amount: +level[1] };
    }
    return {
      price: +(level?.price),
      amount: +(level?.amount ?? level?.qty ?? level?.quantity ?? 0),
    };
  };

  const bids = (book?.bids || [])
      .map(toLevel)
      .filter((level) => level.price > 0 && level.amount > 0)
      .sort((a, b) => b.price - a.price);

  const asks = (book?.asks || [])
      .map(toLevel)
      .filter((level) => level.price > 0 && level.amount > 0)
      .sort((a, b) => a.price - b.price);

  return { bids, asks };
}

/**
 * @param {OrderBook} book
 * @return {{ bid: number, ask: number, mid: number, spread: number, spreadPercent: number } | null}
 */
function topOfBook(book) {
  const bid = book.bids[0];
  const ask = book.asks[0];
  if (!bid || !ask || ask.price <= bid.price) return null;

  const mid = (bid.price + ask.price) / 2;
  const spread = ask.price - bid.price;
  return {
    bid: bid.price,
    ask: ask.price,
    mid,
    spread,
    spreadPercent: (spread / mid) * 100,
  };
}

/**
 * Volume-weighted microprice; leans toward the thicker side of the touch.
 * @param {OrderBook} book
 * @return {number | null}
 */
function microprice(book) {
  const bid = book.bids[0];
  const ask = book.asks[0];
  if (!bid || !ask) return null;

  const denom = bid.amount + ask.amount;
  if (denom <= 0) return null;
  return ((ask.price * bid.amount) + (bid.price * ask.amount)) / denom;
}

/**
 * @param {BookLevel[]} levels
 * @param {number} depth
 * @return {number}
 */
function depthAmount(levels, depth) {
  return levels.slice(0, depth).reduce((sum, level) => sum + level.amount, 0);
}

/**
 * Signed imbalance in [-1, 1]. Positive = bids dominate (buy pressure).
 * @param {OrderBook} book
 * @param {number} [levels=5]
 * @return {number | null}
 */
function imbalance(book, levels = 5) {
  const bidVol = depthAmount(book.bids, levels);
  const askVol = depthAmount(book.asks, levels);
  const denom = bidVol + askVol;
  if (denom <= 0) return null;
  return (bidVol - askVol) / denom;
}

/**
 * @param {OrderBook} book
 * @param {number} [sharePercent=18]
 * @param {number} [levels=12]
 * @return {{ side: 'bid' | 'ask', price: number, amount: number, sharePercent: number }[]}
 */
function detectWalls(book, sharePercent = 18, levels = 12) {
  const walls = [];

  const scan = (side, rows) => {
    const total = depthAmount(rows, levels);
    if (total <= 0) return;
    rows.slice(0, levels).forEach((level) => {
      const share = (level.amount / total) * 100;
      if (share >= sharePercent) {
        walls.push({
          side,
          price: level.price,
          amount: level.amount,
          sharePercent: share,
        });
      }
    });
  };

  scan('bid', book.bids);
  scan('ask', book.asks);
  return walls;
}

/**
 * Thin spots in the visible book (vacuum / gap).
 * @param {OrderBook} book
 * @param {number} [gapPercent=0.4]
 * @param {number} [levels=10]
 * @return {{ side: 'bid' | 'ask', from: number, to: number, gapPercent: number }[]}
 */
function detectGaps(book, gapPercent = 0.4, levels = 10) {
  const gaps = [];

  const scan = (side, rows, direction) => {
    const slice = rows.slice(0, levels);
    for (let i = 1; i < slice.length; i += 1) {
      const prev = slice[i - 1].price;
      const next = slice[i].price;
      const mid = (prev + next) / 2;
      if (mid <= 0) continue;
      const jump = Math.abs(next - prev) / mid * 100;
      if (jump >= gapPercent) {
        gaps.push({
          side,
          from: prev,
          to: next,
          gapPercent: jump,
          direction,
        });
      }
    }
  };

  scan('bid', book.bids, 'down');
  scan('ask', book.asks, 'up');
  return gaps;
}

/**
 * True when last price (or new mid) traded through a previous wall.
 * @param {{ side: 'bid' | 'ask', price: number }[]} previousWalls
 * @param {number} lastPrice
 * @return {{ swept: boolean, wall: object | null }}
 */
function detectSweep(previousWalls, lastPrice) {
  if (!previousWalls?.length || !lastPrice) {
    return { swept: false, wall: null };
  }

  const wall = previousWalls.find((item) => {
    if (item.side === 'bid') return lastPrice < item.price;
    return lastPrice > item.price;
  });

  return { swept: Boolean(wall), wall: wall || null };
}

/**
 * Sample standard deviation of returns from a mid-price series.
 * @param {number[]} mids
 * @return {number}
 */
function realizedVolatility(mids) {
  if (!mids || mids.length < 3) return 0;

  const returns = [];
  for (let i = 1; i < mids.length; i += 1) {
    if (mids[i - 1] > 0 && mids[i] > 0) {
      returns.push(Math.log(mids[i] / mids[i - 1]));
    }
  }
  if (returns.length < 2) return 0;

  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / (returns.length - 1);
  return Math.sqrt(Math.max(variance, 0));
}

/**
 * Snapshot used by signal and quote engines.
 * @param {any} rawBook
 * @param {object} [options]
 * @return {object | null}
 */
function analyzeBook(rawBook, options = {}) {
  const book = normalizeBook(rawBook);
  const top = topOfBook(book);
  if (!top) return null;

  const levels = options.levels ?? 5;
  return {
    book,
    ...top,
    microprice: microprice(book) ?? top.mid,
    imbalance: imbalance(book, levels),
    bidDepth: depthAmount(book.bids, levels),
    askDepth: depthAmount(book.asks, levels),
    walls: detectWalls(book, options.wallSharePercent ?? 18),
    gaps: detectGaps(book, options.gapPercent ?? 0.4),
  };
}

module.exports = {
  normalizeBook,
  topOfBook,
  microprice,
  depthAmount,
  imbalance,
  detectWalls,
  detectGaps,
  detectSweep,
  realizedVolatility,
  analyzeBook,
};
