"""Replay the actual ELF against independent pin-level expectations.

Use --fault-builds to compile mutant ELFs in isolation, never in the project.
"""
import argparse
import importlib.util
import json
from pathlib import Path
import shutil
import tempfile

from .arm import ArmTarget
from .bridge import Controller
from .build import OUT, SRC, TOOLS, FILES, ZIG, digest
from .renode import VirtualTarget


def require(condition, name):
    if not condition:
        raise ValueError(name)


def mutants(mode):
    """Build three disjoint test images. None can enter the trusted image cache."""
    variants = {
        'wrongPin': ('| 0x22u;', '| 0x23u;'),  # TIM3 disabled on PB0
        'wrongPwm': ('= 15; // PSC', '= 31; // PSC'),  # Half-frequency
        'staticDuty': ('drive(state.left, state.right);', 'drive(0,1000);')
    }
    results = {}
    target = ArmTarget if mode == 'mcu' else VirtualTarget
    for name, (old, new) in variants.items():
        with tempfile.TemporaryDirectory(dir=TOOLS) as tmp:
            root = Path(tmp)
            src = root / 'variants'
            src.mkdir()
            for file in FILES:
                shutil.copyfile(SRC / file, src / file)
            path = src / 'target.c'
            original = path.read_text('utf-8')
            require(original.count(old) == 1, 'MUTANT_SOURCE_DRIFT')
            path.write_text(original.replace(old,new), 'utf-8')
            spec = importlib.util.spec_from_file_location('fault_build', src / 'build.py')
            builder = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(builder)
            builder.ZIG = ZIG
            builder.TOOLS = TOOLS
            builder.compile_dual(root, .25, .16)
            elf = root / 'follower.elf'
            cpu = target(elf)
            try:
                code = None
                pair = None
                try:
                    pair = cpu.step(4)
                except RuntimeError as error:
                    code = str(error)
                if name == 'wrongPin':
                    require(code == 'PB0_PB1_ALTERNATE_FUNCTION' or
                            pair and pair[0] == 0 < pair[1], 'PIN_FAULT_MISSED')
                if name == 'wrongPwm':
                    require(code == 'PWM_BAD_PERIOD', 'PWM_FAULT_MISSED')
                if name == 'staticDuty':
                    require(pair == (0., 1.), 'DC_LEVELS_MISREAD')
                results[name] = dict(ok=True, elf=digest(elf), code=code, output=pair)
            finally:
                cpu.close()
    return results


def replay(directory, mode='mcu', fault_builds=False):
    checks, rows = [], []

    def check(name, ok):
        require(ok, name)
        checks.append(dict(name=name, ok=True))

    with Controller(mode,directory) as dut, Controller('native',directory) as ref:
        elf = dut.cpu.elf_digest
        expected = dut.info['sha256']['follower.elf']
        check('ELF_SHA256', elf == expected == digest(directory / 'follower.elf'))
        check('BINARY_SHA256', dut.info['sha256']['follower.bin'] == digest(directory / 'follower.bin'))
        # One-hot signals expose crossed channels. Include full loss and recovery.
        sequence = [4,1,4,2,4,8,4,16,4,4,4] + [0]*12 + list(range(1,32))
        for mask in sequence:
            expected, actual = ref.step(mask), dut.step(mask)
            record = dut.cpu.last
            rows.append(dict(**record, pwm=actual, reference=expected))
        tolerance = 0 if mode == 'mcu' else .005
        check('C_REFERENCE', all(abs(a-b) <= tolerance for r in rows
                                 for a,b in zip(r['pwm'],r['reference'])))
        check('CONTROL_PERIOD', all(r['t1'] - r['t0'] == 10_000_000 for r in rows)
              and all(x['t1'] == y['t0'] for x,y in zip(rows,rows[1:])))
        check('CENTER', rows[0]['pwm'][0] > 0 and
              abs(rows[0]['pwm'][0]-rows[0]['pwm'][1]) <= tolerance)
        check('LEFT', all(rows[i]['pwm'][0] < rows[i]['pwm'][1] for i in (1,3)))
        check('RIGHT', all(rows[i]['pwm'][0] > rows[i]['pwm'][1] for i in (5,7)))
        check('LOSS_STOP', all(r['pwm'] == (0.,0.) for r in rows[20:23]))
        check('RECOVERY', max(rows[23]['pwm']) > 0)
        for i in (0,1):
            edges = rows[9]['edges'][i]
            rises = [t for t,v in edges if v]
            check('PWM_CH'+str(i+3), len(rises)>=9 and all(
                abs(y-x-1_000_000)<=5000 for x,y in zip(rises,rises[1:])))
        dut.reset()
        check('RESET_DARK', dut.step(0) == (0.,0.))

    report = dict(mode=mode, ok=True, elf=elf, checks=checks, cases=len(rows),
                  periodNs=1_000_000, controlPeriodNs=10_000_000,
                  engine=('Unicorn 2.1.4 Cortex-M4 + XG GPIO/SysTick/TIM3'
                          if mode == 'mcu' else 'Renode 1.17.1 STM32F4'),
                  cycleAccurate=False, hardwareVerified=False)
    if fault_builds:
        report['mutants'] = mutants(mode)
        check('MUTANT_IDENTITY', len(set([elf]+[r['elf'] for r in report['mutants'].values()]))==4)
    return report, rows


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--directory', type=Path, default=OUT)
    parser.add_argument('--evidence', type=Path)
    parser.add_argument('--mode', choices=('mcu','renode'), default='mcu')
    parser.add_argument('--fault-builds', action='store_true')
    args = parser.parse_args()
    result, rows = replay(args.directory, args.mode, args.fault_builds)
    if args.evidence:
        with args.evidence.open('x', encoding='utf-8') as output:
            json.dump(dict(**result, waveforms=rows),output, separators=(',',':'))
    print(json.dumps(result))


if __name__ == '__main__':
    main()
