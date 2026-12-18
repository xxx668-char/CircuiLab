import type {Context} from '@deepseek-ai/cordis'
import {defineTool} from '@deepseek-ai/dsh-tools'
import {runPcbTask} from './client.mjs'

export const name='circuilab-pcb'
export const inject=['tools']

export function apply(ctx:Context){
  ctx.tools.register(defineTool({
    name:'pcb_run_task',
    description:'Read or verify the preselected CircuiLab project, returning bounded evidence.',
    parameters:{
      operation:{type:'string',enum:['inspect','verify'],required:true,description:'Inspect or verify'},
    },
    output:{
      schema:{type:'object',additionalProperties:true},
      render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}],
    },
    execute(args,exec){
      return runPcbTask({baseUrl:process.env.CIRCUILAB_HARNESS_URL,token:process.env.CIRCUILAB_HARNESS_TOKEN,
        operation:args.operation,signal:exec.signal})
    }
  }))
}
