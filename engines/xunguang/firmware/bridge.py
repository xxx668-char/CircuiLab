"""10 ms line follower step protocol. A controller never sees ground truth."""
from __future__ import annotations

import ctypes as c
from pathlib import Path

from .build import OUT, verify


class _Follower(c.Structure):
    _fields_ = [('previous', c.c_int), ('left', c.c_int),
                ('right', c.c_int), ('missed', c.c_uint)]


class Controller:
    """bit 0..4 = left to right, black is 1. Each result is signed duty."""
    def __init__(self, mode='native', directory=None):
        self.mode = mode
        self.directory, self.info = verify(Path(directory or OUT))
        self.closed = False
        self.ticks = 0
        if mode == 'native':
            self.lib = c.CDLL(str(self.directory / 'control.dll'))
            self.lib.tick.argtypes = [c.POINTER(_Follower), c.c_uint]
            self.lib.tick.restype = None
            self.state = _Follower()
        elif mode == 'mcu':
            from .arm import ArmTarget
            self.cpu = ArmTarget(self.directory / 'follower.elf')
        elif mode == 'renode':
            from .renode import VirtualTarget
            self.cpu = VirtualTarget(self.directory / 'follower.elf')
        else:
            raise ValueError('UNKNOWN_CONTROLLER')

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def close(self):
        if not self.closed and self.mode != 'native':
            self.cpu.close()
        self.closed = True

    def reset(self):
        if self.closed:
            raise RuntimeError('CONTROLLER_CLOSED')
        if self.mode == 'native':
            self.state = _Follower()
        else:
            self.cpu.reset()
        self.ticks = 0

    def step(self, bits):
        if self.closed:
            raise RuntimeError('CONTROLLER_CLOSED')
        if not isinstance(bits, int) or not 0 <= bits < 32:
            raise ValueError('INVALID_SENSOR_MASK')
        if self.mode == 'native':
            self.lib.tick(c.byref(self.state), bits)
            pair = self.state.left / 1000, self.state.right / 1000
        else:
            pair = self.cpu.step(bits)
        self.ticks += 1
        return pair
