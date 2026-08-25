/**
 * Inventory-aware two-sided quoting on the home exchange.
 * Independent of wash-volume market-making. Enable with /enable smart or /start mm smart.
 * @module trade/mm_smart_quoter
 */

const utils = require('../helpers/utils');
const config = require('../modules/configReader');
const log = require('../helpers/log');
const tradeParams = require('./settings/tradeParams_' + config.exchange);
const db = require('../modules/DB');
const orderCollector = require('./orderCollector');
const orderUtils = require('./orderUtils');
const analytics = require('./engines/orderbookAnalytics');
const quoteEngine = require('./engines/quoteEngine');
const runtimeState = require('./engines/runtimeState');
const risk = require('./engines/botRisk');

const traderapi = require('./trader_' + config.exchange)(
    config.apikey,
    config.apisecret,
    config.apipassword,
    log,
    undefined,
    undefined,
    config.exchange_socket,
    config.exchange_socket_pull,
);

const INTERVAL_MIN = 3000;
const INTERVAL_MAX = 7000;
const midHistory = [];
let isPreviousIterationFinished = true;
let lastQuotes = null;

const formattedPair = orderUtils.parseMarket(config.defaultPair);
const pair = formattedPair.pair;
const coin1 = formattedPair.coin1;
const coin2 = formattedPair.coin2;

function smartConfig() {
  const cfg = config.smartMm || {};
  return {
    minSpreadPercent: tradeParams.mm_smartMinSpreadPercent || cfg.minSpreadPercent || 0.15,
    maxSpreadPercent: cfg.maxSpreadPercent || 2.5,
    volatilityLookback: cfg.volatilityLookback || 40,
    inventorySkew: cfg.inventorySkew || 0.6,
    requoteThresholdPercent: cfg.requoteThresholdPercent || 0.08,
    levels: cfg.levels || 5,
    intervalMs: cfg.intervalMs || 0,
    gamma: cfg.gamma || 0.15,
  };
}

function isSmartEnabled() {
  return Boolean(tradeParams.mm_isSmartActive) || tradeParams.mm_Policy === 'smart';
}

