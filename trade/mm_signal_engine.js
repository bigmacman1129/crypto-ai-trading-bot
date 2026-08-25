/**
 * Liquidity microstructure signals: imbalance, walls, gaps, sweeps.
 * Detection only — does not place orders.
 * @module trade/mm_signal_engine
 */

const config = require('../modules/configReader');
const log = require('../helpers/log');
const notify = require('../helpers/notify');
const utils = require('../helpers/utils');
const tradeParams = require('./settings/tradeParams_' + config.exchange);
const orderUtils = require('./orderUtils');
const analytics = require('./engines/orderbookAnalytics');
const runtimeState = require('./engines/runtimeState');

const INTERVAL_MIN = 4000;
const INTERVAL_MAX = 8000;

let previous = null;
let lastAlertAt = 0;
let isPreviousIterationFinished = true;

const pair = config.defaultPair;

function signalConfig() {
  const cfg = config.signals || {};
  return {
    imbalanceThreshold: cfg.imbalanceThreshold ?? 0.35,
    wallSharePercent: cfg.wallSharePercent ?? 18,
    gapPercent: cfg.gapPercent ?? 0.4,
    intervalMs: cfg.intervalMs || 0,
    alertCooldownMs: cfg.alertCooldownMs || 120000,
  };
}

function isEnabled() {
  return tradeParams.mm_isSignalsActive !== false;
}

module.exports = {
  readableModuleName: 'Signals',

  run() {
    this.iteration();
  },

  async iteration() {
    const cfg = signalConfig();
    const interval = cfg.intervalMs || utils.randomValue(INTERVAL_MIN, INTERVAL_MAX);
    if (isEnabled()) {
      if (isPreviousIterationFinished) {
        isPreviousIterationFinished = false;
        await this.scan();
        isPreviousIterationFinished = true;
      }
      setTimeout(() => {
        this.iteration();
      }, interval);
    } else {
      setTimeout(() => {
        this.iteration();
      }, 4000);
    }
  },

  async scan() {
    try {
      const cfg = signalConfig();
      const orderBook = await orderUtils.getOrderBookCached(pair, utils.getModuleName(module.id));
      const snapshot = analytics.analyzeBook(orderBook, {
        levels: 6,
        wallSharePercent: cfg.wallSharePercent,
        gapPercent: cfg.gapPercent,
      });
      if (!snapshot) return;

      const signals = [];

      if (snapshot.imbalance !== null && Math.abs(snapshot.imbalance) >= cfg.imbalanceThreshold) {
        signals.push({
          kind: 'imbalance',
          direction: snapshot.imbalance > 0 ? 'LONG' : 'SHORT',
          strength: Math.abs(snapshot.imbalance),
          reason: snapshot.imbalance > 0 ? 'bid_pressure' : 'ask_pressure',
          pair,
          mid: snapshot.microprice,
        });
      }

      snapshot.walls.forEach((wall) => {
        signals.push({
          kind: 'wall',
          direction: wall.side === 'bid' ? 'SUPPORT' : 'RESISTANCE',
          strength: wall.sharePercent / 100,
          reason: `${wall.side}_wall`,
          pair,
          price: wall.price,
          amount: wall.amount,
        });
      });

      snapshot.gaps.forEach((gap) => {
        signals.push({
          kind: 'vacuum',
          direction: gap.side === 'ask' ? 'UP' : 'DOWN',
          strength: Math.min(1, gap.gapPercent / 2),
          reason: 'orderbook_gap',
          pair,
          from: gap.from,
          to: gap.to,
        });
      });

      if (previous?.walls?.length) {
        const sweep = analytics.detectSweep(previous.walls, snapshot.mid);
        if (sweep.swept) {
          signals.push({
            kind: 'sweep',
            direction: sweep.wall.side === 'ask' ? 'LONG' : 'SHORT',
            strength: 0.7,
            reason: 'liquidity_sweep_detected',
            pair,
            price: snapshot.mid,
            wallPrice: sweep.wall.price,
          });
        }
      }

      signals.forEach((signal) => runtimeState.pushSignal(signal));

      const notable = signals.filter((signal) => ['sweep', 'vacuum', 'imbalance'].includes(signal.kind));
      if (notable.length && Date.now() - lastAlertAt > cfg.alertCooldownMs) {
        const top = notable[0];
        notify(
            `${config.notifyName}: ${top.kind} on ${pair} (${top.direction}, strength ${top.strength.toFixed(2)}).`,
            'info',
            config.silent_mode,
        );
        lastAlertAt = Date.now();
      }

      previous = snapshot;
    } catch (e) {
      log.error(`Error in scan() of ${utils.getModuleName(module.id)} module: ${e}`);
    }
  },
};
