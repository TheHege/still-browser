const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { copyWindowsDependencies } = require('./copy-windows-dependencies.cjs');

test('hoisting removes repeated nesting while keeping conflicting dependency versions correct', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'still-layout-'));
  const source = path.join(scratch, 'source'), target = path.join(scratch, 'app');
  function pkg(directory, name, version, dependencies, code) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name, version, dependencies, main: 'index.js' }));
    fs.writeFileSync(path.join(directory, 'index.js'), code);
    return directory;
  }
  try {
    pkg(source, 'fixture', '1', { alpha: '1', beta: '1' }, '');
    const alpha = pkg(path.join(source, 'node_modules/alpha'), 'alpha', '1', { shared: '1' }, "module.exports=require('shared')");
    pkg(path.join(alpha, 'node_modules/shared'), 'shared', '1', {}, "module.exports='one'");
    const beta = pkg(path.join(source, 'node_modules/beta'), 'beta', '1', { shared: '2', branch: '1' }, "module.exports=[require('shared'),require('branch')]");
    pkg(path.join(beta, 'node_modules/shared'), 'shared', '2', {}, "module.exports='two'");
    const branch = pkg(path.join(beta, 'node_modules/branch'), 'branch', '1', { shared: '1' }, "module.exports=require('shared')");
    pkg(path.join(branch, 'node_modules/shared'), 'shared', '1', {}, "module.exports='one'");
    const report = copyWindowsDependencies(source, target);
    assert.equal(require(path.join(target, 'node_modules/alpha')), 'one');
    assert.deepEqual(require(path.join(target, 'node_modules/beta')), ['two', 'one']);
    assert.ok(report.dependencies >= 4);
    assert.ok(fs.existsSync(path.join(target, 'node_modules/branch')));
  } finally {
    const resolved = path.resolve(scratch), temp = path.resolve(os.tmpdir()) + path.sep;
    if (!resolved.startsWith(temp) || !path.basename(resolved).startsWith('still-layout-')) throw new Error('Invalid fixture cleanup path');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});
