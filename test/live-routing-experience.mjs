// Read-only strategy ordering check against a completed local native comparison.
// It does not credit a cache hit as another DRC pass.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {caseKey,routingExperience} from '../core/eda/auto-board/experience.js'
import {chooseLayout} from '../core/eda/auto-board/layout-candidates.js'
import {importedBoard} from '../core/eda/auto-board/format.js'
import {digest,member} from '../core/eda/auto-board/native.js'
import {rankPassed} from '../core/eda/auto-board/comparison.js'
const run=process.argv[2]
assert.match(run,/^[\w-]+$/)
const root=fs.realpathSync(path.resolve('tmp',run))
assert.equal(path.dirname(root),fs.realpathSync('tmp'))
const read=name=>fs.readFileSync(path.join(root,name),'utf8')
const job=JSON.parse(read('tasks.json')).find(t=>t.result?.verified&&t.result.report?.comparison)
assert.equal(path.dirname(fs.realpathSync(job.workspaceDir)),fs.realpathSync(path.join(root,'projects')))
const rev=path.join(path.relative(root,job.workspaceDir),'revisions','rev-'+String(job.revision).padStart(3,'0'))
const {results,selected}=job.result.report.comparison
const rows=rankPassed(results)
assert.ok(rows.length>1)
assert.equal(rows[0].id,selected)
for(const r of rows)assert.equal(digest(read(path.join(rev,'candidates',r.id,'board',member))),r.sha)
const design=JSON.parse(read(path.join(rev,'agent/design.json')))
const raw=importedBoard(read(path.join(rev,'agent/layout-checkpoint/board',member)),design)
const key=caseKey(design,raw)
let layouts
chooseLayout(raw,{...design,autoFitBoard:!design.fixedSize&&!design.dip40&&!design.moduleFit},0,{},
  {policy:'compare',onRanked:batch=>{layouts=batch}})
const strategies=items=>items.map(l=>l.placementSummary.selected)
const off=strategies(routingExperience(root,key,false).order(layouts))
const enabled=routingExperience(root,key)
const on=strategies(enabled.order(layouts))
assert.deepEqual([...off].sort(),[...on].sort())
assert.ok(enabled.hit)
assert.equal(on[0],rows[0].strategy)
assert.equal(enabled.reference,rows[0].sha.slice(0,12))
const stale=routingExperience(root,caseKey({...design,layers:design.layers===2?4:2},raw))
assert.equal(stale.order(layouts),layouts)
assert.equal(stale.hit,undefined)
console.log({off,on,reference:enabled.reference,changedLayersSkipped:true})
