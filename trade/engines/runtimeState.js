/**
 * In-memory snapshots for smart MM, arb, signals, and risk.
 * @module trade/engines/runtimeState
 */

const MAX_LIST = 20;

const state = {
  smart: {
    active: false,
    lastQuotes: null,
    lastError: '',
    updatedAt: 0,
  },
  arb: {
    active: false,
    mode: 'scan',
    lastOpportunities: [],
    lastRunAt: 0,
    lastError: '',
  },
  signals: [],
  risk: null,
};

function setSmart(partial) {
  state.smart = { ...state.smart, ...partial, updatedAt: Date.now() };
}

function setArb(partial) {
  state.arb = { ...state.arb, ...partial };
}

function pushSignal(signal) {
  state.signals.unshift({ ...signal, ts: Date.now() });
  state.signals = state.signals.slice(0, MAX_LIST);
}

function setRisk(snapshot) {
  state.risk = snapshot;
}

function getStatus() {
  return {
    smart: state.smart,
    arb: state.arb,
    signals: state.signals,
    risk: state.risk,
  };
}

module.exports = {
  setSmart,
  setArb,
  pushSignal,
  setRisk,
  getStatus,
};
