const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const splitRuntimeFiles = require('./verify-split-runtime.cjs').verify(root);
require('./build-windows-auth.cjs').build();
const electronDist = path.dirname(require('electron'));
const version = require('../package.json').version;
const target = path.join(root, 'dist', `Still-${version}-win-x64`);
if (fs.existsSync(target)) {
  throw new Error('Папка этой версии уже существует. Увеличь version в package.json перед новой сборкой. Существующие профили и файлы не перезаписываются.');
}
fs.mkdirSync(target, { recursive: true });
for (const entry of fs.readdirSync(electronDist)) {
  if (entry === 'electron.exe' || entry === 'resources') continue;
  fs.cpSync(path.join(electronDist, entry), path.join(target, entry), { recursive: true });
}
fs.copyFileSync(path.join(electronDist, 'electron.exe'), path.join(target, 'Still.exe'));
const appDir = path.join(target, 'resources', 'app');
fs.mkdirSync(appDir, { recursive: true });
for (const entry of ['src', 'test']) fs.cpSync(path.join(root, entry), path.join(appDir, entry), { recursive: true });
const dependencies = require('./copy-windows-dependencies.cjs').copyWindowsDependencies(root, appDir, splitRuntimeFiles);
console.log('Dependency layout: ' + JSON.stringify(dependencies));
fs.copyFileSync(path.join(root, 'package.json'), path.join(appDir, 'package.json'));
fs.copyFileSync(path.join(root, 'README.md'), path.join(target, 'ПРОЧИТАЙ.md'));
fs.copyFileSync(path.join(root, 'MUSIC-TRANSFER.md'), path.join(target, 'Перенос музыки.md'));
fs.copyFileSync(path.join(root, 'LOCAL-AI.md'), path.join(target, 'Local AI.md'));
let longestPath = '';
function checkPaths(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) checkPaths(file);
    else { const relative = path.relative(target, file); if (relative.length > longestPath.length) longestPath = relative; }
  }
}
checkPaths(target);
if (longestPath.length > 150) throw new Error('Release path exceeds 150 characters: ' + longestPath);
console.log('Longest relative path: ' + longestPath.length + ' (' + longestPath + ')');
console.log('Portable folder: ' + target);
if (process.platform === 'win32') {
  const zip = path.join(root, 'dist', `Still-${version}.zip`);
  const pendingZip = target + '.' + Date.now() + '.zip';
  const result = spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory($env:STILL_PACKAGE_FOLDER, $env:STILL_PACKAGE_ZIP, [System.IO.Compression.CompressionLevel]::Fastest, $false)'], {
    env: { ...process.env, STILL_PACKAGE_FOLDER: target, STILL_PACKAGE_ZIP: pendingZip }, stdio: 'inherit', windowsHide: true
  });
  if (result.status !== 0) process.exit(result.status || 1);
  fs.renameSync(pendingZip, zip);
  console.log('ZIP: ' + zip);
}
