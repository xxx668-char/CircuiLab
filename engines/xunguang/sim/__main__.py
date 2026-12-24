"""One request from stdin, one stream of JSON lines on stdout."""
from hashlib import sha256
import json
from pathlib import Path
import sys
from math import isfinite

from .course import Course
from .physics import MODEL, Case, config_for, validate_cad
from .evaluation import RULES, RULE_HASH, CYCLE_MS, benchmark_cases, verdict
from .runner import run


def output(event):
    print(json.dumps(event, allow_nan=False, ensure_ascii=True, separators=(',', ':')), flush=True)


def read_case(req):
    track = req.get('track', 's')
    fault = req.get('fault', 'none')
    if track not in RULES['tracks'] or fault not in ('none','reverse','cut','white'):
        raise ValueError('SIM_UNKNOWN_SCENE')
    mm, seed = req.get('offsetMm', 0), req.get('seed', 42)
    if type(mm) not in (int,float) or not isfinite(mm) or abs(mm)>20:
        raise ValueError('SIM_START_OUT_OF_RANGE')
    if type(seed) is not int or not 0<=seed<2**32:
        raise ValueError('SIM_INVALID_SEED')
    return Case(track, offset=mm, seed=seed, fault=fault)


def negative_cases():
    return [Case('straight', 12, fault='reverse'), Case('straight', fault='cut'),
            Case('straight', fault='white'), Case('straight', 12)]


def validate_negative(rows):
    # Reject a test harness where every run fails, including the clean control.
    reverse, cut, white, control = rows
    wrong = reverse['firstFault']
    return dict(
        reverse=not reverse['ok'] and wrong['bits'] != wrong['physicalBits']
                and wrong['right']>wrong['left'] and reverse['maxMm']>12,
        cut=cut['code']=='TIMEOUT' and cut['stopMs'] is not None and
            cut['firstFault']['commandLeft']>0 and 0 < cut['driftMm'] < 150,
        white=white['code']=='TIMEOUT' and white['stopMs'] is not None and
              white['firstFault']['physicalBits']!=0 and 0 < white['driftMm'] < 150,
        control=control['ok'])


def request(req, emit=output):
    if not isinstance(req, dict):
        raise ValueError('SIM_INVALID_REQUEST')
    allowed = {'mode','suite','live','config','cadMetrics','track','buildDir','fault','offsetMm','seed'}
    if req.keys() - allowed:
        raise ValueError('SIM_UNKNOWN_FIELD')
    mode, suite = req.get('mode','native'), req.get('suite','single')
    live = req.get('live',False)
    if mode not in ('native','mcu') or suite not in ('single','full','faults','tune') or type(live) is not bool:
        raise ValueError('SIM_INVALID_MODE')
    cfg = config_for(req.get('config',{}))
    cad = validate_cad(cfg, req.get('cadMetrics'))
    if suite=='single':
        scenes = [read_case(req)]
    elif suite=='full':
        if cfg['speedMmS'] != RULES['targetMmS']:
            raise ValueError('SIM_BENCHMARK_REQUIRES_250_MM_S')
        scenes = list(benchmark_cases())
    elif suite=='tune':
        if mode != 'native':
            raise ValueError('SIM_TUNE_ONLY_NATIVE')
        from .tuning import search
        scenes = []
    else:
        scenes = negative_cases()
    from firmware.build import OUT, verify
    from firmware.bridge import Controller
    folder = Path(req.get('buildDir') or OUT)
    _, info = verify(folder)
    if (abs(info['speed']*1000-cfg['speedMmS'])>1e-6 or
            abs(info['gain']-cfg['controlGain'])>1e-6 or info['controlPeriodMs']!=CYCLE_MS):
        raise ValueError("SIM_STALE_FIRMWARE")
    rowset = []
    with Controller(mode=mode, directory=folder) as ctl:
        for idx, case in enumerate(scenes):
            if live or suite=='single':
                scene = Course(case.track)
                emit(dict(type='track', track=case.track, points=scene.samples(),
                          bounds=[round(v*1000,3) for v in scene.bounds], caseIndex=idx))
            def send(frame):
                emit(dict(type='frame', frame=frame, caseIndex=idx))
            row = run(ctl, cfg, case, on_frame=send if live else None, cad=cad)
            rowset.append(row)
            emit(dict(type='progress', done=idx+1,total=len(scenes),row=row))
    summary = dict(ok=bool(rowset and rowset[0]['ok']))
    if suite=='full':
        summary = verdict(rowset)
    elif suite=='faults':
        checks = validate_negative(rowset)
        summary = dict(ok=all(checks.values()), checks=checks)
    elif suite=='tune':
        summary = search(cfg,cad,folder,emit)
        rowset = summary.pop('rows')
    src = Path(__file__).parent
    code_hash = sha256()
    for fp in sorted(src.glob('*.py')):
        code_hash.update(fp.name.encode())
        code_hash.update(fp.read_text(encoding='utf-8').encode())
    result = dict(type='result', mode=mode, suite=suite, config=cfg, rows=rowset,
                  simulation='xg-planar-v1', model=MODEL, cad=cad, protocol=RULES,
                  firmwareId=info['id'], buildHashes=info['sha256'],
                  rulesHash=RULE_HASH, sourceHash=code_hash.hexdigest(),
                  verifiedOnHardware=False, **summary)
    emit(result)
    return result


def main():
    try:
        data = sys.stdin.buffer.read(131073)
        if len(data)>131072:
            raise ValueError("SIM_REQUEST_TOO_BIG")
        request(json.loads(data))
    except Exception as exc:
        # No tracebacks, device strings, directories or arbitrary input in event logs.
        code = ('SIM_INPUT_INVALID' if isinstance(exc, (ValueError, TypeError)) else
                'SIM_DEPENDENCY_MISSING' if isinstance(exc, (ImportError, FileNotFoundError)) else
                'SIM_BACKEND_FAILED')
        message = str(exc).strip()
        if len(message)>100 or any(c in message for c in ('/', '\\',':','@','\n','sk-')):
            message = type(exc).__name__
        output(dict(type='error', code=code, message=message or type(exc).__name__))
        return 1
    return 0


if __name__=='__main__':
    raise SystemExit(main())
