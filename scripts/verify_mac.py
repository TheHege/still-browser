"""Offline structural/signature checks; does not replace running on macOS."""
import hashlib
import json
from pathlib import Path
import plistlib
import posixpath
import stat
import struct
import sys
import zipfile

archive = Path(sys.argv[1])
z = zipfile.ZipFile(archive)
assert z.testzip() is None, 'ZIP CRC failure'
members = {item.filename.rstrip('/'): item for item in z.infolist()}
prefix = archive.name[:-4]
app = prefix + '/Still.app'
for name in members:
    assert not name.startswith('/') and '..' not in name.split('/') and '\\' not in name
    assert not {'profile', 'test-profile', 'test-results'} & set(name.split('/'))
    assert not name.endswith(('.exe', '.dll')), 'Windows binary included'
links = {name: z.read(info).decode('utf-8') for name, info in members.items() if stat.S_ISLNK(info.external_attr >> 16)}

def resolve(name):
    for _ in range(40):
        parts = name.split('/')
        found = False
        for index in range(1, len(parts) + 1):
            head = '/'.join(parts[:index])
            if head in links:
                name = posixpath.normpath(posixpath.join(posixpath.dirname(head), links[head], *parts[index:]))
                assert name.startswith(app + '/'), 'Symlink escapes application'
                found = True
                break
        if not found:
            return name
    raise AssertionError('Symlink cycle')

for name in links:
    resolved = resolve(name)
    assert resolved in members, 'Broken symlink: ' + name
    assert not links[name].startswith('/') and '\\' not in links[name]

cache = {}
pages = 0
architectures = set()
def macho(data):
    magic = data[:4]
    if magic in (b'\xca\xfe\xba\xbe', b'\xca\xfe\xba\xbf'):
        count = struct.unpack_from('>I', data, 4)[0]
        slices = []
        for index in range(count):
            start = 8 + index * (32 if magic[-1] == 0xbf else 20)
            if magic[-1] == 0xbf:
                offset, size = struct.unpack_from('>QQ', data, start + 8)
            else:
                offset, size = struct.unpack_from('>II', data, start + 8)
            slices.extend(macho(data[offset:offset + size]))
        return slices
    if magic != b'\xcf\xfa\xed\xfe':
        return []
    cpu, _, _, count = struct.unpack_from('<IIII', data, 4)
    architectures.add(cpu)
    offset = 32
    signature = None
    for _ in range(count):
        command, size = struct.unpack_from('<II', data, offset)
        if command == 0x1d:
            start, length = struct.unpack_from('<II', data, offset + 8)
            signature = data[start:start + length]
        offset += size
    assert signature and struct.unpack_from('>I', signature)[0] == 0xfade0cc0, 'Missing signature'
    blobs = {}
    for index in range(struct.unpack_from('>I', signature, 8)[0]):
        kind, start = struct.unpack_from('>II', signature, 12 + index * 8)
        length = struct.unpack_from('>I', signature, start + 4)[0]
        blobs[kind] = signature[start:start + length]
    return [(data, blobs, cpu)]

def check_binary(name):
    global pages
    name = resolve(name)
    if name in cache:
        return cache[name]
    slices = macho(z.read(name))
    assert any(cpu == 0x100000c for _, _, cpu in slices), 'No ARM64 slice: ' + name
    preferred_hash = None
    for data, blobs, cpu in slices:
        for kind, cd in blobs.items():
            if kind != 0 and not 0x1000 <= kind < 0x1005:
                continue
            assert struct.unpack_from('>I', cd)[0] == 0xfade0c02
            flags, hash_offset, _, specials, slots, code_limit = struct.unpack_from('>IIIIII', cd, 12)
            size, algorithm, _, page_shift = struct.unpack_from('BBBB', cd, 36)
            digest = {1: 'sha1', 2: 'sha256', 3: 'sha256', 4: 'sha384'}[algorithm]
            page_size = 1 << page_shift
            for index in range(slots):
                expected = cd[hash_offset + index * size:hash_offset + (index + 1) * size]
                actual = hashlib.new(digest, data[index * page_size:min((index + 1) * page_size, code_limit)]).digest()[:size]
                assert expected == actual, 'Code page mismatch: ' + name
                pages += 1
            for special in (2, 5, 7):
                if special in blobs and special <= specials:
                    assert cd[hash_offset - special * size:hash_offset - (special - 1) * size] == hashlib.new(digest, blobs[special]).digest()[:size]
            if cpu == 0x100000c and (preferred_hash is None or algorithm == 2):
                preferred_hash = hashlib.new(digest, cd).digest()[:20]
    cache[name] = (preferred_hash, slices)
    return cache[name]

