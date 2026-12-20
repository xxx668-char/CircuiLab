import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {routeBoard} from '../core/eda/auto-board/router.js'
import {hashRoutingInputs, readRoutingCheckpoint, sealRoutingCheckpoint, claimRoutingCheckpoint} from '../core/eda/auto-board/routing-checkpoint.js'
import {createTaskScheduler} from '../core/runtime/task-scheduler.js'
import {createWorkspace, safeCleanup} from '../core/runtime/project-store.js'
import {startServer} from '../server/index.js'

function setup(t) {
  fs.mkdirSync('tmp', {recursive: true})
  const dir = fs.mkdtempSync(path.resolve('tmp/p1-pa8-'))
  t.after(() => safeCleanup(dir))
  return {dataDir: dir, projectsRoot: path.join(dir, 'projects')}
}

function makeSimpleModel() {
  return {
    width: 24, height: 18, holes: [], footprintHoles: [], paths: [], vias: [], plane: false,
    pads: {
      'J4.2': {id: 'J4.2', ref: 'J4', num: '2', x: -8, y: 0, w: 1.0, h: 1.0, net: 'PA8', layer: 1, through: true, center: [-8, 0]},
      'U1.29': {id: 'U1.29', ref: 'U1', num: '29', x: 8, y: 0, w: 0.8, h: 0.8, net: 'PA8', layer: 1, through: false, center: [8, 0]},
      'R1.1': {id: 'R1.1', ref: 'R1', num: '1', x: -8, y: -5, w: 0.8, h: 0.8, net: 'SIG1', layer: 1, through: false, center: [-8, -5]},
      'R2.1': {id: 'R2.1', ref: 'R2', num: '1', x: 8, y: -5, w: 0.8, h: 0.8, net: 'SIG1', layer: 1, through: false, center: [8, -5]}
    }
  }
}

test('P1 router distinguishes SEARCH_BUDGET_EXCEEDED and marks nearbyObstacles as non-root-cause', async () => {
  const model = makeSimpleModel()
  let savedCkpt = null
  await assert.rejects(
    () => routeBoard(model, {expandedLimit: 5, onCheckpoint: ckpt => { savedCkpt = ckpt }}),
    err => {
      assert.equal(err.diagnostics.failureCode, 'SEARCH_BUDGET_EXCEEDED')
      assert.equal(err.diagnostics.isConfirmedRootCause, false)
      assert.equal(err.diagnostics.observationOnly, true)
      assert.ok(Array.isArray(err.diagnostics.nearbyObstacles))
      assert.ok(err.diagnostics.budget.expanded > 5)
      return true
    }
  )
  assert.ok(savedCkpt)
  assert.equal(savedCkpt.failure.code, 'SEARCH_BUDGET_EXCEEDED')
  assert.ok(savedCkpt.remainingNets.includes('PA8'))
})

test('P1 router distinguishes LOCAL_ESCAPE_BLOCKED when a pad is boxed in', async () => {
  const model = {
    width: 20, height: 20, holes: [], footprintHoles: [], paths: [], vias: [], plane: false,
    pads: {
      'J4.2': {id: 'J4.2', ref: 'J4', num: '2', x: 0, y: 0, w: 0.8, h: 0.8, net: 'PA8', layer: 1, through: false, center: [0, 0]},
      'U1.29': {id: 'U1.29', ref: 'U1', num: '29', x: 6, y: 0, w: 0.8, h: 0.8, net: 'PA8', layer: 1, through: false, center: [6, 0]},
      'B1.1': {id: 'B1.1', ref: 'B1', num: '1', x: 0.2, y: 0, w: 0.8, h: 0.8, net: 'GND', layer: 1, through: true, center: [0.2, 0]}
    }
  }
  await assert.rejects(
    () => routeBoard(model),
    err => {
      assert.equal(err.diagnostics.failureCode, 'LOCAL_ESCAPE_BLOCKED')
      assert.equal(err.diagnostics.isConfirmedRootCause, false)
      assert.ok(err.diagnostics.endpoints.includes('J4.2'))
      assert.ok(err.diagnostics.nearbyObstacles.length > 0)
      return true
    }
  )
})

test('P1 router distinguishes NO_SAFE_PATH_FOUND when a barrier completely isolates endpoints', async () => {
  const model = {
    width: 24, height: 16, holes: [], footprintHoles: [], paths: [], vias: [], plane: false,
    pads: {
      'J4.2': {id: 'J4.2', ref: 'J4', num: '2', x: -6, y: 0, w: 0.8, h: 0.8, net: 'PA8', layer: 1, through: false, center: [-6, 0]},
      'U1.29': {id: 'U1.29', ref: 'U1', num: '29', x: 6, y: 0, w: 0.8, h: 0.8, net: 'PA8', layer: 1, through: false, center: [6, 0]},
      'WALL.1': {id: 'WALL.1', ref: 'W1', num: '1', x: 0, y: 0, w: 0.8, h: 15.8, net: 'GND', layer: 1, through: true, center: [0, 0]}
    }
  }
  await assert.rejects(
    () => routeBoard(model),
    err => {
      assert.equal(err.diagnostics.failureCode, 'NO_SAFE_PATH_FOUND')
      assert.equal(err.diagnostics.isConfirmedRootCause, false)
      assert.deepEqual([...err.diagnostics.endpoints].sort(), ['J4.2', 'U1.29'])
      return true
    }
  )
})

