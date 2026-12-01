import http from 'node:http';
import { waitForMigrations } from '../db/migrate.js';

const kind = process.env.GENERATION_WORKER_KIND;
let createWorker;
switch (kind) {
  case 'image':
    ({ createImageWorker: createWorker } = await import('./imageWorker.mjs'));
    break;
  case 'video':
    ({ createVideoWorker: createWorker } = await import('./videoWorker.mjs'));
    break;
  case 'motion':
    ({ createMotionWorker: createWorker } = await import('./motionWorker.mjs'));
    break;
  default:
    throw new Error('GENERATION_WORKER_KIND must be image, video or motion');
}

await waitForMigrations();
const worker = await createWorker();
const server = http.createServer((request, response) => {
  if (request.url === '/healthz') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"ok":true}');
    return;
  }
  response.writeHead(404);
  response.end();
});

server.listen(Number(process.env.PORT || 8080), '0.0.0.0');

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  server.close();
  await worker.close();
  process.exit(0);
}

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
