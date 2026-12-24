"""Prepare a local Windows x64 toolchain. Never installs into system Python."""
from __future__ import annotations

import argparse
import hashlib
from pathlib import Path
import sys
import tempfile
from urllib.request import urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent.parent
TARGET = ROOT / '.local' / 'fw'
# Windows amd64 wheel hashes from PyPI. Tree digest covers runtime files after
# extraction, excluding the installer-specific .dist-info directory and pycache.
PACKAGES = {
    'tool': ('ziglang',
             'https://files.pythonhosted.org/packages/9d/53/b15661c6f4442c0e1ec1223c17f7a47e5cc108cb171bbdadbc675479582d/ziglang-0.14.1-py3-none-win_amd64.whl',
             83574233, 'e4f7e089a44d5ce34181853a90cdb8456e63c6640f5d44b844a117055326c375',
             '4b886e3501566a646c74642a2269245e67ad84cd96ee4f5d313748e8ff29c563'),
    'arm': ('unicorn',
            'https://files.pythonhosted.org/packages/70/3d/de7be9bd1addabe6d8a1369381f8a080400c349850e978689c5e18287957/unicorn-2.1.4-cp37-abi3-win_amd64.whl',
            15943079, 'd7107500c64ce5c168fbff6bef9485b5db1350050036f4cea568650cf8bdbdf5',
            '250cbf8f8d05db4d327da0e15b7905d8308dc6c29f4f40ca007cf89cea050415')
}


def safe_folder(folder):
    if folder.is_symlink() or folder.is_junction():
        raise ValueError('FW_LINK_NOT_ALLOWED')
    if not folder.is_dir():
        raise ValueError('FW_MISSING_DIRECTORY')


def verify_tree(directory: Path, name: str, expected: str):
    safe_folder(directory)
    package = directory / name
    safe_folder(package)
    files = []
    for path in package.rglob('*'):
        if path.is_symlink() or path.is_junction():
            raise ValueError('FW_LINK_NOT_ALLOWED')
        if not path.is_dir() and '__pycache__' not in path.parts:
            files.append(path.relative_to(directory).as_posix())
    result = hashlib.sha256()
    for file in sorted(files):
        with (directory / file).open('rb') as data:
            result.update(file.encode('utf8') + b'\0' + hashlib.file_digest(data, 'sha256').digest())
    if result.hexdigest() != expected:
        raise ValueError('FW_PACKAGE_MISMATCH_' + name)


def install(check_only=False, wheels=None):
    for folder in (TARGET.parent, TARGET):
        if not check_only:
            folder.mkdir(exist_ok=True)
        safe_folder(folder)
    for dest, (name, url, size, sha, runtime) in PACKAGES.items():
        installed = TARGET / dest
        filename = url.rsplit('/', 1)[-1]
        if installed.exists() or installed.is_symlink() or check_only:
            verify_tree(installed, name, runtime)
            print('verified', filename)
            continue
        with tempfile.TemporaryDirectory(dir=TARGET) as td:
            # No package code is imported or executed during installation.
            source = wheels / filename if wheels else Path(td) / filename
            if not wheels:
                print('downloading', filename, flush=True)
                with urlopen(url, timeout=90) as resp, source.open('xb') as fp:
                    while chunk := resp.read(1 << 20):
                        fp.write(chunk)
                        if fp.tell() > size:
                            raise ValueError('FW_DOWNLOAD_TOO_LARGE')
            with source.open('rb') as fp:
                if source.stat().st_size != size or hashlib.file_digest(fp, 'sha256').hexdigest() != sha:
                    raise ValueError('FW_WHEEL_MISMATCH_' + name)
                with ZipFile(fp) as wheel:
                    stage = Path(td) / 'runtime'
                    wheel.extractall(stage)
            verify_tree(stage, name, runtime)
            stage.rename(installed)
            print('installed', filename)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true', help='verify only, never download')
    mode.add_argument('--wheels', type=Path, help='offline directory with both named wheels')
    args = parser.parse_args()
    if sys.platform != 'win32' or sys.maxsize < 2**32 or sys.version_info < (3, 12):
        parser.error('Windows x64 Python 3.12+ required')
    try:
        install(args.check, args.wheels)
    except (OSError, ValueError) as err:
        parser.exit(1, 'Local toolchain was not replaced. ' + str(err) + '\n')
