'use strict';

const { handleAuth, toVercelHandler } = require('./_lib/admin-core');

module.exports = toVercelHandler(handleAuth);
