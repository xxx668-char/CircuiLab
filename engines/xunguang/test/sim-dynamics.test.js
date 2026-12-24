import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { design } from '../cad/design.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const cache = join(root,'.local','sim')
mkdirSync(cache,{recursive:true})
const metrics=design().metrics
function python(args, input, status = 0) {
  const r = spawnSync('python',['-B',...args],{cwd:root, windowsHide:true, encoding:'utf8', input,
    env:{...process.env, PYTHONUTF8:'1', TEMP:cache, TMP:cache},
    timeout:90000, maxBuffer:32*1024*1024})
  assert.ifError(r.error)
  assert.equal(r.status,status,(r.stderr+r.stdout).slice(-900))
  return r.stdout.trim()
}
const check=(code,data)=>python(['-c',code],JSON.stringify(data))
function simulate(req,status=0){
  const out=python(['-m','sim'],JSON.stringify({cadMetrics:metrics,...req}),status)
  const events=out.split(/\r?\n/).map(JSON.parse)
  const result=events.at(-1)
  assert.equal(result.type,status ? 'error' : 'result')
  return {events,result}
}

test('解析赛道长度、投影、环形起点和终点',()=>{
  check(`
from sim.course import Course
from math import pi,cos,sin
for track,expected in [('straight',2),('s',.50+.4*pi),('circle',pi)]:
    course=Course(track)
    assert abs(course.length-expected)<1e-12
    for j in range(100):
        s=j*expected/100
        x,y,a=course.at(s)
        for offset in (.015,-.015):
            q,d=course.project(x-offset*sin(a),y+offset*cos(a))
            assert abs(s-q)<1e-9 and abs(offset-d)<1e-9,(track,j,s,q,d)
    assert course.samples()[0]==[0.,0.]
assert Course('circle').samples()[-1]==[0.,0.]
assert Course('straight').project(2.30,0)[1]>.29
`)
})

test('动力学符合起转死区、有限加速度、左右转向和轮径关系',()=>{
  check(`
from sim.physics import Vehicle,Case,DEFAULTS
c=Case('straight')
base=Vehicle(DEFAULTS,c)
x0=base.x
for _ in range(100):base.advance(.04,.04)
assert base.x==x0 and base.v==0
base.advance(.525,.525)
assert 0<base.v<.25 and base.yaw==0
fast=Vehicle({**DEFAULTS,'wheelMm':66},c)
for _ in range(150):
    fast.advance(.525,.525)
    base.advance(.525,.525)
assert abs(base.v-.25)<1e-6 and abs(fast.v/base.v-1.1)<1e-5
for command,sign in [((.6,.4),-1),((.4,.6),1)]:
    turn=Vehicle(DEFAULTS,c)
    turn.advance(*command)
    assert turn.yaw*sign>0
peak=Vehicle(DEFAULTS,c)
peak.advance(1,1)
assert 0<peak.peak_utilization<=1 and peak.saturation_s>0
assert peak.wall_contact((-.01,-.01,.01,.01))
`)
})

test('横扫黑线，最外侧通道与全白不混淆',()=>{
  check(`
from sim.physics import Vehicle,Case,DEFAULTS
from sim.course import Course
t=Course('straight')
def sensor(y):
    return Vehicle(DEFAULTS,Case('straight',y)).sense(t,.02)[0]
assert sensor(-23)==1 and sensor(+23)==16
assert sensor(-40)==sensor(+40)==0 and sensor(0)&4
assert sensor(+5)==12 and sensor(-5)==6
`)
})

test('独立判分拒绝跳点、倒退刷圈、碰撞、无效时间和非数值',()=>{
  check(`
from sim.evaluation import Judge
from sim.course import Course
from sim.physics import Case
def init():
    return Judge(Course('circle'),Case('circle'),250)
def sample(x=0,t=0):
    return dict(t=t,probeX=x,probeY=0,bits=4,left=.525,right=.525)
for x,code in [(100.,'TRACE_JUMP'),(-11.,'REVERSED')]:
    j=init()
    j.observe(sample(),False,0)
    j.observe(sample(x,.01),False,0)
    assert j.report()['code']==code and not j.report()['ok']
j=init()
j.observe(sample(),True,0)
assert j.report()['critical']
for invalid in [sample(t=.04),sample(float('nan'))]:
    try:init().observe(invalid,False,0)
    except ValueError:pass
    else:raise AssertionError()
`)
})

test('冻结协议并按赛道与扰动组计数，拒绝上报高分子集',()=>{
  check(`
from sim.evaluation import RULE_HASH,benchmark_cases,verdict
from sim.tuning import CALIBRATION
rows=[dict(case=vars(c),ok=True,critical=False) for c in benchmark_cases()]
assert RULE_HASH=='b11ec3ec814b4a8aa6cd87f6bce8c02dbbd9cff3f649ad6d8b9b1b3025c07044'
assert len(rows)==54 and verdict(rows)['ok']
assert {c.track for c in CALIBRATION}.isdisjoint(c.track for c in benchmark_cases())
assert {c.seed for c in CALIBRATION}.isdisjoint(c.seed for c in benchmark_cases())
for bad in (rows[:9], [rows[1]]+rows[1:]):
    try:verdict(bad)
    except ValueError:pass
    else:raise AssertionError('bad subset')
for i in (9,24,39):rows[i]['ok']=False
assert verdict(rows)['ok'] and verdict(rows)['stress']==42
rows[9]['critical']=True
assert not verdict(rows)['ok']
rows[9]['critical']=False
rows[10]['ok']=False
assert not verdict(rows)['ok']
`)
})

