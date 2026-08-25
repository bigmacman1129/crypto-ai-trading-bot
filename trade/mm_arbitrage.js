/**
 * Cross-exchange scanner + triangular arb on the home venue.
 * Default mode is scan (alerts only). Paper logs simulated fills. Live needs /enable arb live.
 * @module trade/mm_arbitrage
 */

const config = require('../modules/configReader');
const log = require('../helpers/log');
const notify = require('../helpers/notify');
const utils = require('../helpers/utils');
const db = require('../modules/DB');
const tradeParams = require('./settings/tradeParams_' + config.exchange);
const orderUtils = require('./orderUtils');
const arbMath = require('./engines/arbitrageMath');
const runtimeState = require('./engines/runtimeState');
const risk = require('./engines/botRisk');

const TraderApi = require('./trader_' + config.exchange);
const homeTrader = TraderApi(
    config.apikey,
    config.apisecret,
    config.apipassword,
    log,
    undefined,
    undefined,
    config.exchange_socket,
    config.exchange_socket_pull,
);

const publicClients = {};
let lastAlertAt = 0;
let isPreviousIterationFinished = true;

function arbConfig() {
  const cfg = config.arbitrage || {};
  return {
    mode: tradeParams.mm_arbMode || cfg.mode || 'scan',
    minNetEdgePercent: cfg.minNetEdgePercent ?? 0.35,
    maxNotionalQuote: cfg.maxNotionalQuote ?? 50,
    defaultFeePercent: cfg.defaultFeePercent ?? 0.2,
    venues: (cfg.venues?.length ? cfg.venues : config.exchanges) || [],
    pairs: (cfg.pairs?.length ? cfg.pairs : [config.pair]).map((item) => item.toUpperCase()),
    triangularQuotes: cfg.triangularQuotes || [config.coin2, 'USDT', 'BTC', 'ETH'],
    intervalMs: cfg.intervalMs || 8000,
    alertCooldownMs: cfg.alertCooldownMs || 120000,
    fees: cfg.fees || {},
    accounts: cfg.accounts || {},
  };
}

function isEnabled() {
  return Boolean(tradeParams.mm_isArbActive);
}

function feeFor(venue, cfg) {
  const key = String(venue || '').toLowerCase();
  return cfg.fees[key] ?? cfg.fees[venue] ?? cfg.defaultFeePercent;
}

function loadPublicClient(exchangeName) {
  const key = String(exchangeName).toLowerCase();
  if (key === config.exchange) return homeTrader;
  if (publicClients[key]) return publicClients[key];

  try {
    const Factory = require(`./trader_${key}`);
    publicClients[key] = Factory('', '', '', log, true, true, false, false);
    return publicClients[key];
  } catch (e) {
    log.warn(`Arbitrage: Unable to load public API for ${exchangeName}: ${e}`);
    publicClients[key] = null;
    return null;
  }
}

function loadPrivateClient(exchangeName, cfg) {
  const key = String(exchangeName).toLowerCase();
  if (key === config.exchange) return homeTrader;
  const account = cfg.accounts[exchangeName] || cfg.accounts[key];
  if (!account?.apikey || !account?.apisecret) return null;
  try {
    const Factory = require(`./trader_${key}`);
    return Factory(account.apikey, account.apisecret, account.apipassword || '', log, false, true, false, false);
  } catch (e) {
    log.warn(`Arbitrage: Unable to load private API for ${exchangeName}: ${e}`);
    return null;
  }
}

