import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {atomicWrite,redact,workspaceFile} from '../../runtime/project-store.js'

const schema = 'circuilab.routing-checkpoint.v1'
const dirOf = (workspace, revisionDir) => workspaceFile(workspace, revisionDir, 'agent', 'routing-checkpoint')
const shaHex = bytes => createHash('sha256').update(bytes).digest('hex')
const hashRe = /^[a-f0-9]{64}$/

export class RoutingCheckpointError extends Error {
  constructor(code, message, status = 409, details = {}) {
    super(message)
    this.code = code
    this.status = status
    this.details = details
  }
}

export function hashRoutingInputs({inputText = '', rules = {}, pads = {}, netlist = null} = {}) {
  const canonical = value => {
    if (Array.isArray(value)) return value.map(canonical)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]))
  }
  const padList = Object.values(pads ?? {}).map(p => ({
    id: p.id || `${p.ref}.${p.num}`,
    x: Number((p.x ?? 0).toFixed(4)),
    y: Number((p.y ?? 0).toFixed(4)),
    w: Number((p.w ?? 0).toFixed(4)),
    h: Number((p.h ?? 0).toFixed(4)),
    net: p.net || '',
    layer: p.layer ?? 1,
    through: !!p.through
  })).sort((a, b) => a.id.localeCompare(b.id))
  const netRows = netlist ?? padList.map(p => [p.id, p.net])
  return {
    inputHash: shaHex(String(inputText)),
    rulesHash: shaHex(JSON.stringify(canonical(rules ?? {}))),
    layoutHash: shaHex(JSON.stringify(padList)),
    netlistHash: shaHex(JSON.stringify(canonical(netRows)))
  }
}

export function assertRoutingHashes(checkpoint, expectedHashes) {
  const mismatched = ['inputHash', 'rulesHash', 'layoutHash', 'netlistHash']
    .filter(key => expectedHashes[key] && checkpoint[key] !== expectedHashes[key])
  if (mismatched.length) {
    throw new RoutingCheckpointError('ROUTING_CHECKPOINT_INCOMPATIBLE',
      `输入、布局、网络或规则已变化（${mismatched.join(', ')}），拒绝续用旧断点`, 409, {mismatched})
  }
}

export function sealRoutingCheckpoint({
  workspace,
  revisionDir,
  identity,
  inputHash,
  rulesHash,
  layoutHash,
  netlistHash,
  endpoints = [],
  routedNets = [],
  routedPaths = [],
  routedVias = [],
  remainingNets = [],
  branches = [],
  editor,
  retryParams = {},
  failure = null,
  draftText = null
}) {
  const folder = dirOf(workspace, revisionDir)
  let draftHash = null
  if (typeof draftText === 'string') {
    const draftBuf = Buffer.from(draftText, 'utf8')
    draftHash = shaHex(draftBuf)
    atomicWrite(workspaceFile(workspace, folder, 'draft.epcb2'), draftBuf)
  }
  const payload = JSON.stringify(redact({
    schema,
    ...identity,
    inputHash,
    rulesHash,
    layoutHash,
    netlistHash,
    endpoints,
    routedNets,
    routedPaths,
    routedVias,
    remainingNets,
    ...(editor?{editor}:{}),
    ...(branches.length?{branches}:{}),
    retryParams,
    failure,
    draftHash,
    createdAt: new Date().toISOString()
  }), null, 2)
  const payloadBuf = Buffer.from(payload, 'utf8')
  const checkpointHash = shaHex(payloadBuf)
  atomicWrite(workspaceFile(workspace, folder, 'checkpoint.json'), payloadBuf)
  const seal = JSON.stringify({
    schema,
    ...identity,
    checkpointHash,
    draftHash,
    consumedByTaskId: null,
    createdAt: new Date().toISOString()
  }, null, 2)
  const sealHash = shaHex(seal)
  atomicWrite(workspaceFile(workspace, folder, 'seal.json'), seal)
  return {sealHash, checkpointPath: workspaceFile(workspace, folder, 'checkpoint.json'), folder}
}

