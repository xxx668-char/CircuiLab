"""Frozen software-only optical training. Volatile serial and hardware are never opened."""
from hashlib import sha256
import json
from pathlib import Path
from statistics import median
import sys

from firmware.racebuild import TrainingController
from .physics import config_for, validate_cad, Case
from .training_course import PROTOCOL, TRACKS
from .training_runner import scenarios, attempt


def output(obj):
    print(json.dumps(obj,ensure_ascii=True,allow_nan=False,separators=(',',':')),flush=True)


def digest(data):
    return sha256(json.dumps(data,sort_keys=True,allow_nan=False).encode('utf8')).hexdigest()


def evaluate(rows,suite):
    """Fail closed on skipped, duplicated or mismatched runs."""
    required = [(mode,vars(case)) for case in scenarios(suite) for mode in ('native','mcu')]
    if [(r['mode'],r['case']) for r in rows]!=required:
        raise ValueError('TRAINING_CASES_INCOMPLETE')
    for row in rows:
        if row['track']!=row['case']['track'] or row['policy']!=3:
            raise ValueError('TRAINING_CASES_MIXED')
        if row['ok'] and (row['code']!='FINISHED' or row['p95Mm']>PROTOCOL['maxP95Mm']
                or row['unplannedLostMs']>PROTOCOL['maxUnplannedLossMs']
                or row['passedGates']!=row['requiredGates'] or row['haltSamples']):
            raise ValueError('TRAINING_INVALID_VERDICT')
    discrepancies = []
    for a,b in zip(rows[::2],rows[1::2]):
        for key in ('inputHash','outputHash','traceHash','samples','code'):
            if a[key]!=b[key]:
                discrepancies.append(dict(case=a['case'],field=key))
                break
    counts = {mode:{track:sum(x['ok'] for x in rows if x['mode']==mode and x['track']==track)
                    for track in TRACKS} for mode in ('native','mcu')}
    complete = suite=='full'
    met = all(min(group.values())>=PROTOCOL['minimumPerTrack'] and
              sum(group.values())>=PROTOCOL['minimumPerBackend'] for group in counts.values())
    critical = sum(r['critical'] for r in rows)
    passed = sum(r['ok'] for r in rows)
    ok = not critical and not discrepancies and (met if complete else passed==len(rows))
    return dict(ok=ok,passed=passed,total=len(rows),critical=critical,perTrack=counts,
                matched=len(required)//2-len(discrepancies),mismatches=discrepancies,
                maxP95Mm=max(r['p95Mm'] for r in rows),maxLostMs=max(r['lostMs'] for r in rows))


def compare(baseline,candidates):
    if [r['case'] for r in baseline]!=[r['case'] for r in candidates]:
        raise ValueError('TRAINING_UNPAIRED')
    def score(items):
        return dict(passed=sum(r['ok'] for r in items),
                    worstP95Mm=max(r['p95Mm'] for r in items),
                    worstLossMs=max(r['lostMs'] for r in items),
                    meanWheelError=round(sum(r['wheelMaeMmS'] for r in items)/len(items),3),
                    saturationMs=sum(r['saturatedMs'] for r in items))
    gains = [(a['timeMs']-b['timeMs'])/a['timeMs'] for a,b in zip(baseline,candidates)
             if a['ok'] and b['ok']]
    base,current = score(baseline),score(candidates)
    improvement = median(gains) if gains else None
    eligible = improvement is not None and improvement>=.05 and not any(
        a['ok'] and not b['ok'] for a,b in zip(baseline,candidates))
    return dict(base=base,candidate=current,paired=len(gains),
                medianTimeGainPct=None if improvement is None else round(improvement*100,3),
                speedGoal=eligible)


def run(req,emit=output):
    if not isinstance(req,dict) or set(req)-{'config','suite','outDir','cadMetrics','live'}:
        raise ValueError('TRAINING_REQUEST')
    suite=req.get('suite','full')
    cases=list(scenarios(suite))
    cfg=config_for(req.get('config',{}))
    cad=validate_cad(cfg,req.get('cadMetrics'))
    target=Path(req['outDir'])
    if not target.is_absolute() or target.exists() or type(req.get('live',False)) is not bool:
        raise ValueError('TRAINING_FRESH_ABSOLUTE_DIRECTORY_REQUIRED')
    target.mkdir(parents=True,exist_ok=False)
    emit(dict(type='stage',title='编译训练控制器和 ARM 虚拟目标'))
    ctl=TrainingController(target/'build',cfg)
    total=len(cases)*2
    rows,reference=[],[]
    try:
        # Development course is never drawn from the independent scoring cases.
        dev=Case('calibration',PROTOCOL['developmentOffsetMm'],PROTOCOL['developmentSeed'],group='development')
        ablation=[attempt(ctl,cfg,dev,'native',cad,policy) for policy in range(4)]
        half=attempt(ctl,cfg,dev,'native',cad,step_us=500)
        emit(dict(type='stage',title='逐场比较桌面控制器与虚拟固件'))
        for idx,case in enumerate(cases):
            reference.append(attempt(ctl,cfg,case,'native',cad,1))
            for mode in ('native','mcu'):
                trace=[]
                def push(event):
                    trace.append(event)
                    if req.get('live'):
                        emit(event)
                row=attempt(ctl,cfg,case,mode,cad,emit=push if mode=='native' and
                            case.offset==0 and case.seed==cases[0].seed else None)
                if trace:
                    (target/(case.track+'.json')).write_text(json.dumps(trace,separators=(',',':')),'utf8')
                rows.append(row)
                emit(dict(type='progress',done=len(rows),total=total,row=row))
        result=evaluate(rows,suite)
        comparison=compare(reference,rows[::2])
        qualified = (suite=='full' and cfg['speedMmS']==PROTOCOL['targetMmS'] and
                     result['ok'] and half['code']==ablation[-1]['code'])
        out=dict(type='result',protocol=PROTOCOL['protocol'],suite=suite,config=cfg,
                 hardware='virtual encoders TIM2/TIM4 and IMU sample port; no bus timing',
                 verifiedOnHardware=False,simulationOnly=True,qualified=qualified,
                 rulesHash=digest(PROTOCOL),rowsHash=digest(rows),comparison=comparison,
                 stepCheck=dict(sameVerdict=half['code']==ablation[-1]['code'],
                                deltaP95Mm=round(half['p95Mm']-ablation[-1]['p95Mm'],4)),
                 **result)
        report=dict(**out,rows=rows,fixedSpeed=reference,settings=PROTOCOL,build=ctl.build,
                    ablation=ablation,halfStep=half,cad=cad)
        (target/'training.json').write_text(json.dumps(report,allow_nan=False,indent=2),'utf8')
        emit(out)
        return out
    finally:
        ctl.close()


if __name__=='__main__':
    try:
        run(json.loads(sys.stdin.buffer.read(262144)))
    except Exception as error:
        message=str(error)
        safe=message.isascii() and message.replace('_','').isalnum() and message.isupper()
        output(dict(type='error',code='TRAINING_ERROR',message=message if safe else type(error).__name__))
        raise SystemExit(1)
