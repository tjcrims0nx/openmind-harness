'use strict';
const {spawnSync} = require('node:child_process');
const target = {win32: 'win', linux: 'linux', darwin: 'mac'}[process.platform];

if (!target) {
  console.error('OMH desktop packages are available for Windows, Linux and Apple Silicon macOS (ad-hoc trial builds).');
  process.exitCode = 1;
} else {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, 'run', 'dist:' + target], {stdio: 'inherit'});
  process.exitCode = result.status ?? 1;
}
