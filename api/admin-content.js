'use strict';

const { handleContent, toVercelHandler } = require('./_lib/admin-core');

module.exports = toVercelHandler(handleContent);
