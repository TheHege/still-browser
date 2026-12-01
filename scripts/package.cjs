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
function dependencyRoot(name, from) {
  try { const manifest = require.resolve(name + '/package.json', { paths: [from] }); if (JSON.parse(fs.readFileSync(manifest, 'utf8')).name === name) return path.dirname(manifest); } catch {} 
  let directory = path.dirname(require.resolve(name, { paths: [from] }));
  while (path.dirname(directory) !== directory) {
    const manifest = path.join(directory, 'package.json');
    if (fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, 'utf8')).name === name) return directory;
    directory = path.dirname(directory);
  }
  throw new Error('Package not found: ' + name);
}
const copied = new Set();
function copyDependency(name, from, destinationModules) {
  const source = dependencyRoot(name, from);
  const destination = path.join(destinationModules, name);
  if (copied.has(destination)) return;
  copied.add(destination);
  fs.cpSync(source, destination, { recursive: true, dereference: true, filter: item => { const relative = path.relative(source, item); if (relative.split(path.sep)[0] === 'node_modules') return false; if (name === 'openvino-node' && relative.startsWith('bin' + path.sep)) { const binary = relative.slice(4).replaceAll('\\', '/'); return splitRuntimeFiles.has(binary) || [...splitRuntimeFiles].some(file => file.startsWith(binary + '/')); } return true; } });
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
  for (const dependency of Object.keys(manifest.dependencies || {})) copyDependency(dependency, source, path.join(destination, 'node_modules'));
  for (const dependency of Object.keys(manifest.optionalDependencies || {})) { try { dependencyRoot(dependency, source); } catch { continue; } copyDependency(dependency, source, path.join(destination, 'node_modules')); }
}
for (const name of Object.keys(require('../package.json').dependencies || {})) copyDependency(name, root, path.join(appDir, 'node_modules'));
fs.copyFileSync(path.join(root, 'package.json'), path.join(appDir, 'package.json'));
fs.copyFileSync(path.join(root, 'README.md'), path.join(target, 'ПРОЧИТАЙ.md'));
fs.copyFileSync(path.join(root, 'MUSIC-TRANSFER.md'), path.join(target, 'Перенос музыки.md'));
fs.copyFileSync(path.join(root, 'LOCAL-AI.md'), path.join(target, 'Local AI.md'));
console.log('Portable folder: ' + target);
if (process.platform === 'win32') {
  const zip = target + '.zip';
  const pendingZip = target + '.' + Date.now() + '.zip';
  const result = spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory($env:STILL_PACKAGE_FOLDER, $env:STILL_PACKAGE_ZIP, [System.IO.Compression.CompressionLevel]::Optimal, $true)'], {
    env: { ...process.env, STILL_PACKAGE_FOLDER: target, STILL_PACKAGE_ZIP: pendingZip }, stdio: 'inherit', windowsHide: true
  });
  if (result.status !== 0) process.exit(result.status || 1);
  fs.renameSync(pendingZip, zip);
  console.log('ZIP: ' + zip);
}