export function readRoutingCheckpoint({workspace, revisionDir, identity, sealHash, expectedHashes = null}) {
  const folder = dirOf(workspace, revisionDir)
  const sealPath = workspaceFile(workspace, folder, 'seal.json')
  const ckptPath = workspaceFile(workspace, folder, 'checkpoint.json')
  if (!fs.existsSync(sealPath) || !fs.existsSync(ckptPath)) {
    throw new RoutingCheckpointError('ROUTING_CHECKPOINT_MISSING', '未找到可用的布线断点文件', 409)
  }
  const sealBytes = fs.readFileSync(sealPath)
  const sealDoc = JSON.parse(sealBytes.toString('utf8'))
  if (sealHash && (!hashRe.test(sealHash) || shaHex(sealBytes) !== sealHash) && !sealDoc.consumedByTaskId) {
    throw new RoutingCheckpointError('ROUTING_CHECKPOINT_HASH_INVALID', '布线断点清单 SHA-256 校验失败', 409)
  }
  if (sealDoc.schema !== schema ||
    (identity?.taskId && sealDoc.taskId !== identity.taskId) ||
    (identity?.projectId && sealDoc.projectId !== identity.projectId) ||
    (identity?.revision !== undefined && sealDoc.revision !== identity.revision)) {
    throw new RoutingCheckpointError('ROUTING_CHECKPOINT_IDENTITY_MISMATCH', '布线断点与当前任务或修订不匹配', 409)
  }
  if (sealDoc.consumedByTaskId) {
    throw new RoutingCheckpointError('CHECKPOINT_ALREADY_CONSUMED', '该布线断点已被恢复任务消费，不能重复生成修订', 409, {
      consumedByTaskId: sealDoc.consumedByTaskId
    })
  }
  const ckptBytes = fs.readFileSync(ckptPath)
  if (shaHex(ckptBytes) !== sealDoc.checkpointHash) {
    throw new RoutingCheckpointError('ROUTING_CHECKPOINT_HASH_INVALID', '布线断点内容 SHA-256 校验失败', 409)
  }
  const checkpoint = JSON.parse(ckptBytes.toString('utf8'))
  if (sealDoc.draftHash) {
    const draftFile = workspaceFile(workspace, folder, 'draft.epcb2')
    if (!fs.existsSync(draftFile) || shaHex(fs.readFileSync(draftFile)) !== sealDoc.draftHash) {
      throw new RoutingCheckpointError('ROUTING_CHECKPOINT_HASH_INVALID', '布线草稿文件校验失败', 409)
    }
  }
  if (expectedHashes) assertRoutingHashes(checkpoint, expectedHashes)
  return {checkpoint, seal: sealDoc, folder}
}

export function claimRoutingCheckpoint({workspace, revisionDir, sealHash, taskId}) {
  const folder = dirOf(workspace, revisionDir)
  const sealPath = workspaceFile(workspace, folder, 'seal.json')
  if (!fs.existsSync(sealPath)) {
    throw new RoutingCheckpointError('ROUTING_CHECKPOINT_MISSING', '未找到可用的布线断点文件', 409)
  }
  const raw = fs.readFileSync(sealPath)
  const seal = JSON.parse(raw.toString('utf8'))
  if (seal.consumedByTaskId) {
    throw new RoutingCheckpointError('CHECKPOINT_ALREADY_CONSUMED', '该布线断点已被恢复，请勿重复点击', 409, {
      consumedByTaskId: seal.consumedByTaskId
    })
  }
  if (sealHash && shaHex(raw) !== sealHash) {
    throw new RoutingCheckpointError('ROUTING_CHECKPOINT_HASH_INVALID', '布线断点清单 SHA-256 校验失败', 409)
  }
  const updated = JSON.stringify({...seal, consumedByTaskId: taskId, consumedAt: new Date().toISOString()}, null, 2)
  atomicWrite(sealPath, updated)
  return shaHex(updated)
}
