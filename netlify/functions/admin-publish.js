'use strict';

const { handlePublish, toNetlifyHandler } = require('../../api/_lib/admin-core');

exports.handler = toNetlifyHandler(handlePublish);
