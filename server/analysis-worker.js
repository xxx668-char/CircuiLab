import {parentPort,workerData} from 'node:worker_threads'
import {analyzeBoardScope} from '../core/eda/erc-drc.js'
parentPort.postMessage(analyzeBoardScope(workerData.board,workerData.scope))
