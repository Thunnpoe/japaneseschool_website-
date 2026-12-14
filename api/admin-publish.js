'use strict';

const { handlePublish, toVercelHandler } = require('./_lib/admin-core');

module.exports = toVercelHandler(handlePublish);