root_info = plistlib.loads(z.read(app + '/Contents/Info.plist'))
assert root_info['CFBundleIdentifier'] == 'com.still.browser'
assert root_info['CFBundleExecutable'] == 'Still'
assert root_info['LSMinimumSystemVersion'] == '13.0'
assert stat.S_IMODE(members[app + '/Contents/MacOS/Still'].external_attr >> 16) & 0o111
for name, info in members.items():
    if info.is_dir() or name in links:
        continue
    with z.open(info) as stream:
        magic = stream.read(4)
    if magic in (b'\xcf\xfa\xed\xfe', b'\xca\xfe\xba\xbe', b'\xca\xfe\xba\xbf'):
        check_binary(name)

resource_files = 0
for name in members:
    if not name.endswith('/_CodeSignature/CodeResources'):
        continue
    base = posixpath.dirname(posixpath.dirname(name))
    resource = plistlib.loads(z.read(name))
    for relative, entry in resource.get('files2', {}).items():
        assert '\\' not in relative, 'Non-POSIX signature path'
        member = base + '/' + relative
        if 'hash2' in entry:
            assert hashlib.sha256(z.read(resolve(member))).digest() == entry['hash2'], 'Resource hash mismatch: ' + member
        if 'symlink' in entry:
            assert links.get(member) == entry['symlink'], 'Signed symlink target mismatch: ' + member
        if 'cdhash' in entry:
            resolved = resolve(member)
            if resolved not in members or members[resolved].is_dir():
                info_member = resolve(member + '/Contents/Info.plist')
                if info_member in members:
                    info = plistlib.loads(z.read(info_member)); binary = member + '/Contents/MacOS/' + info['CFBundleExecutable']
                else:
                    info_member = resolve(member + '/Resources/Info.plist')
                    info = plistlib.loads(z.read(info_member)); binary = member + '/' + info['CFBundleExecutable']
            else:
                binary = member
            assert check_binary(binary)[0] == entry['cdhash'], 'Nested signature mismatch: ' + member
        resource_files += 1

special_slots_checked = 0
for info_member in members:
    if not info_member.endswith('/Info.plist') or '/Versions/Current/' in info_member:
        continue
    info = plistlib.loads(z.read(info_member))
    executable = info.get('CFBundleExecutable')
    if not executable:
        continue
    if info_member.endswith('/Contents/Info.plist'):
        base = posixpath.dirname(info_member)
        binary = base + '/MacOS/' + executable
    elif '/.framework/' in info_member:
        continue
    elif '.framework/' in info_member and info_member.endswith('/Resources/Info.plist'):
        base = posixpath.dirname(posixpath.dirname(info_member))
        binary = base + '/' + executable
    else:
        continue
    resource_member = base + '/_CodeSignature/CodeResources'
    assert resource_member in members
    _, slices = check_binary(binary)
    for _, blobs, _ in slices:
        for kind, cd in blobs.items():
            if kind != 0 and not 0x1000 <= kind < 0x1005:
                continue
            hash_offset = struct.unpack_from('>I', cd, 16)[0]
            size, algorithm = struct.unpack_from('BB', cd, 36)
            digest = {1: 'sha1', 2: 'sha256', 3: 'sha256', 4: 'sha384'}[algorithm]
            for slot, content in ((1, z.read(info_member)), (3, z.read(resource_member))):
                assert cd[hash_offset - slot * size:hash_offset - (slot - 1) * size] == hashlib.new(digest, content).digest()[:size], 'Signature metadata mismatch: ' + binary
                special_slots_checked += 1
    if binary.startswith(app + '/Contents/MacOS/') or '/Still Helper' in binary:
        for _, blobs, _ in slices:
            entitlement = plistlib.loads(blobs[5][8:])
            assert entitlement.get('com.apple.security.cs.allow-jit') is True, 'Missing V8 JIT entitlement: ' + binary

report = {'archive': archive.name, 'sha256': hashlib.file_digest(archive.open('rb'), 'sha256').hexdigest(), 'native_binaries': len(cache), 'verified_code_pages': pages, 'verified_resources': resource_files, 'signature_metadata_slots': special_slots_checked, 'symlinks': len(links), 'version': root_info['CFBundleShortVersionString'], 'minimum_macos': root_info['LSMinimumSystemVersion'], 'runtime_executed_on_mac': False}
archive.with_name(archive.stem + '-verification.json').write_text(json.dumps(report, indent=2), 'utf-8')
print(json.dumps(report, indent=2))