module.exports = {
  readableModuleName: 'Arbitrage',

  run() {
    this.iteration();
  },

  async iteration() {
    const cfg = arbConfig();
    if (isEnabled()) {
      if (isPreviousIterationFinished) {
        isPreviousIterationFinished = false;
        await this.scan();
        isPreviousIterationFinished = true;
      } else {
        log.warn(`Arbitrage: Postponing scan for ${cfg.intervalMs} ms.`);
      }
      setTimeout(() => {
        this.iteration();
      }, cfg.intervalMs);
    } else {
      runtimeState.setArb({ active: false, mode: cfg.mode });
      setTimeout(() => {
        this.iteration();
      }, 4000);
    }
  },

  async scan() {
    try {
      const cfg = arbConfig();
      const quotes = [];

      for (const venue of cfg.venues) {
        const client = loadPublicClient(venue);
        if (!client?.getRates) continue;

        for (const pair of cfg.pairs) {
          try {
            const rates = await client.getRates(pair);
            if (rates?.bid > 0 && rates?.ask > 0) {
              quotes.push({
                venue,
                pair,
                bid: +rates.bid,
                ask: +rates.ask,
                last: +rates.last || undefined,
                feePercent: feeFor(venue, cfg),
              });
            }
          } catch (e) {
            log.log(`Arbitrage: ${venue} ${pair} ticker failed: ${e}`);
          }
        }
      }

      const cross = arbMath.findCrossExchangeOpportunities(quotes, {
        minNetEdgePercent: cfg.minNetEdgePercent,
        maxNotionalQuote: cfg.maxNotionalQuote,
      });

      const triangularRates = {};
      const quoteCoins = [...new Set([config.coin1, config.coin2, ...cfg.triangularQuotes]
          .filter(Boolean)
          .map((coin) => String(coin).toUpperCase()))];

      const candidatePairs = new Set(cfg.pairs);
      quoteCoins.forEach((left) => {
        quoteCoins.forEach((right) => {
          if (left !== right) candidatePairs.add(`${left}/${right}`);
        });
      });

      for (const pair of candidatePairs) {
        try {
          const rates = await homeTrader.getRates(pair);
          if (rates?.bid > 0 && rates?.ask > 0) {
            triangularRates[pair] = { pair, bid: +rates.bid, ask: +rates.ask };
          }
        } catch {
          // Pair may not exist on this venue.
        }
      }

      const triangular = arbMath.findTriangularOpportunities(triangularRates, quoteCoins, {
        feePercent: feeFor(config.exchangeName, cfg),
        minNetEdgePercent: cfg.minNetEdgePercent,
        startAmount: 1,
      });

      const opportunities = [...cross, ...triangular].slice(0, 15);
      runtimeState.setArb({
        active: true,
        mode: cfg.mode,
        lastOpportunities: opportunities,
        lastRunAt: Date.now(),
        lastError: '',
        quotesChecked: quotes.length,
      });

      if (opportunities.length) {
        const top = opportunities[0];
        const summary = top.type === 'cross-exchange' ?
          `${top.pair} buy ${top.buyVenue} @ ${top.buyAsk} / sell ${top.sellVenue} @ ${top.sellBid} (${top.netEdgePercent.toFixed(3)}%)` :
          `${top.cycle} (${top.netEdgePercent.toFixed(3)}%)`;

        log.info(`Arbitrage: ${opportunities.length} opportunities. Top: ${summary}`);

        if (Date.now() - lastAlertAt > cfg.alertCooldownMs) {
          notify(`${config.notifyName}: Arb ${cfg.mode} — ${summary}.`, 'info', config.silent_mode);
          lastAlertAt = Date.now();
        }

        if (cfg.mode === 'paper') {
          log.info(`Arbitrage paper: would capture ~${(top.estimatedProfitQuote || top.netEdgePercent).toFixed?.(4) || top.netEdgePercent} on ${summary}`);
        }

        if (cfg.mode === 'live') {
          await this.executeTop(top, cfg);
        }
      }
    } catch (e) {
      runtimeState.setArb({ lastError: String(e) });
      log.error(`Error in scan() of ${utils.getModuleName(module.id)} module: ${e}`);
    }
  },

  async executeTop(opportunity, cfg) {
    if (opportunity.type === 'cross-exchange') {
      await this.executeCross(opportunity, cfg);
      return;
    }
    if (opportunity.type === 'triangular') {
      await this.executeTriangular(opportunity, cfg);
    }
  },

  async executeCross(opportunity, cfg) {
    const buyClient = loadPrivateClient(opportunity.buyVenue, cfg);
    const sellClient = loadPrivateClient(opportunity.sellVenue, cfg);
    if (!buyClient || !sellClient) {
      log.log(`Arbitrage: Skip live cross-exchange ${opportunity.pair}; missing private keys for both venues.`);
      return;
    }

    const price = opportunity.buyAsk;
    const coin1Amount = cfg.maxNotionalQuote / price;
    const check = risk.canPlace({
      side: 'buy',
      baseAmount: coin1Amount,
      price,
      inventoryBase: 0,
      quoteNotional: cfg.maxNotionalQuote,
    });
    if (!check.ok) {
      log.log(`Arbitrage: Risk blocked live cross-exchange (${check.reason}).`);
      return;
    }

    const buy = await buyClient.placeOrder('buy', opportunity.pair, opportunity.buyAsk, coin1Amount, 1, cfg.maxNotionalQuote);
    if (!buy?.orderId) {
      notify(`${config.notifyName}: Live arb buy failed on ${opportunity.buyVenue}. ${buy?.message || ''}`, 'warn');
      return;
    }

    const sell = await sellClient.placeOrder('sell', opportunity.pair, opportunity.sellBid, coin1Amount, 1, coin1Amount * opportunity.sellBid);
    if (!sell?.orderId) {
      notify(`${config.notifyName}: Live arb sell failed on ${opportunity.sellVenue} after buy ${buy.orderId}.`, 'error', false, true);
      return;
    }

    await this.storeArbOrder(buy.orderId, 'buy', opportunity.pair, opportunity.buyAsk, coin1Amount);
    await this.storeArbOrder(sell.orderId, 'sell', opportunity.pair, opportunity.sellBid, coin1Amount);
    risk.registerOpen(cfg.maxNotionalQuote);
    log.info(`Arbitrage: Live cross-exchange submitted legs ${buy.orderId} / ${sell.orderId} on ${opportunity.pair}.`);
  },

  async executeTriangular(opportunity, cfg) {
    const firstHop = opportunity.hops[0];
    const firstNotional = firstHop.side === 'sell' ?
      opportunity.startAmount * firstHop.price :
      opportunity.startAmount;
    const scale = firstNotional > 0 ? (cfg.maxNotionalQuote / firstNotional) : 1;
    let fromAmount = opportunity.startAmount * scale;

    for (const hop of opportunity.hops) {
      const coin1Amount = hop.side === 'sell' ? fromAmount : (fromAmount / hop.price);
      const coin2Amount = coin1Amount * hop.price;
      const check = risk.canPlace({
        side: hop.side,
        baseAmount: coin1Amount,
        price: hop.price,
        inventoryBase: 0,
        quoteNotional: coin2Amount,
      });
      if (!check.ok) {
        log.log(`Arbitrage: Risk blocked triangular hop ${hop.pair} (${check.reason}).`);
        return;
      }

      const funded = await orderUtils.isEnoughCoins(
          hop.side, hop.pair, coin1Amount, coin2Amount, 'arb', '', this.readableModuleName, homeTrader);
      if (!funded.result) {
        log.log(`Arbitrage: ${funded.message}`);
        return;
      }

      const placed = await homeTrader.placeOrder(hop.side, hop.pair, hop.price, coin1Amount, 1, coin2Amount);
      if (!placed?.orderId) {
        notify(`${config.notifyName}: Live triangular hop failed on ${hop.pair}. ${placed?.message || ''}`, 'warn');
        return;
      }

      await this.storeArbOrder(placed.orderId, hop.side, hop.pair, hop.price, coin1Amount);
      fromAmount = hop.amount * scale;
      const pauseMs = (typeof homeTrader.features === 'function' && homeTrader.features().apiProcessingDelayMs) || 200;
      await utils.pauseAsync(pauseMs);
    }

    log.info(`Arbitrage: Live triangular cycle ${opportunity.cycle} submitted.`);
  },

  async storeArbOrder(orderId, type, pair, price, coin1Amount) {
    const formatted = orderUtils.parseMarket(pair);
    const { ordersDb } = db;
    const order = new ordersDb({
      _id: orderId,
      date: utils.unixTimeStampMs(),
      purpose: 'arb',
      type,
      exchange: config.exchange,
      pair: formatted.pair || pair,
      coin1: formatted.coin1,
      coin2: formatted.coin2,
      price,
      coin1Amount,
      coin2Amount: coin1Amount * price,
      LimitOrMarket: 1,
      isProcessed: true,
      isExecuted: true,
      isCancelled: false,
    });
    await order.save();
  },
};
