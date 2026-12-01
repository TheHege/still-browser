"""Build a native ARM64 .app with Unix metadata preserved even on Windows."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import plistlib
import shutil
import stat
import struct
import subprocess
import time
import zipfile

parser = argparse.ArgumentParser()
parser.add_argument('--root', type=Path, required=True)
parser.add_argument('--node', required=True)
args = parser.parse_args()
root = args.root.resolve()
manifest = json.loads((root / 'package.json').read_text('utf-8'))
version = manifest['version']
electron_version = manifest['devDependencies']['electron']
archive_name = f'electron-v{electron_version}-darwin-arm64.zip'
runtime = root / 'build-cache' / archive_name
sums = (root / 'build-cache' / f'electron-v{electron_version}-SHASUMS256.txt').read_text('utf-8')
expected = next(line.split()[0] for line in sums.splitlines() if line.split()[-1].lstrip('*') == archive_name)
assert hashlib.file_digest(runtime.open('rb'), 'sha256').hexdigest() == expected, 'Electron checksum mismatch'
signer_archive = root / 'build-cache' / 'apple-codesign-0.29.0-win-x64.zip'
expected_signer = (root / 'build-cache' / 'apple-codesign-0.29.0-win-x64.zip.sha256').read_text('utf-8').split()[0]
assert hashlib.file_digest(signer_archive.open('rb'), 'sha256').hexdigest() == expected_signer, 'Signer checksum mismatch'
signer = next((root / 'build-cache' / 'rcodesign-0.29.0').rglob('rcodesign.exe'))
release = root / 'dist' / f'Still-{version}-mac-arm64'
if release.exists() or Path(str(release) + '.zip').exists():
    raise RuntimeError('Target already exists; existing files and user profiles will not be overwritten.')
target = root / 'build-cache' / f'mac-staging-{version}-{time.time_ns()}'
target.mkdir(parents=True)
app = target / 'Still.app'
modes = {}
links = {}

def renamed(name):
    parts = list(PurePosixPath(name).parts)
    if parts[0] != 'Electron.app':
        return None
    parts[0] = 'Still.app'
    for index, part in enumerate(parts):
        if part.startswith('Electron Helper'):
            parts[index] = part.replace('Electron Helper', 'Still Helper', 1)
    if len(parts) == 4 and parts[1:3] == ['Contents', 'MacOS'] and parts[3] == 'Electron':
        parts[3] = 'Still'
    return '/'.join(parts)

with zipfile.ZipFile(runtime) as source:
    for info in source.infolist():
        name = renamed(info.filename)
        if not name:
            if info.filename in ('LICENSE', 'LICENSES.chromium.html', 'version'):
                (target / info.filename).write_bytes(source.read(info))
            continue
        dest = target / name
        assert dest.resolve().is_relative_to(target), 'Unsafe archive member'
        mode = info.external_attr >> 16
        modes[name] = mode
        if stat.S_ISLNK(mode):
            links[name] = source.read(info).decode('utf-8')
            continue
        if info.is_dir():
            dest.mkdir(parents=True, exist_ok=True)
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        data = source.read(info)
        if name.endswith('/Info.plist'):
            data_plist = plistlib.loads(data)
            if name == 'Still.app/Contents/Info.plist':
                data_plist.update(CFBundleName='Still', CFBundleDisplayName='Still', CFBundleExecutable='Still', CFBundleIdentifier='com.still.browser', CFBundleShortVersionString=version, CFBundleVersion=version, LSApplicationCategoryType='public.app-category.productivity', NSHumanReadableCopyright='Still browser preview', NSLocalNetworkUsageDescription='Still connects to websites and local pages that you open.')
                data_plist.pop('ElectronAsarIntegrity', None)
                data_plist.pop('NSRequiresAquaSystemAppearance', None)
            elif 'Still Helper' in name:
                old_name = data_plist.get('CFBundleExecutable', data_plist['CFBundleName'])
                new_name = old_name.replace('Electron Helper', 'Still Helper', 1)
                suffix = old_name[len('Electron Helper'):].strip().strip('()').lower()
                data_plist.update(CFBundleName=new_name, CFBundleDisplayName=new_name, CFBundleExecutable=new_name, CFBundleIdentifier='com.still.browser.helper' + ('.' + suffix if suffix else ''), CFBundleShortVersionString=version, CFBundleVersion=version)
            data = plistlib.dumps(data_plist, sort_keys=False)
        dest.write_bytes(data)
    remaining = dict(links)
    while remaining:
        created = []
        for name, link in remaining.items():
            dest = target / name
            resolved = (dest.parent / link).resolve()
            assert resolved.is_relative_to(app), 'Unsafe symlink'
            if not resolved.exists():
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            os.symlink(os.path.normpath(link), dest, target_is_directory=resolved.is_dir())
            created.append(name)
        if not created:
            raise RuntimeError('Unresolved runtime symlinks: ' + repr(remaining))
        for name in created:
            remaining.pop(name)

default_app = app / 'Contents' / 'Resources' / 'default_app.asar'
if default_app.exists():
    default_app.unlink()
subprocess.run([args.node, str(root / 'scripts' / 'copy-application.cjs'), str(app / 'Contents' / 'Resources' / 'app'), 'darwin'], check=True, cwd=root)
shutil.copyfile(root / 'MACOS.md', target / 'ПРОЧИТАЙ-MAC.md')
entitlements = root / 'build-cache' / 'macos-entitlements.plist'
entitlements.write_bytes(plistlib.dumps({'com.apple.security.cs.allow-jit': True, 'com.apple.security.cs.allow-unsigned-executable-memory': True, 'com.apple.security.cs.disable-library-validation': True}))
sign_log = root / 'build-cache' / f'macos-sign-{version}.log'
with sign_log.open('w', encoding='utf-8') as log:
    subprocess.run([str(signer), 'sign', '--timestamp-url', 'none', str(app)], check=True, cwd=root, stdout=log, stderr=subprocess.STDOUT)
    for helper in sorted((app / 'Contents' / 'Frameworks').glob('Still Helper*.app')):
        subprocess.run([str(signer), 'sign', '--code-signature-flags', 'runtime', '--entitlements-xml-file', 'build-cache/macos-entitlements.plist', '--timestamp-url', 'none', str(helper)], check=True, cwd=root, stdout=log, stderr=subprocess.STDOUT)
    subprocess.run([str(signer), 'sign', '--shallow', '--code-signature-flags', 'runtime', '--entitlements-xml-file', 'build-cache/macos-entitlements.plist', '--timestamp-url', 'none', str(app)], check=True, cwd=root, stdout=log, stderr=subprocess.STDOUT)

def walk(directory):
    for item in sorted(directory.iterdir()):
        yield item
        if item.is_dir() and not item.is_symlink():
            yield from walk(item)

pending = release.with_name(release.name + '.' + str(time.time_ns()) + '.pending.zip')
output = Path(str(release) + '.zip')
with zipfile.ZipFile(pending, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as result:
    for file in walk(target):
        relative = file.relative_to(target).as_posix()
        name = release.name + '/' + relative
        info = zipfile.ZipInfo(name, time.localtime()[:6])
        info.create_system = 3
        if file.is_symlink():
            info.external_attr = (stat.S_IFLNK | 0o777) << 16
            result.writestr(info, (links.get(relative) or os.readlink(file)).replace('\\', '/').encode('utf-8'))
        elif file.is_dir():
            info.filename += '/'; info.external_attr = (stat.S_IFDIR | 0o755) << 16 | 0x10
            result.writestr(info, b'')
        else:
            mode = modes.get(relative, stat.S_IFREG | (0o755 if relative.startswith('Still.app/Contents/MacOS/') else 0o644))
            info.external_attr = mode << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            with file.open('rb') as source, result.open(info, 'w') as destination:
                shutil.copyfileobj(source, destination, 4 * 1024 * 1024)
target.rename(release)
pending.rename(output)
print(json.dumps({'app': str(release / 'Still.app'), 'zip': str(output), 'sha256': hashlib.file_digest(output.open('rb'), 'sha256').hexdigest(), 'signing': 'ad-hoc, not notarized', 'minimum_macos': '13.0'}, ensure_ascii=False))
