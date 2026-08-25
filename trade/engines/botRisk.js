const { createRiskManager } = require('./riskManager');
const config = require('../../modules/configReader');
const runtimeState = require('./runtimeState');

function limitsFromConfig() {
  const risk = config.risk || {};
  return {
    maxInventoryBase: +risk.maxInventoryBase || 0,
    maxDailyLossQuote: +risk.maxDailyLossQuote || 0,
    maxOrderQuote: +risk.maxOrderQuote || 0,
    maxNotionalQuote: +risk.maxNotionalQuote || 0,
    cooldownMs: +risk.cooldownMs || 15_000,
  };
}

const risk = createRiskManager(limitsFromConfig());
runtimeState.setRisk(risk.snapshot());

function refreshSnapshot() {
  runtimeState.setRisk(risk.snapshot());
}

const originalCanPlace = risk.canPlace;
risk.canPlace = (order) => {
  const result = originalCanPlace(order);
  refreshSnapshot();
  return result;
};

const originalRecordPnl = risk.recordPnl;
risk.recordPnl = (delta) => {
  originalRecordPnl(delta);
  refreshSnapshot();
};

const originalHalt = risk.halt;
risk.halt = (reason) => {
  originalHalt(reason);
  refreshSnapshot();
};

const originalResume = risk.resume;
risk.resume = () => {
  originalResume();
  refreshSnapshot();
};

module.exports = risk;
