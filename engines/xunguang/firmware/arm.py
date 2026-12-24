"""Instruction-in-the-loop for one defined STM32F407VG configuration.

Unicorn runs the ELF's reset handler and actual interrupt code. A deliberately
small timing model drives SysTick, GPIO and TIM3. Unsupported configurations
are rejected. This validates firmware logic, not ISR execution time or hardware.
"""
import struct
import sys
from pathlib import Path

from .build import TOOLS, digest
from .renode import STEP_NS, _drive

FLASH, SRAM = 0x08000000, 0x20000000
RCC, GPIOD, GPIOB = 0x40023800, 0x40020c00, 0x40020400
TIM3, SYSTICK, VTOR = 0x40000400, 0xe000e010, 0xe000ed08
CLOCK = 16_000_000
PT_LOAD = 1
PINS = (0, 1, 2, 3, 6)


def _image(path):
    elf = path.read_bytes()
    if elf[:6] != b'\x7fELF\x01\x01' or elf[18:20] != b'\x28\0':
        raise ValueError('ARM_ELF_REQUIRED')
    entry, phoff = struct.unpack_from('<II', elf, 24)
    size, count = struct.unpack_from('<HH', elf, 42)
    image = bytearray()
    for i in range(count):
        kind, offset, addr, pa, n, length, _, _ = struct.unpack_from('<8I', elf, phoff + i * size)
        if kind != PT_LOAD:
            continue
        if addr == SRAM and n == 0 and length <= 128 * 1024:
            continue
        if addr != pa or addr < FLASH or addr + length > FLASH + 1024 * 1024 or n != length:
            raise ValueError('ELF_SEGMENT_RANGE')
        pos = addr - FLASH
        if pos < len(image) or offset + n > len(elf):
            raise ValueError('ELF_SEGMENT_OVERLAP')
        image.extend(bytes(pos - len(image)))
        image.extend(elf[offset:offset+n])
    if bytes(image) != path.with_suffix('.bin').read_bytes():
        raise ValueError('ELF_BIN_MISMATCH')
    stack, reset = struct.unpack_from('<II', image)
    if reset != entry or stack != SRAM + 128 * 1024 or not (entry & 1):
        raise ValueError('ELF_VECTOR_MISMATCH')
    return bytes(image), stack, reset


