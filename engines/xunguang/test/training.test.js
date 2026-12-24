import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {model,defaults} from '../core/plan.js'

const root=join(import.meta.dirname,'..')
const temp=join(root,'.local','sim','training-test')
const tools=process.env.XG_FW_ROOT||join(root,'.local','fw')
const requiresCompiler={
  skip: !(existsSync(join(tools,'arm','unicorn'))&&existsSync(join(tools,'tool','ziglang','zig.exe'))) &&
    '需要隔离安装的 Zig 和 Unicorn 工具链'
}
function python(code){
  mkdirSync(temp,{recursive:true})
  const proc=spawnSync(process.env.XG_PYTHON||'python',['-B','-c',code],{
    cwd:root,input:JSON.stringify(model(defaults).metrics),encoding:'utf8',windowsHide:true,
    env:{...process.env,TEMP:temp,TMP:temp,PYTHONUTF8:'1'},timeout:180000
  })
  assert.ifError(proc.error)
  assert.equal(proc.status,0,(proc.stdout+proc.stderr).slice(-1500))
}

test('训练协议 · 固定六类赛道、保留组与开发组隔离，预审拒绝时钟或装配不一致',()=>python(String.raw`
import json,sys
from sim.training import PROTOCOL,scenarios,run
from sim.training_course import Lane,Paint
cases=list(scenarios('full'))
assert len(cases)==90 and len(set((c.track,c.seed,c.offset) for c in cases))==90
assert all(c.group=='heldout' and c.seed!=PROTOCOL['developmentSeed'] for c in cases)
assert [c.track for c in scenarios('smoke')]==['curves','junction','ring','gap','lights','mixed']
assert PROTOCOL['minimumPerTrack']==14 and PROTOCOL['minimumPerBackend']==86
assert abs(Paint(Lane('junction')).project(.41,.1)[1])<1e-6
assert abs(Paint(Lane('gap')).project(.407,0)[1])>.01
try:
    run(dict(config={'probeMm':60},cadMetrics=json.load(sys.stdin)))
    raise AssertionError('CAD mismatch accepted')
except ValueError as error:
    assert 'CAD revision' in str(error)
PROTOCOL['sampleMs']=20
try:
    list(scenarios('full'))
    raise AssertionError('controller/simulation clock drift accepted')
except ValueError as error:
    assert str(error)=='TRAINING_CLOCK_MISMATCH'
`))

test('训练控制器 · 重新编译一致，桌面和虚拟 ARM 两端均能在丢线和编码器故障后保持停车',requiresCompiler,()=>python(String.raw`
from pathlib import Path
from tempfile import TemporaryDirectory
from firmware.racebuild import TrainingController,compile_training
with TemporaryDirectory() as scratch:
    root=Path(scratch)
    ctl=TrainingController(root/'first',{})
    try:
        assert ctl.build==compile_training(root/'second',{})
        assert not any(f.suffix in ('.lib','.obj','.o') for f in (root/'first').iterdir())
        for mode in ('native','mcu'):
            ctl.reset(mode)
            assert ctl.step(4,0,0,0,1,3)[3]==1
            assert ctl.step(4,1,1,0,0,3)[3]==0
            # A short gap is recoverable. A sustained loss latches the stop.
            for i in range(2,18):
                cmd=ctl.step(0,i,i,0,1,3)
                assert cmd[2]==(2 if i<17 else 3)
            assert cmd[:2]==(0,0) and ctl.step(4,18,18,0,1,3)[:3]==(0,0,3)
            ctl.reset(mode)
            assert ctl.step(4,65535,65535,0,1,3)[8]==0
            assert ctl.step(4,0,0,0,1,3)[8]==0
            cmd=ctl.step(4,101,1,0,1,3)
            assert cmd[:3]==(0,0,3) and cmd[8]==1
            ctl.reset(mode)
            for _ in range(30):
                cmd=ctl.step(4,0,0,0,1,3)
            assert cmd[:3]==(0,0,3) and cmd[8]==1
    finally:
        ctl.close()
`))

test('训练判定 · 180 场逐对匹配、拒绝篡改和漏场，开发用例不能获得正式判定',requiresCompiler,()=>python(String.raw`
from pathlib import Path
from tempfile import TemporaryDirectory
import json,sys
from sim.training import run,evaluate,digest
from firmware.build import hashes
def reject(rows):
    try:
        evaluate(rows,'full')
    except ValueError:
        return
    raise AssertionError('invalid training records accepted')
with TemporaryDirectory() as scratch:
    out=Path(scratch)/'full'
    events=[]
    result=run(dict(outDir=str(out),cadMetrics=json.load(sys.stdin)),events.append)
    assert result['qualified'] and result['ok'] and result['matched']==90 and result['total']==180
    assert result['critical']==0 and result['simulationOnly'] and not result['verifiedOnHardware']
    report=json.loads((out/'training.json').read_text('utf8'))
    rows=report['rows']
    assert report['build']['sha256']==hashes(out/'build',report['build']['sha256'])
    assert result['trainingElf']==report['build']['sha256']['race.elf']
    assert result['rowsHash']==digest(rows)
    assert [e['done'] for e in events if e['type']=='progress']==list(range(1,181))
    assert evaluate(rows,'full')['passed']==result['passed']
    reject(rows[:-2])
    reject(rows[2:]+rows[-2:])
    for fields in [dict(critical=True),dict(distanceMm=0),dict(outputHash=''),
                   dict(p95Mm=float('nan')),dict(requiredGates=1),dict(unplannedLostMs=301),
                   dict(phase='extra',elapsedMs=0),dict(ok=2),dict(stepUs=500)]:
        reject([dict(rows[0],**fields)]+rows[1:])
    for key,val in [('traceHash','0'*64),('wheelMaeMmS',0.01)]:
        bad=evaluate([dict(rows[0],**{key:val})]+rows[1:],'full')
        assert not bad['ok'] and bad['matched']==89 and bad['mismatches'][0]['field']==key
    # Two failures in a single track fail the suite even with a high overall score.
    bad=evaluate([dict(r,code='TIMEOUT',ok=False) for r in rows[:4]]+rows[4:],'full')
    assert not bad['ok'] and bad['perTrack']['native']['curves']<14
    trial=run(dict(suite='smoke',outDir=str(Path(scratch)/'smoke')),lambda _:None)
    assert trial['total']==12 and trial['matched']==6 and not trial['qualified']
`))
