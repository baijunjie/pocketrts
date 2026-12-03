/** Worker entry for the tests: serves the dots simulation from a Node worker thread through `serveSim`. */
import { parentPort } from 'node:worker_threads';
import { serveSim, SimHost, type SimWorkerScope } from '../src/index.js';
import { rules, schema } from './dots.js';

const port = parentPort!;
const scope: SimWorkerScope = {
  onmessage: null,
  postMessage: (msg, transfer) => port.postMessage(msg, transfer),
};
port.on('message', data => scope.onmessage?.({ data }));
serveSim(new SimHost(rules, schema), scope);