class ArmTarget:
    """GPIO-level adapter for this board only. Time units are integer ns."""
    def __init__(self, elf: Path):
        site = TOOLS / 'arm'
        if site.is_dir() and str(site) not in sys.path:
            sys.path.insert(0, str(site))
        import unicorn as uc
        import unicorn.arm_const as arm
        if uc.__version__ != '2.1.4':
            raise RuntimeError('UNICORN_2.1.4_REQUIRED')
        self.uc, self.arm = uc, arm
        self.elf_digest = digest(elf)
        self.image, self.sp, self.entry = _image(elf)
        self.reset()

    def read(self, addr):
        return int.from_bytes(self.core.mem_read(addr,4), 'little')

    def write(self, addr, value):
        self.core.mem_write(addr, int(value).to_bytes(4, 'little'))

    def reset(self):
        uc, arm = self.uc, self.arm
        cpu = self.core = uc.Uc(uc.UC_ARCH_ARM, uc.UC_MODE_THUMB | uc.UC_MODE_MCLASS)
        cpu.ctl_set_cpu_model(arm.UC_CPU_ARM_CORTEX_M4)
        rw = uc.UC_PROT_READ | uc.UC_PROT_WRITE
        cpu.mem_map(FLASH, 1024 * 1024, uc.UC_PROT_READ | uc.UC_PROT_EXEC)
        cpu.mem_map(SRAM, 128 * 1024, rw)
        for page in (0x40020000, 0x40023000, 0x40000000, 0xe000e000):
            cpu.mem_map(page, 4096, rw)
        cpu.mem_write(FLASH, self.image)
        cpu.reg_write(arm.UC_ARM_REG_SP, self.sp)
        # Advance the actual reset handler to its first idle instruction.
        wfi = self.image.find(b'\x30\xbf', (self.entry & ~1) - FLASH)
        if wfi < 0:
            raise RuntimeError('NO_WFI')
        self.idle = FLASH + wfi
        self.run(self.entry)
        if (self.read(VTOR) != FLASH or self.read(SYSTICK) & 7 != 7
                or (self.read(SYSTICK + 4) + 1) * 1_000_000_000 != CLOCK * STEP_NS):
            raise RuntimeError('SYSTICK_CONFIG')
        self.systick_handler = self.read(FLASH + 15 * 4)
        self.frames = 0
        self.ccr = [0,0]
        self.t_ns = 0
        self.last = None

    def run(self, address):
        if not FLASH < address < FLASH + len(self.image) or address % 2 == 0:
            raise RuntimeError('FIRMWARE_PC_RANGE')
        cpu, reg = self.core, self.arm
        cpu.emu_start(address, self.idle, count=5000)
        if cpu.reg_read(reg.UC_ARM_REG_PC) != self.idle or cpu.reg_read(reg.UC_ARM_REG_SP) != self.sp:
            raise RuntimeError('FIRMWARE_DID_NOT_RETURN')

    def step(self, mask):
        if self.read(RCC+0x30) & 10 != 10 or self.read(RCC+0x40) & 2 != 2:
            raise RuntimeError('GPIO_OR_TIM_CLOCK_DISABLED')
        mode = self.read(GPIOD)
        if mode & 0xff30ff != 0x550000:
            raise RuntimeError('PD_MODE')
        # External digital sensors drive IDR, active low. The controller has no
        # access to any path, vehicle state, expected response or native DLL.
        self.write(GPIOD + 0x10, sum(1<<p for i,p in enumerate(PINS) if not mask & (1<<i)))
        self.core.reg_write(self.arm.UC_ARM_REG_LR, self.idle | 1)
        self.run(self.systick_handler)
        # BSRR is a write-only GPIO set/reset latch.
        bits = self.read(GPIOD + 0x18)
        odr = (self.read(GPIOD + 0x14) & ~(bits >> 16)) | (bits & 0xffff)
        self.write(GPIOD + 0x14, odr)
        self.write(GPIOD + 0x18, 0)
        direction = (odr >> 8) & 15
        if self.read(GPIOB) & 15 != 10 or self.read(GPIOB + 0x20) & 255 != 0x22:
            raise RuntimeError('PB0_PB1_ALTERNATE_FUNCTION')
        if (self.read(TIM3) & 0xff != 0x81 or self.read(TIM3+0x1c) != 0x6868
                or self.read(TIM3+0x20) != 0x1100):
            raise RuntimeError('UNSUPPORTED_PWM_MODE')
        ticks = self.read(TIM3 + 0x2c) + 1
        divider = self.read(TIM3 + 0x28) + 1
        if CLOCK != ticks * divider * 1000:
            raise RuntimeError('PWM_BAD_PERIOD')
        ns_per_tick = 1_000_000_000 * divider // CLOCK
        period = ns_per_tick * ticks
        # At t0 the CPU samples input. Preloaded compare values take effect
        # on the next timer wrap. Capture edges at the GPIO pins, not an
        # internal control variable, then use the common waveform decoder.
        a, b = self.t_ns, self.t_ns + STEP_NS
        edges = [[],[]]
        initial = 0
        for i in (0,1):
            new = self.read(TIM3 + 0x3c + 4*i)
            if new > ticks:
                raise RuntimeError('PWM_RANGE')
            prev = self.ccr[i]
            level = int(prev >= ticks)
            initial |= level << i
            for t in range(a,b,period):
                compare = prev if t == a else new
                if bool(compare) != bool(level):
                    level = int(compare != 0)
                    edges[i].append((t,level))
                if 0 < compare < ticks:
                    level = 0
                    edges[i].append((t + compare * ns_per_tick, level))
            self.ccr[i] = new
        self.t_ns = b
        self.last = dict(mask=mask,t0=a,t1=b,levels=initial,direction=direction,edges=edges)
        self.frames += 1
        return tuple(_drive((initial>>i)&1,edges[i],a,b,(direction>>(2*i))&3) for i in (0,1))

    def close(self):
        self.core = None
