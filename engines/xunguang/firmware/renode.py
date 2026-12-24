"""Exclusive, transient Renode process. No monitor server or physical device access."""
from __future__ import annotations

from pathlib import Path
import os
import secrets
import shutil
import socket
import struct
import subprocess
import tempfile
import time

from .build import SRC, TOOLS, digest

FRAME = struct.Struct('<QQBBH')
STEP_NS = 10_000_000


def _receive(sock, size):
    buf = bytearray()
    while len(buf) < size:
        chunk = sock.recv(size - len(buf))
        if not chunk:
            raise ConnectionError('MCU_BRIDGE_LOST')
        buf += chunk
    return buf


def _drive(level, events, t0, t1, direction):
    """Average last 6 ms of pin levels, excluding the update boundary."""
    begin = t1 - 6_000_000
    prior = t0
    high = 0
    rising = []
    for timestamp, value in events:
        if not prior <= timestamp <= t1 or level == value:
            raise RuntimeError('INVALID_GPIO_SEQUENCE')
        if level:
            high += max(0, timestamp - max(prior, begin))
        if value and timestamp >= begin:
            rising.append(timestamp)
        prior, level = timestamp, value
    if level:
        high += t1 - max(prior, begin)
    duty = high / (t1 - begin)
    if direction not in (0, 1, 2):
        raise RuntimeError('INVALID_DIRECTION')
    if 0 < duty < 1 and (len(rising) < 4 or any(abs(y-x-1_000_000) > 5000 for x,y in zip(rising,rising[1:]))):
        raise RuntimeError('PWM_BAD_PERIOD')
    return duty * (0, 1, -1)[direction]


class VirtualTarget:
    def __init__(self, elf):
        home = TOOLS / 'renode'
        exe = home / 'Renode.exe'
        if not exe.is_file():
            raise FileNotFoundError('RENODE_1.17.1_REQUIRED')
        self.temp = tempfile.TemporaryDirectory(dir=TOOLS)
        folder = Path(self.temp.name)
        self.process = self.sock = self.log = None
        self.since = None
        self.frames = 0
        self.elf_digest = digest(elf)
        try:
            shutil.copyfile(elf, folder / 'follower.elf')
            if digest(folder / 'follower.elf') != self.elf_digest:
                raise RuntimeError('ELF_MISMATCH')
            shutil.copyfile(SRC / 'Follower.cs', folder / 'Follower.cs')
            self._launch(home, exe, folder)
        except BaseException:
            self.close()
            raise

    def _launch(self, home, exe, folder):
        platform = (home / 'platforms/cpus/stm32f4.repl').read_text(encoding='utf-8')
        for old, new in [('size: 0x200000','size: 0x100000'),
                         ('size: 0x00040000','size: 0x00020000'),
                         ('systickFrequency: 72000000','systickFrequency: 16000000'),
                         ('frequency: 10000000','frequency: 16000000')]:
            if old not in platform:
                raise RuntimeError('UNSUPPORTED_F4_PLATFORM')
            platform = platform.replace(old,new)
        (folder / 'xg.repl').write_text(platform, encoding='utf-8')
        (folder / 'xg.resc').write_text(
            'mach create "xg"\n'
            'machine LoadPlatformDescription @xg.repl\n'
            'sysbus LoadELF @follower.elf\n'
            'include @Follower.cs\n'
            'emulation XgFollow\n'
            'quit\n', encoding='ascii')
        with socket.socket(socket.AF_INET) as server:
            server.bind(('127.0.0.1', 0))
            server.listen(1)
            server.settimeout(.25)
            token = secrets.token_hex(20)
            env = {k:v for k,v in os.environ.items() if k.upper() in
                   ('SYSTEMROOT','PATH','COMSPEC','WINDIR','PROCESSOR_ARCHITECTURE')}
            env.update(TMP=str(folder), TEMP=str(folder), XG_TOKEN=token,
                       XG_PORT=str(server.getsockname()[1]), APPDATA=str(folder),
                       LOCALAPPDATA=str(folder), USERPROFILE=str(folder), HOME=str(folder))
            self.log = open(folder / 'output.log', 'w+b')
            self.process = subprocess.Popen(
                [str(exe), '--disable-xwt', '--console', '--plain', 'xg.resc'], cwd=folder,
                stdin=subprocess.PIPE, stdout=self.log, stderr=subprocess.STDOUT,
                creationflags=subprocess.CREATE_NO_WINDOW | subprocess.BELOW_NORMAL_PRIORITY_CLASS,
                env=env)
            stop = time.monotonic() + 35
            while self.process.poll() is None and time.monotonic() < stop:
                try:
                    self.sock, _ = server.accept()
                    break
                except TimeoutError:
                    continue
            if not self.sock:
                raise RuntimeError('RENODE_START_FAILED ' +
                                   (folder / 'output.log').read_text('utf-8', errors='replace')[-1500:])
            self.sock.settimeout(10)
            self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            if _receive(self.sock, len(token)) != token.encode():
                raise PermissionError('UNEXPECTED_MCU_CONNECTION')

    def reset(self):
        if self.frames:
            self.sock.sendall(bytes([32]))
            if _receive(self.sock, 1) != bytes([32]):
                raise RuntimeError('MCU_RESET_ERROR')
            self.since = None
            self.frames = 0

    def step(self, mask):
        self.sock.sendall(bytes([mask]))
        a,b,level,direction,count = FRAME.unpack(_receive(self.sock, FRAME.size))
        if count > 150 or b-a != STEP_NS or (self.since is not None and self.since != a):
            raise RuntimeError('MCU_TIME_OR_OVERFLOW')
        self.since = b
        words = struct.unpack('<'+'Q'*count, _receive(self.sock, count*8))
        edges = [[],[]]
        for word in words:
            edges[(word >> 1) & 1].append((word >> 2, word & 1))
        self.last = dict(mask=mask, t0=a, t1=b, levels=level, direction=direction, edges=edges)
        self.frames += 1
        return tuple(_drive((level>>i)&1, edges[i], a,b,(direction>>(2*i))&3) for i in (0,1))

    def close(self):
        if self.sock:
            self.sock.close()
        if self.process:
            try:
                self.process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=3)
            self.process.stdin.close()
        if self.log:
            self.log.close()
        self.temp.cleanup()
