// Host-only. Run "node test/live-pa8-fixture.mjs --canvas" for the complete
// handoff or omit --canvas to generate only a fresh sealed source revision.
// This synthetic routing benchmark has no termination or protection design.
// It must never be treated as a manufacturing recommendation.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cases } from '../benchmarks/boards.mjs'
import { edaStatus } from '../core/eda/jlc-bridge.js'
import { startServer } from '../server/index.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
const canvas = args.includes('--canvas')
const names = args.filter(a => a !== '--canvas')
assert.ok(names.length <= 1 && (names.length === 0 || /^run-[a-z0-9]+$/i.test(names[0])),
  '只接受可选参数 --canvas 和 run-加字母数字的名称，不能指定路径')

// Reserve the output exclusively before starting the server or accessing EDA.
// An existing project, junction, or even a pre-existing empty folder is refused.
function directory(...parts) {
  let current = root
  for (const name of parts) {
    current = path.join(current, name)
    if (!fs.existsSync(current)) fs.mkdirSync(current)
    assert.ok(fs.lstatSync(current).isDirectory() &&
      !path.relative(current, fs.realpathSync.native(current)), '临时目录不得使用链接')
  }
  return current
}
const scratch = directory('tmp', 'real-design')
if (canvas) directory('tmp', 'routing-handoff')
const dataDir = names.length ? path.join(scratch, names[0]) : fs.mkdtempSync(path.join(scratch, 'run-'))
if (names.length) fs.mkdirSync(dataDir)
for (const v of ['TMP', 'TEMP', 'TMPDIR']) process.env[v] = dataDir
const name = path.basename(dataDir)
console.log('合成 PA8 源工程', name)
const eda = edaStatus()
assert.ok(eda.available && eda.headless && !eda.fallbackToVisible, '需要嘉立创专业版后台运行能力')

const design = structuredClone(cases.find(c => c.id === 'stm32-minsys').design)
Object.assign(design, {name:'PA8 handoff bench', width:50, height:32, layers:4, innerPowerNet:'3V3'})
const mcu = design.parts.find(p => p.ref === 'U1')
assert.equal(mcu.part, 'C8734')
Object.assign(mcu.pins, {29:'RS485_DIR', 30:'RS485_TX', 31:'RS485_RX'})
for (const part of design.parts.filter(p => ['J2','J3'].includes(p.ref))) part.y = part.ref === 'J2' ? 11 : -11
design.parts.push(
  {ref:'U4', part:'C1545222', x:14, y:0, rotation:0, role:'MAX3485ESA+', group:'RS485',
    pins:{1:'RS485_RX', 2:'RS485_DIR', 3:'RS485_DIR', 4:'RS485_TX', 5:'GND', 6:'RS485_A', 7:'RS485_B', 8:'3V3'}},
  {ref:'R3', part:'C25804', x:9, y:4, pins:{1:'RS485_DIR', 2:'GND'}, role:'10k direction pull-down', group:'RS485'},
  {ref:'C9', part:'C14663', x:17, y:4, pins:{1:'3V3', 2:'GND'}, role:'100 nF bypass', group:'RS485', near:'U4'},
  {ref:'J4', part:'C492401', x:22, y:0, pins:{1:'RS485_A', 2:'RS485_B'}, role:'A and B', group:'RS485'},
)

const {server, url} = await startServer({dataDir, projectsRoot:path.join(dataDir, 'projects'), headless:true})
try {
  const res = await fetch(url + '/api/tasks', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({mode:'design', target:'jlc', layers:4, componentPlan:design,
      prompt:'STM32F103C8T6 with MAX3485ESA+', webResearch:false}),
  })
  const task = await res.json()
  assert.equal(res.status, 202, task.error)
  assert.ok(task.id)
  const endpoint = url + '/api/tasks/' + task.id
  const deadline = Date.now() + 600_000
  let previous = ''
  for (;;) {
    const row = await (await fetch(endpoint, {signal:AbortSignal.timeout(30_000)})).json()
    const stage = row.steps?.find(step => step.status === 'active')?.label || row.status
    if (stage !== previous) console.log(previous = stage)
    if (row.status === 'completed') {
      assert.ok(row.layoutSeal && row.result.verified && row.revision === 1)
      const r = row.result.report
      assert.deepEqual([r.layers, r.ercErrorCount, r.drcCount, r.ratlineCount, r.geometry.opens, r.readback],
        [4,0,0,0,0,true])
      console.log('已校验原理图和 PCB，手动复跑命令 node test/live-routing-handoff.mjs --pa8 ' + name + ' --canvas')
      break
    }
    if (['failed','cancelled','awaiting_approval'].includes(row.status) || Date.now() > deadline) {
      if (!['failed','cancelled'].includes(row.status))
        await fetch(endpoint + '/cancel', {method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
      throw Error(row.error || '无法继续 PA8 任务 ' + row.status)
    }
    await delay(750)
  }
} finally {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
if (canvas) {
  const child = spawn(process.execPath, ['test/live-routing-handoff.mjs','--pa8',name,'--canvas'],
    {cwd:root, windowsHide:true, stdio:'inherit'})
  const [code] = await once(child, 'exit')
  assert.equal(code, 0, '主画布 PA8 接手未通过')
}
