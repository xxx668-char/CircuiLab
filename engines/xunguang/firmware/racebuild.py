"""Rebuild trusted host and ARM training controllers from the same fixed-point source."""
import ctypes as ct
from math import pi
import os
from pathlib import Path
from shutil import copyfile
import struct
import subprocess

from .arm import ArmTarget, RCC
from .build import TOOLS, ZIG, ZIG_VERSION, SRC, hashes

SOURCES = ('race.c','race.h','race_target.c','f407.ld','racebuild.py')
COUNTS = 2048
PORT = 0x2001c000
TIMERS = (0x40000000,0x40000800)


def compile_training(directory, config):
    """Never run a build supplied in an imported project."""
    from sim.physics import config_for
    cfg = config_for(config)
    root = Path(directory).resolve()
    root.mkdir(exist_ok=False)
    if not ZIG.is_file():
        raise FileNotFoundError('ZIG_0.14.1_REQUIRED')
    for name in SOURCES:
        copyfile(SRC / name, root / name)
    params = dict(CIRC_UM=round(pi*cfg['wheelMm']*1000), TRACK_UM=round(1000*cfg['trackMm']),
                  FREE_SPEED=round(500*cfg['wheelMm']/60), COUNTS_PER_TURN=COUNTS,
                  SPEED=round(cfg['speedMmS']), YAW_GAIN=round(cfg['controlGain']*1000))
    (root/'race_config.h').write_text(''.join('#define %s %d\n' % x for x in params.items()),'ascii')
    env = dict(os.environ, TMP=str(TOOLS), TEMP=str(TOOLS),
               ZIG_GLOBAL_CACHE_DIR=str(TOOLS/'zig-cache'),
               ZIG_LOCAL_CACHE_DIR=str(TOOLS/'zig-local'))
    def zig(*args):
        proc = subprocess.run([str(ZIG),*args],cwd=root,env=env,timeout=120,
                              stdout=subprocess.PIPE,stderr=subprocess.STDOUT,
                              encoding='utf8',errors='replace',
                              creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        if proc.returncode or 'warning:' in proc.stdout.lower():
            (root/'build-error.log').write_text(proc.stdout[-3000:],'utf8')
            raise RuntimeError('TRAINING_COMPILER_ERROR')
        return proc.stdout.strip()
    if zig('version') != ZIG_VERSION:
        raise RuntimeError('WRONG_COMPILER_VERSION')
    cc = ['cc','-std=c11','-ffreestanding','-fno-stack-protector','-fno-builtin',
          '-g0','-Wextra','-Wall','-Werror','-Oz','-c']
    zig(*cc,'-target','x86_64-windows-gnu','-DXG_DESKTOP','race.c','-o','host.obj')
    zig('lld-link','/dll','/noentry','/nodefaultlib','/timestamp:0','/out:race.dll',
        '/machine:x64','host.obj')
    for unit in ('race','race_target'):
        zig(*cc,'-target','thumb-freestanding-eabi','-mcpu=cortex_m4','-mfloat-abi=soft',
            unit+'.c','-o',unit+'.o')
    zig('ld.lld','-T','f407.ld','race.o','race_target.o','-o','race.elf')
    zig('objcopy','-O','binary','race.elf','race.bin')
    # The report directory is exported. Do not ship compiler intermediates.
    for name in ('race.lib','host.obj','race.o','race_target.o'):
        (root/name).unlink(missing_ok=True)
    source = hashes(SRC,SOURCES)
    if hashes(root,SOURCES) != source:
        raise RuntimeError('TRAINING_SOURCE_CHANGED')
    return dict(source=source,compiler='zig '+ZIG_VERSION,params=params,
                sha256=hashes(root,('race_config.h','race.dll','race.elf','race.bin')),
                simulationOnly=True,verifiedOnHardware=False)


class TrainingController:
    """One training session. Build once, replay matched inputs on both backends."""
    def __init__(self, root, cfg):
        self.root = Path(root).resolve()
        self.build = compile_training(self.root,cfg)
        if hashes(self.root,self.build['sha256']) != self.build['sha256']:
            raise RuntimeError('TRAINING_FIRMWARE_CHANGED')
        self.dll = ct.CDLL(str(self.root/'race.dll'))
        self.dll.race_step.argtypes = [ct.POINTER(ct.c_int32),ct.c_uint,ct.c_uint,ct.c_uint,
                                       ct.c_int,ct.c_uint,ct.c_uint]
        self.dll.race_step.restype = None
        self.cpu = ArmTarget(self.root/'race.elf')
        if self.cpu.elf_digest != self.build['sha256']['race.elf']:
            raise RuntimeError('TRAINING_IMAGE_MISMATCH')
        self.reset('native')

    def reset(self, mode):
        if mode not in ('native','mcu'):
            raise ValueError('TRAINING_BACKEND')
        self.mode = mode
        if mode == 'native':
            self.state = (ct.c_int32*20)()
            return
        cpu = self.cpu
        cpu.reset()
        if cpu.read(RCC+0x40) & 7 != 7:
            raise RuntimeError('ENCODER_CLOCK')
        for addr in TIMERS:
            if any(cpu.read(addr+offset)!=n for offset,n in (
                    (0,1),(0x2c,65535),(0x18,0x0101),(8,3),(0x20,0x11))):
                raise RuntimeError('ENCODER_SETUP')

    def step(self, bits, left, right, gyro, ready, policy):
        if not (0<=bits<32 and 0<=left<65536 and 0<=right<65536 and
                -32768<=gyro<=32767 and ready in (0,1) and policy in range(4)):
            raise ValueError('TRAINING_SIGNAL')
        if self.mode=='native':
            s = self.state
            self.dll.race_step(s,bits,left,right,gyro,ready,policy)
            return s[0],s[1],s[2],s[13],s[11],s[12],s[7],s[8],s[14]
        cpu = self.cpu
        cpu.write(TIMERS[0]+0x24,left)
        cpu.write(TIMERS[1]+0x24,right)
        cpu.core.mem_write(PORT,struct.pack('<iII',gyro,ready,policy))
        a,b = cpu.step(bits)
        state = struct.unpack('<7i',cpu.core.mem_read(PORT+12,28))
        return round(a*1000),round(b*1000),*state

    def close(self):
        self.cpu.close()
        if self.dll is not None:
            import _ctypes
            _ctypes.FreeLibrary(self.dll._handle)
            self.dll = None