test('P1 routing checkpoint: same input resumes; rule/layout/netlist change rejects; double resume yields only one task', async t => {
  const {dataDir, projectsRoot} = setup(t)
  const model = makeSimpleModel()
  const baseHashes = hashRoutingInputs({inputText: 'p2-pa8-base', rules: {minClearanceMm: 0.16}, pads: model.pads})
  const changedRuleHashes = hashRoutingInputs({inputText: 'p2-pa8-base', rules: {minClearanceMm: 0.25}, pads: model.pads})
  const movedPads = structuredClone(model.pads)
  movedPads['U1.29'].x = 9
  const changedLayoutHashes = hashRoutingInputs({inputText: 'p2-pa8-base', rules: {minClearanceMm: 0.16}, pads: movedPads})
  const changedNetPads = structuredClone(model.pads)
  changedNetPads['U1.29'].net = 'PA9'
  const changedNetHashes = hashRoutingInputs({inputText: 'p2-pa8-base', rules: {minClearanceMm: 0.16}, pads: changedNetPads})

  const scheduler = createTaskScheduler({dataDir, projectsRoot})
  const sealed = Promise.withResolvers()
  const job = scheduler.start({mode: 'design', title: 'PA8 回归任务', request: 'PA8 J4.2 到 U1.29'}, async ctx => {
    const out = sealRoutingCheckpoint({
      workspace: ctx.workspace,
      revisionDir: ctx.revisionDir,
      identity: {taskId: ctx.id, projectId: ctx.projectId, revision: ctx.revision},
      ...baseHashes,
      endpoints: [{id: 'J4.2', net: 'PA8'}, {id: 'U1.29', net: 'PA8'}],
      routedPaths: [{net: 'SIG1', layer: 1, width: 0.2, a: [-8, -5], b: [8, -5]}],
      routedVias: [],
      routedNets: ['SIG1'],
      remainingNets: ['PA8'],
      retryParams: {attempt: 0, pass: 1},
      failure: {code: 'SEARCH_BUDGET_EXCEEDED'},
      draftText: '(draft)'
    })
    ctx.recordRoutingCheckpoint(out.sealHash, {failureCode: 'SEARCH_BUDGET_EXCEEDED'})
    sealed.resolve(out)
    const err = new Error('PA8 搜索空间过大')
    err.diagnostics = {failureCode: 'SEARCH_BUDGET_EXCEEDED', endpoints: ['J4.2', 'U1.29'], nearbyObstacles: [], isConfirmedRootCause: false}
    throw err
  })
  const ckptInfo = await sealed.promise
  await job.done

  const revDir = path.join(job.workspaceDir, 'revisions', 'rev-001')
  // Reject incompatible rule/layout/netlist
  for (const bad of [changedRuleHashes, changedLayoutHashes, changedNetHashes]) {
    assert.throws(
      () => readRoutingCheckpoint({workspace: job.workspaceDir, revisionDir: revDir, identity: {taskId: job.id, projectId: job.id, revision: 1}, sealHash: ckptInfo.sealHash, expectedHashes: bad}),
      err => err.code === 'ROUTING_CHECKPOINT_INCOMPATIBLE'
    )
  }

  // HTTP concurrent double resume -> exactly ONE 202, second returns 409!
  const {url, server} = await startServer({dataDir, projectsRoot, headless: true})
  t.after(() => { server.closeAllConnections(); server.close() })
  const [r1, r2] = await Promise.all([
    fetch(`${url}/api/tasks/${job.id}/resume-routing`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({expectedHashes: baseHashes})}),
    fetch(`${url}/api/tasks/${job.id}/resume-routing`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({expectedHashes: baseHashes})})
  ])
  const statuses = [r1.status, r2.status].sort((a, b) => a - b)
  assert.deepEqual(statuses, [202, 409])

  // Third click also rejected (persisted consumedByTaskId)
  const r3 = await fetch(`${url}/api/tasks/${job.id}/resume-routing`, {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({expectedHashes: baseHashes})
  })
  assert.equal(r3.status, 409)
  assert.equal((await r3.json()).code, 'CHECKPOINT_ALREADY_CONSUMED')

  // Verify standalone claimRoutingCheckpoint rejects second claim
  assert.throws(() => claimRoutingCheckpoint({workspace: job.workspaceDir, revisionDir: revDir, sealHash: ckptInfo.sealHash, taskId: 'dup'}),
    err => err.code === 'CHECKPOINT_ALREADY_CONSUMED')
})
