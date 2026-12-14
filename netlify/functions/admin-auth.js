'use strict';

const { handleAuth, toNetlifyHandler } = require('../../api/_lib/admin-core');

exports.handler = toNetlifyHandler(handleAuth);
