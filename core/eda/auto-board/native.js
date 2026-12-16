import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
export const member = 'pcb/PCB1.epcb2',
  sheet = 'sch/Schematic1/P1.esch2',
  manifest = 'Circuit.eprj3';
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const hashFile = async (f) => digest(await readFile(f));
export async function validateFile(cli, file) {
  const f = await cli.formatValidate(file);
  if (!f.ok || !f.valueOk || f.summary?.error !== 0 || f.summary.warning !== 0)
    throw Error(
      '文件格式检查未通过 ' +
        (f.problems ?? [])
          .filter((p) => p.severity !== 'info')
          .slice(0, 4)
          .map((p) => p.code + ' ' + p.message)
          .join(' '),
    );
}
export async function withBoard({ cli, dir, ids, signal }, fn) {
  signal.throwIfAborted();
  const file = path.join(dir, manifest);
  if (path.relative(file, await realpath(file))) throw Error('禁止使用路径链接');
  const session = await cli.openHeadlessSession(file, { dataDir: path.dirname(dir), signal });
  try {
    if (!session.headless || session.pcbs?.length !== 1 || session.pcbs[0].uuid !== ids.pcb)
      throw Error('未连接到本次新建工程');
    const call = async (code, args = {}) => {
      signal.throwIfAborted();
      const out = await cli.invokeSession(
        session.sessionId,
        `
 const {projectId,ids}=__CLI__.args;
 const boards=await eda.dmt_Board.getAllBoardsInfo();
 if(boards.length!==1||boards[0].schematic?.page?.length!==1||boards[0].schematic.page[0].uuid!==ids.page||boards[0].pcb?.uuid!==ids.pcb)throw Error('wrong board');
 const use=async id=>{const tab=await eda.dmt_EditorControl.openDocument(id);if(!tab||!await eda.dmt_EditorControl.waitForDocumentReady(tab,25000)||(await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid!==id)throw Error('wrong document');return tab};
 const schOptions={projectId,schematicName:'Schematic1',pageName:'P1'};
 const ok=v=>{if(!v?.ok)throw Error('source API: '+JSON.stringify(v?.error||'unknown').slice(0,220));return v.value};
 const persist=async()=>ok(await eda.sch_SourceDocument.waitForPersistReady({projectId,timeoutMs:60000}));
 const stable=async()=>{const q=await eda.sch_Document.waitForAllDocsConsistent({timeoutMs:60000});if(!q.ok)throw Error('原理图仍在同步')};
 const view=async()=>{const f=await eda.sch_ManufactureData.getSvgFile('Circuit');if(!f)throw Error('原理图预览失败');const a=new Uint8Array(await f.arrayBuffer());let s='';for(let i=0;i<a.length;i+=8192)s+=String.fromCharCode(...a.slice(i,i+8192));return btoa(s)};
 ` + code,
        { ...args, ids, projectId: session.project.uuid }, { signal, timeoutMs: 115000 },
      );
      signal.throwIfAborted();
      return out;
    };
    return await fn(call);
  } finally {
    await cli.closeSession(session.sessionId);
  }
}

