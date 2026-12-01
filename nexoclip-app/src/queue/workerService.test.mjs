import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

for (const kind of ['image', 'video']) {
  test(kind + ' starts with only its own worker module installed', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'worker-start-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, 'queue'));
    await mkdir(join(root, 'db'));
    await writeFile(join(root, 'package.json'), '{"type":"module"}');
    await writeFile(join(root, 'db/migrate.js'), 'export async function waitForMigrations() {}');
    const entry = join(root, 'queue/workerService.mjs');
    await copyFile(new URL('./workerService.mjs', import.meta.url), entry);
    const factory = kind === 'image' ? 'createImageWorker' : 'createVideoWorker';
    await writeFile(join(root, 'queue', kind + 'Worker.mjs'),
      'export function ' + factory + '() { process.exit(42); }');
    const run = spawnSync(process.execPath, [entry], {
      env: { GENERATION_WORKER_KIND: kind }, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(run.status, 42, run.stderr);
  });
}
