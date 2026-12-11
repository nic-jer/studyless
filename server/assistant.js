'use strict';
// In the repo the assistant lives in src/main; the VPS bundle (scripts/build-web.mjs) ships it as assistant-core.js.
const fs = require('node:fs');
const path = require('node:path');
module.exports = require(fs.existsSync(path.join(__dirname, 'assistant-core.js')) ? './assistant-core.js' : '../src/main/assistant.js');
