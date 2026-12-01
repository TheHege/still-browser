const fs = require('node:fs');
const path = require('node:path');
function copyApplication(root, appDir, targetPlatform = process.platform) {
  fs.mkdirSync(appDir, { recursive: true });
  for (const entry of ['src', 'test']) fs.cpSync(path.join(root, entry), path.join(appDir, entry), {
    recursive: true,
    filter: item => !(targetPlatform === 'darwin' && path.relative(path.join(root, 'src'), item).split(path.sep)[0] === 'native')
  });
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
    const source = dependencyRoot(name, from), destination = path.join(destinationModules, name);
    if (copied.has(destination)) return; copied.add(destination);
    fs.cpSync(source, destination, { recursive: true, dereference: true, filter: item => path.relative(source, item).split(path.sep)[0] !== 'node_modules' });
    const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
    for (const dependency of Object.keys(manifest.dependencies || {})) copyDependency(dependency, source, path.join(destination, 'node_modules'));
    for (const dependency of Object.keys(manifest.optionalDependencies || {})) { try { dependencyRoot(dependency, source); } catch { continue; } copyDependency(dependency, source, path.join(destination, 'node_modules')); }
  }
  for (const name of Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).dependencies || {})) copyDependency(name, root, path.join(appDir, 'node_modules'));
  fs.copyFileSync(path.join(root, 'package.json'), path.join(appDir, 'package.json'));
}
if (require.main === module) copyApplication(path.resolve(__dirname, '..'), path.resolve(process.argv[2]), process.argv[3]);
module.exports = { copyApplication };