module.exports = {
  readableModuleName: 'Smart quoter',

  run() {
    this.iteration();
  },

  async iteration() {
    const cfg = smartConfig();
    const interval = cfg.intervalMs || utils.randomValue(INTERVAL_MIN, INTERVAL_MAX);
    if (isSmartEnabled()) {
      if (isPreviousIterationFinished) {
        isPreviousIterationFinished = false;
        await this.refreshQuotes();
        isPreviousIterationFinished = true;
      } else {
        log.warn(`Smart quoter: Postponing iteration for ${interval} ms. Previous iteration is in progress.`);
      }
      setTimeout(() => {
        this.iteration();
      }, interval);
    } else {
      runtimeState.setSmart({ active: false });
      setTimeout(() => {
        this.iteration();
      }, 3000);
    }
  },

  async refreshQuotes() {
    try {
      const cfg = smartConfig();
      const orderBook = await orderUtils.getOrderBookCached(pair, utils.getModuleName(module.id), true);
      const snapshot = analytics.analyzeBook(orderBook, { levels: cfg.levels });
      if (!snapshot) {
        log.log(`Smart quoter: Empty or crossed book on ${pair}. Skipping.`);
        return;
      }

      midHistory.push(snapshot.microprice);
      if (midHistory.length > cfg.volatilityLookback) midHistory.shift();
      const sigma = analytics.realizedVolatility(midHistory);

      const balances = await orderUtils.getBalancesCached(false, 'SmartQuoter');
      if (!balances) {
        log.warn('Smart quoter: Unable to read balances.');
        return;
      }

      const b = utils.balanceHelper(balances, formattedPair);
      const navBase = b.total1 + (b.total2 / snapshot.mid);
      const targetBase = navBase / 2;
      const inventory = b.total1 - targetBase;
      const maxInventory = config.risk?.maxInventoryBase || Math.max(tradeParams.mm_maxAmount * 8, targetBase * 0.5, 1);

      const tick = utils.getPrecision(formattedPair.coin2Decimals);
      const quotes = quoteEngine.computeQuotes({
        mid: snapshot.microprice,
        bestBid: snapshot.bid,
        bestAsk: snapshot.ask,
        sigma,
        inventory,
        maxInventory,
        minSpreadPercent: cfg.minSpreadPercent,
        maxSpreadPercent: cfg.maxSpreadPercent,
        gamma: cfg.gamma * cfg.inventorySkew,
        tick,
      });

      if (!quotes) {
        log.log('Smart quoter: No valid quotes from current book.');
        return;
      }

      const minBase = tradeParams.mm_minAmount || 0;
      const maxBase = tradeParams.mm_maxAmount || minBase;
      const quoteBudget = tradeParams.mm_smartOrderQuote || (maxBase * snapshot.mid);
      const sizes = quoteEngine.sizeQuotes({
        quoteBudget,
        mid: snapshot.mid,
        imbalance: snapshot.imbalance,
        minBase,
        maxBase,
      });

      runtimeState.setSmart({
        active: true,
        lastQuotes: {
          pair,
          ...quotes,
          ...sizes,
          inventory,
          sigma,
          mid: snapshot.microprice,
        },
        lastError: '',
      });

      if (!quoteEngine.shouldRequote(lastQuotes, { ...quotes, mid: snapshot.mid }, cfg.requoteThresholdPercent) && lastQuotes) {
        log.log('Smart quoter: Quotes still in band, keeping resting orders.');
        return;
      }

      await this.replaceQuotes(quotes, sizes, inventory);
      lastQuotes = { ...quotes, mid: snapshot.mid };
    } catch (e) {
      runtimeState.setSmart({ lastError: String(e) });
      log.error(`Error in refreshQuotes() of ${utils.getModuleName(module.id)} module: ${e}`);
    }
  },

  async replaceQuotes(quotes, sizes, inventory) {
    const { ordersDb } = db;
    const open = await ordersDb.find({
      isProcessed: false,
      purpose: 'sq',
      pair,
      exchange: config.exchange,
    });

    for (const order of open) {
      await orderCollector.clearOrderById(
          order,
          order.pair,
          order.type,
          this.readableModuleName,
          'Requoting smart orders',
          { isRequoted: true },
          traderapi,
      );
    }

    await this.placeSide('buy', quotes.bid, sizes.bidBase, inventory);
    await this.placeSide('sell', quotes.ask, sizes.askBase, inventory);
  },

  async placeSide(type, price, coin1Amount, inventory) {
    const coin2Amount = coin1Amount * price;
    const check = risk.canPlace({
      side: type,
      baseAmount: coin1Amount,
      price,
      inventoryBase: inventory,
      quoteNotional: coin2Amount,
    });

    if (!check.ok) {
      log.log(`Smart quoter: Skip ${type} quote (${check.reason}).`);
      return;
    }

    const funded = await orderUtils.isEnoughCoins(
        type, pair, coin1Amount, coin2Amount, 'sq', '', this.readableModuleName, traderapi);
    if (!funded.result) {
      log.log(`Smart quoter: ${funded.message}`);
      return;
    }

    const placed = await traderapi.placeOrder(type, pair, price, coin1Amount, 1, coin2Amount);
    if (!placed?.orderId) {
      log.warn(`Smart quoter: Failed to place ${type} quote at ${price}. ${placed?.message || ''}`);
      return;
    }

    const { ordersDb } = db;
    const order = new ordersDb({
      _id: placed.orderId,
      date: utils.unixTimeStampMs(),
      purpose: 'sq',
      type,
      exchange: config.exchange,
      pair,
      coin1,
      coin2,
      price,
      coin1Amount,
      coin2Amount,
      coin1AmountLeft: coin1Amount,
      coin2AmountLeft: coin2Amount,
      LimitOrMarket: 1,
      isProcessed: false,
      isExecuted: false,
      isCancelled: false,
    });
    await order.save();
    risk.registerOpen(coin2Amount);

    log.info(`Smart quoter: Placed ${type} ${coin1Amount.toFixed(formattedPair.coin1Decimals)} ${coin1} @ ${price.toFixed(formattedPair.coin2Decimals)} ${coin2}.`);
  },
};
