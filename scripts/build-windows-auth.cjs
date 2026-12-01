const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
function build() {
  if (process.platform !== 'win32') throw new Error('Windows authentication helper must be built on Windows.');
  const root = path.resolve(__dirname, '..');
  const compiler = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const target = path.join(root, 'src', 'native', 'Still.WindowsAuth.exe');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  execFileSync(compiler, ['/nologo', '/target:exe', '/platform:x64', '/optimize+', '/out:' + target, path.join(root, 'native', 'Still.WindowsAuth.cs')], { windowsHide: true, stdio: 'inherit' });
  return target;
}
if (require.main === module) console.log(build());
module.exports = { build };