test('拒绝装配与仿真不一致、越界和伪造轨迹',()=>{
  const cases=[{track:'?!'},{mode:'animation'},{config:{probeMm:55}},{config:{wheelMm:500}},
    {cadMetrics:{...metrics,samples:metrics.samples.toReversed()}},
    {suite:'full',config:{speedMmS:180}},{points:[[1,2]]},{seed:-1},{live:'true'}]
  check(`
import json,sys
from sim.__main__ import request
for req in json.load(sys.stdin):
    try:request(req)
    except ValueError:pass
    else:raise AssertionError(req)
`, cases.map(row=>({cadMetrics:metrics,...row})))
  assert.equal(simulate({mode:'unknown'},1).result.code,'SIM_INPUT_INVALID')
})

const tool=join(process.env.XG_FW_ROOT || join(root,'.local','fw'),'tool','ziglang','zig.exe')
const integration={skip: !existsSync(tool) && '需要本地 Zig 工具链才可验证编译后的控制核心'}
let fixture
function built(){
  if(!fixture){
    fixture=join(cache,'controller-test')
    python(['-m','firmware.build','--out',fixture])
  }
  return fixture
}

test('宿主 C 核心通过 9+45 工况，CAD 质量与轨迹哈希随报告交付',integration,()=>{
  const {result:r,events}=simulate({suite:'full',buildDir:built()})
  assert.equal(r.ok,true)
  assert.equal(r.baseline,9)
  assert.ok(r.stress>=42)
  assert.equal(r.rows.length,54)
  assert.equal(r.cad.massKg,metrics.totalG/1000)
  assert.equal(r.verifiedOnHardware,false)
  assert.equal(events.filter(e=>e.type==='progress').length,54)
  assert.equal(new Set(r.rows.map(x=>x.traceHash)).size,54)
  assert.ok(r.rows.every(x=>!x.critical && x.samples>100))
})

test('逐帧输入、重复运行与移动探头后重新计算',integration,()=>{
  const opts={buildDir:built(),track:'s'}
  const {events,result}=simulate({...opts,live:true})
  const seq=events.filter(e=>e.type==='frame').map(e=>e.frame)
  assert.equal(seq.length,result.rows[0].samples)
  assert.ok(seq.every((f,i)=>f.t===i/100 && f.raw.length===5 && f.bits===f.physicalBits))
  assert.ok(seq.some(f=>f.left!==f.right))
  assert.ok(seq.some(f=>f.y>100))
  const again=simulate(opts).result
  assert.equal(again.rows[0].traceHash,result.rows[0].traceHash)
  const next=simulate({...opts,config:{probeMm:60},cadMetrics:design({sensorOffset:60}).metrics}).result
  assert.notEqual(next.rows[0].traceHash,result.rows[0].traceHash)
  assert.equal(simulate({...opts,config:{controlGain:.2}},1).result.message,'SIM_STALE_FIRMWARE')
})

test('物理步长减半，三条赛道完赛判定保持一致',integration,()=>{
  check(`
from firmware.bridge import Controller
from sim.runner import run
from sim.physics import Case,DEFAULTS,validate_cad
import json,sys
args=json.load(sys.stdin)
cad=validate_cad(DEFAULTS,args['metrics'])
with Controller(directory=args['folder']) as ctl:
    for track in ('straight','s','circle'):
        a=run(ctl,DEFAULTS,Case(track),cad=cad)
        b=run(ctl,DEFAULTS,Case(track),step_us=500,cad=cad)
        assert a['ok'] and b['ok']
        assert abs(a['p95Mm']-b['p95Mm'])<1
        assert abs(a['elapsedMs']-b['elapsedMs'])<=30
`,{folder:built(),metrics})
})

test('注入错误应发现接反、断驱动和丢线，控制组通过',integration,()=>{
  const {result:r}=simulate({suite:'faults',buildDir:built()})
  assert.equal(r.ok,true)
  assert.deepEqual(r.rows.map(t=>t.ok),[false,false,false,true])
  assert.ok(r.rows[1].driftMm>0 && r.rows[2].driftMm>r.rows[1].driftMm)
  assert.ok(r.rows[0].firstFault.bits!==r.rows[0].firstFault.physicalBits)
})

test('独立标定集择优，最多增加三个候选，保留原固件',integration,()=>{
  const {result:r}=simulate({suite:'tune',buildDir:built()})
  assert.equal(r.ok,true)
  assert.equal(r.rows.length,4)
  assert.ok(r.rows.every(v=>v.cases.length===4 && v.cases.every(c=>c.case.track.startsWith('cal-'))))
  assert.ok(r.rows.some(v=>v.controlGain===r.recommendedGain && v.ok))
  assert.equal(simulate({suite:'single',buildDir:built()}).result.firmwareId,r.firmwareId)
})
