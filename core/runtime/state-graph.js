import {errorMessage} from './project-store.js'
export function createStateGraph({ initialState, nodes, maxSteps = 24, onTransition }) {
  if (!Object.hasOwn(nodes, initialState)) throw Error('初始节点不存在')
  return {
    async run(context = {}, {signal, onStep, resumeAt} = {}) {
      let node = resumeAt ?? initialState
      const trace = [], visits = Object.create(null)
      while (node) {
        signal?.throwIfAborted()
        if (trace.length >= maxSteps) throw Object.assign(Error('已达到状态图步数上限'), {trace})
        if (!Object.hasOwn(nodes, node)) throw Error('未知节点 ' + node)
        const start = performance.now(), attempt = visits[node] = (visits[node] || 0) + 1
        onStep?.(node, attempt)
        let result, error
        try {
          result = await nodes[node](context, {signal, attempt, trace})
          signal?.throwIfAborted()
          if (typeof result === 'string') result = {next:result}
        } catch (e) { error = e }
        const event = {node, status:error ? signal?.aborted ? 'cancelled':'failed' : 'done',
          summary:error ? errorMessage(error) : result?.summary ?? node, ms:Math.round(performance.now()-start), detail:result?.detail ?? null}
        trace.push(event)
        await onTransition?.(event, context)
        if (error) throw error
        node = result?.next
        if(result?.pause)return {context,trace,resumeAt:node}
      }
      return {context, trace}
    }
  }
}
