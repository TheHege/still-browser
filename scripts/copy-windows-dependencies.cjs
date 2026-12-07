const fs = require('node:fs');
const path = require('node:path');

function dependencyRoot(name, from) {
  try {
    const file = require.resolve(name + '/package.json', { paths: [from] });
    if (JSON.parse(fs.readFileSync(file, 'utf8')).name === name) return fs.realpathSync(path.dirname(file));
  } catch {}
  let directory = path.dirname(require.resolve(name, { paths: [from] }));
  while (path.dirname(directory) !== directory) {
    const file = path.join(directory, 'package.json');
    if (fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).name === name) return fs.realpathSync(directory);
    directory = path.dirname(directory);
  }
  throw new Error('Package not found: ' + name);
}

// Hoist shared packages. Keep a local copy only when Node would otherwise resolve
// another version/peer variant. Use real source paths, not version numbers, as identity.
function copyWindowsDependencies(root, appDir, runtimeFiles) {
  appDir = path.resolve(appDir);
  const installed = new Map(), queue = [], edges = [];
  function add(name, source, destination) {
    if (installed.has(destination)) {
      if (installed.get(destination) !== source) throw new Error('Dependency collision: ' + destination);
      return;
    }
    installed.set(destination, source);
    fs.cpSync(source, destination, { recursive: true, dereference: true, filter: item => {
      const relative = path.relative(source, item);
      if (relative.split(path.sep)[0] === 'node_modules') return false;
      if (name === 'openvino-node' && runtimeFiles && relative.startsWith('bin' + path.sep)) {
        const binary = relative.slice(4).replaceAll('\\', '/');
        return runtimeFiles.has(binary) || [...runtimeFiles].some(file => file.startsWith(binary + '/'));
      }
      return true;
    } });
    queue.push({ name, source, destination });
  }
  function resolveInstalled(name, from) {
    for (let directory = from; directory === appDir || directory.startsWith(appDir + path.sep); directory = path.dirname(directory)) {
      const candidate = path.join(directory, 'node_modules', name);
      if (installed.has(candidate)) return candidate;
    }
    return null;
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  // Reserve every direct dependency before traversing the transitive graph.
  for (const name of Object.keys(manifest.dependencies || {})) add(name, dependencyRoot(name, root), path.join(appDir, 'node_modules', name));
  for (let index = 0; index < queue.length; index++) {
    const owner = queue[index], pkg = JSON.parse(fs.readFileSync(path.join(owner.source, 'package.json'), 'utf8'));
    for (const name of new Set([...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.optionalDependencies || {})])) {
      let source;
      try { source = dependencyRoot(name, owner.source); }
      catch (error) { if (Object.hasOwn(pkg.optionalDependencies || {}, name)) continue; throw error; }
      let destination = resolveInstalled(name, owner.destination);
      if (!destination || installed.get(destination) !== source) {
        const candidates = [];
        for (let directory = owner.destination; directory === appDir || directory.startsWith(appDir + path.sep); directory = path.dirname(directory)) {
          if (path.basename(directory) !== 'node_modules') candidates.unshift(path.join(directory, 'node_modules', name));
        }
        // A conflicting version may still be shared by an entire branch. Hoist as
        // far as possible without changing any dependency already planned.
        destination = candidates.find(candidate => {
          if (installed.has(candidate)) return false;
          installed.set(candidate, source);
          const valid = installed.get(resolveInstalled(name, owner.destination)) === source && edges.every(edge => installed.get(resolveInstalled(edge.name, edge.owner)) === edge.source);
          installed.delete(candidate);
          return valid;
        });
        if (!destination) throw new Error('Cannot place dependency: ' + owner.destination + ' -> ' + name);
        add(name, source, destination);
      }
      edges.push({ owner: owner.destination, name, source });
    }
  }
  // Later hoists must not shadow any earlier package's intended dependency.
  for (const edge of edges) {
    const resolved = resolveInstalled(edge.name, edge.owner);
    if (!resolved || installed.get(resolved) !== edge.source) throw new Error('Incorrect dependency resolution: ' + edge.owner + ' -> ' + edge.name);
  }
  return { packages: installed.size, dependencies: edges.length };
}
module.exports = { copyWindowsDependencies };
