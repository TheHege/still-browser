const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const bundledPython = path.join(path.dirname(path.dirname(path.dirname(process.execPath))), 'python', 'python.exe');
const python = process.env.STILL_PYTHON || (fs.existsSync(bundledPython) ? bundledPython : 'python3');
const result = spawnSync(python, [path.join(__dirname, 'package_mac.py'), '--root', root, '--node', process.execPath], { cwd: root, windowsHide: true, stdio: 'inherit' });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
