"""Bounded native gain search on calibration lanes absent from the acceptance set."""
from pathlib import Path
from tempfile import TemporaryDirectory

from .physics import Case
from .runner import run


CALIBRATION = (
    Case('cal-right', -4, seed=82031),
    Case('cal-left', 8, seed=92131, group='motorGain', factor=.94),
    Case('cal-left', -8, seed=4331, group='friction', factor=.93),
    Case('cal-right', 4, seed=71231, group='threshold', factor=1.07)
)


def candidates(base):
    # Match the effective integer coefficient in generated settings.h.
    seen, gains = set(), []
    for trial in (base, .8*base, 1.2*base, .11, .20, .15):
        gain = min(.25, max(.08, round(trial, 6))) if gains else trial
        key = round(gain*1140)
        if key not in seen:
            seen.add(key)
            gains.append(gain)
        if len(gains) >= 4:
            break
    return gains


def rank(row):
    return (-row['passed'], row['p95Mm'], row['elapsedMs'], row['turnVariation'])


def search(cfg, cad, folder, emit):
    # Do not build from user input paths or alter the project's baseline.
    from firmware.build import TOOLS, build
    from firmware.bridge import Controller
    values = candidates(cfg['controlGain'])
    rows = []
    for idx, gain in enumerate(values):
        with TemporaryDirectory(dir=TOOLS, prefix='tune-') as temp:
            path = folder
            if idx:
                path = Path(temp)
                build(path, cfg['speedMmS']/1000., gain)
            with Controller(mode='native', directory=path) as ctl:
                tests = [run(ctl, {**cfg, 'controlGain': gain}, case, cad=cad)
                         for case in CALIBRATION]
                trial_id = ctl.info['id']
        passed = sum(c['ok'] for c in tests)
        row = dict(controlGain=gain, firmwareId=trial_id, cases=tests, total=len(tests),
                   ok=passed==len(tests), passed=passed,
                   p95Mm=max(c['p95Mm'] for c in tests),
                   elapsedMs=sum(c['elapsedMs'] for c in tests),
                   turnVariation=round(sum(c['turnVariation'] for c in tests),6))
        rows.append(row)
        emit(dict(type='progress',done=idx+1,total=len(values),row=row))
    best = min(rows, key=rank)
    improved = best['ok'] and rank(best)<rank(rows[0])
    return dict(ok=best['ok'], rows=rows, improved=improved,
                baselineGain=values[0], recommendedGain=best['controlGain'] if improved else values[0],
                criterion=['passed:desc','worstP95Mm:asc','totalElapsedMs:asc','totalTurnVariation:asc'])
