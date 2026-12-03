'use strict';
const {spawnSync} = require('node:child_process');
const target = {win32: 'win', linux: 'linux'}[process.platform];

if (!target) {
  console.error('OMH desktop packages are available for Windows and Linux.');
  process.exitCode = 1;
} else {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', 'dist:' + target], {stdio: 'inherit'});
  process.exitCode = result.status ?? 1;
}
