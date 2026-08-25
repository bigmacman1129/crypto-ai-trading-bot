const { Router } = require('express');
const db = require('../modules/DB');

const router = new Router();

router.get('/ping', (req, res) => {
  const dbReady = Boolean(db.db);
  const status = dbReady ? 200 : 503;

  res.status(status).send({
    ok: dbReady,
    timestamp: Date.now(),
    dbReady,
  });
});

router.get('/status', (req, res) => {
  const runtimeState = require('../trade/engines/runtimeState');
  const dbReady = Boolean(db.db);

  res.status(dbReady ? 200 : 503).send({
    ok: dbReady,
    timestamp: Date.now(),
    dbReady,
    engines: runtimeState.getStatus(),
  });
});

module.exports = router;
