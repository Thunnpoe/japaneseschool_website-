'use strict';

const { handleContent, toNetlifyHandler } = require('../../api/_lib/admin-core');

exports.handler = toNetlifyHandler(handleContent);
