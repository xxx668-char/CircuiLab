"""Offline, version-locked dual build. No probe, network or global installer."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile

SRC = Path(__file__).resolve().parent
TOOLS = Path(os.environ.get('XG_FW_ROOT', SRC.parent / '.local/fw')).resolve()
OUT = TOOLS / 'out'
ZIG = TOOLS / 'tool' / 'ziglang' / 'zig.exe'
FILES = ('control.c', 'control.h', 'target.c', 'f407.ld', 'build.py')
OUTPUTS = ('follower.elf', 'follower.bin', 'control.dll', 'settings.h')
ZIG_VERSION = '0.14.1'


def digest(path: Path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def hashes(root, names):
    return {name: digest(root / name) for name in names}


def key(speed, gain):
    if not (0.12 <= speed <= 0.34 and 0.08 <= gain <= 0.25):
        raise ValueError('FIRMWARE_PARAMS_OUT_OF_RANGE')
    cfg = dict(speed=speed, gain=gain, source=hashes(SRC, FILES),
               chip='STM32F407VG', compiler='zig ' + ZIG_VERSION)
    return cfg, hashlib.sha256(json.dumps(cfg, sort_keys=True).encode()).hexdigest()


def verify(folder):
    """Never load a foreign DLL based only on the supplied manifest."""
    info = json.loads((folder / 'build.json').read_text('utf-8'))
    cfg, uid = key(info['speed'], info['gain'])
    trusted = TOOLS / 'cache' / uid
    if (not all(info.get(k) == v for k, v in cfg.items())
            or info.get('id') != uid or not (trusted / 'build.json').exists()
            or info != json.loads((trusted / 'build.json').read_text('utf-8'))
            or hashes(folder, FILES) != cfg['source']
            or hashes(trusted, FILES) != cfg['source']
            or hashes(folder, OUTPUTS) != info['sha256']
            or hashes(trusted, OUTPUTS) != info['sha256']):
        raise ValueError('FIRMWARE_INVALID_OR_STALE')
    return trusted, info


def compile_dual(root, speed, gain):
    if not ZIG.is_file():
        raise FileNotFoundError('ZIG_0.14.1_REQUIRED')
    env = dict(os.environ, TMP=str(TOOLS), TEMP=str(TOOLS),
               ZIG_GLOBAL_CACHE_DIR=str(TOOLS / 'zig-cache'),
               ZIG_LOCAL_CACHE_DIR=str(TOOLS / 'zig-local'))
    commands = []

    def run(*args):
        commands.append('zig ' + ' '.join(args))
        proc = subprocess.run([str(ZIG), *args], cwd=root, env=env, timeout=120,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              encoding='utf-8', errors='replace',
                              creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if proc.returncode or 'warning:' in proc.stdout.lower():
            raise RuntimeError(f'{commands[-1]}\n{proc.stdout[-1800:]}')
        return proc.stdout.strip()

    if run('version') != ZIG_VERSION:
        raise RuntimeError('WRONG_COMPILER_VERSION')
    for name in FILES:
        shutil.copyfile(SRC / name, root / name)
    # Motor model linear after 5% dead zone. 120 mm track, 0.5 m/s no-load.
    cruise = round(50 + 1900 * speed)
    steer = round(gain * 1140)
    (root / 'settings.h').write_text(
        f'#define XG_CRUISE {cruise}\n#define XG_STEER {steer}\n', encoding='ascii')
    cc = ['cc', '-std=c11', '-ffreestanding', '-fno-stack-protector', '-fno-builtin',
          '-g0', '-Wall', '-Wextra', '-Werror', '-Oz', '-c']
    run(*cc, '-target', 'x86_64-windows-gnu', '-DXG_DESKTOP', 'control.c', '-o', 'host.obj')
    run('lld-link', '/dll', '/noentry', '/nodefaultlib', '/timestamp:0',
        '/out:control.dll', '/machine:x64', 'host.obj')
    for unit in ('control', 'target'):
        run(*cc, '-target', 'thumb-freestanding-eabi', '-mcpu=cortex_m4',
            '-mfloat-abi=soft', unit+'.c', '-o', unit+'.o')
    run('ld.lld', '-T', 'f407.ld', 'control.o', 'target.o', '-o', 'follower.elf')
    run('objcopy', '-O', 'binary', 'follower.elf', 'follower.bin')
    elf = (root / 'follower.elf').read_bytes()
    raw = (root / 'follower.bin').read_bytes()
    sp, entry = struct.unpack_from('<II', raw)
    if not (elf[:6] == b'\x7fELF\x01\x01' and elf[18:20] == b'\x28\0'
            and 64 < len(raw) < 1048576 and sp == 0x20020000
            and entry & 1 and entry == struct.unpack_from('<I', elf, 24)[0]
            and 0x08000040 < entry < 0x08000000 + len(raw)):
        raise ValueError('F407_LAYOUT_ERROR')
    return commands


def build(directory=OUT, speed=.25, gain=.16):
    cfg, uid = key(speed, gain)
    cache = TOOLS / 'cache'
    cache.mkdir(parents=True, exist_ok=True)
    trusted = cache / uid
    if not trusted.is_dir():
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            d = Path(temp)
            work = d / 'build'
            work.mkdir()
            cmds = compile_dual(work, speed, gain)
            if hashes(work, FILES) != cfg['source']:
                raise RuntimeError('SOURCE_CHANGED_DURING_BUILD')
            info = dict(cfg, id=uid, commands=cmds, sha256=hashes(work, OUTPUTS),
                        controlPeriodMs=10, pins={'sensors':['PD0','PD1','PD2','PD3','PD6'],
                            'direction':['PD8','PD9','PD10','PD11'], 'pwm':['PB0','PB1']},
                        verifiedOnHardware=False)
            (work / 'build.json').write_text(json.dumps(info, indent=2), encoding='utf-8')
            try:
                work.rename(trusted)
            except FileExistsError:
                pass  # A concurrent identical build won. Verify before using it.
    _, info = verify(trusted)
    dest = Path(directory).resolve()
    if dest in (SRC, TOOLS, cache, trusted) or dest.is_relative_to(cache):
        raise ValueError('INVALID_BUILD_DESTINATION')
    dest.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest) as temp:
        for name in (*FILES, *OUTPUTS, 'build.json'):
            p = Path(temp) / name
            shutil.copyfile(trusted / name, p)
            p.replace(dest / name)
    return verify(dest)[1]


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path, default=OUT)
    parser.add_argument('--speed', type=float, default=.25)
    parser.add_argument('--gain', type=float, default=.16)
    print(json.dumps(build(**{'directory' if k == 'out' else k:v
                              for k,v in vars(parser.parse_args()).items()})))
