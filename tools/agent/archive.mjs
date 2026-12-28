// A run ID authenticates the exact metadata bytes, which in turn pin the code
// and optional image. It is safe to replay only IDs from a trusted local run.
import { createHash, randomUUID } from 'node:crypto';
import {
  constants,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';

export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const idFor = (bytes) => 'run-' + hash(bytes);
const exclusive = { flag: 'wx', mode: 0o600 };

// Refuse redirects anywhere below the workspace, including the run directory.
async function directory(root, parts, create) {
  let dir = root;
  for (const part of ['target', 'agent', ...parts]) {
    dir = join(dir, part);
    if (create) {
      try {
        await mkdir(dir, { mode: 0o700 });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    if (!(await lstat(dir)).isDirectory()) throw new Error('Expected a directory at ' + dir);
  }
  return dir;
}

async function read(path) {
  if (!(await lstat(path)).isFile()) throw new Error('Expected a regular file at ' + path);
  return readFile(path, { flag: constants.O_RDONLY | constants.O_NOFOLLOW });
}

export async function save(root, record, bundle, png) {
  const runs = await directory(root, ['runs'], true);
  const metadata = JSON.stringify({
    ...record,
    nonce: randomUUID(),
    pngSha256: png ? hash(png) : null,
  });
  const runId = idFor(metadata);
  const dir = join(runs, runId);
  const temp = await mkdtemp(join(runs, '.saving-'));
  try {
    await writeFile(join(temp, 'bundle.js'), bundle, exclusive);
    if (png) await writeFile(join(temp, 'final.png'), png, exclusive);
    await writeFile(join(temp, 'run.json'), metadata, exclusive);
    await rename(temp, dir);
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
  return { runId, png: png ? join(dir, 'final.png') : null };
}

export async function load(root, id) {
  if (!/^run-[a-f0-9]{64}$/.test(id)) throw new Error('Expected a run ID from simulate or profile');
  const dir = await directory(root, ['runs', id], false);
  const metadata = await read(join(dir, 'run.json'));
  if (idFor(metadata) !== id) throw new Error('Run metadata checksum mismatch');
  const record = JSON.parse(metadata);
  if (record.version !== 1) throw new Error('Unsupported run format');
  const bundle = await read(join(dir, 'bundle.js'));
  if (hash(bundle) !== record.buildId) throw new Error('Run bundle checksum mismatch');
  if (record.pngSha256 !== null && hash(await read(join(dir, 'final.png'))) !== record.pngSha256) {
    throw new Error('Run image checksum mismatch');
  }
  return { record, bundle };
}

export async function saveCapture(root, id, host, tick, png) {
  const dir = await directory(root, ['screenshots'], true);
  const path = join(dir, `${id}-${host}-${tick}-${randomUUID()}.png`);
  await writeFile(path, png, exclusive);
  return path;
}
