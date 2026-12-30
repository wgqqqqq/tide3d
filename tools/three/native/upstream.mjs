// Runtime SDK inputs only. Comparison suites can still use a full checkout.
// npm's 0.188.0 tarball has a different GLTFLoader from this commit.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import lock from './three.lock.json' with { type: 'json' };

const exec = promisify(execFile);
const options = { encoding: 'buffer', maxBuffer: 4 << 20 };
export const revision = lock.revision;

async function download(file) {
  const url = 'https://raw.githubusercontent.com/mrdoob/three.js/' + revision + '/' + file;
  try {
    const { stdout } = await exec(
      'curl',
      [
        '--disable',
        '--fail',
        '--silent',
        '--show-error',
        '--max-time',
        '45',
        '--retry',
        '1',
        '--retry-max-time',
        '60',
        url,
      ],
      options,
    );
    return stdout;
  } catch (cause) {
    throw Error('Cannot fetch ' + url + '. Check curl/network or set THREE_DIR. ' + cause.message, {
      cause,
    });
  }
}

function verified(file, bytes, origin) {
  if (createHash('sha256').update(bytes).digest('hex') !== lock.sha256[file])
    throw Error('three.js r188 SHA-256 mismatch for ' + origin + '. Refusing unverified bytes.');
  return bytes;
}

export function threeSource({
  checkout = process.env.THREE_DIR || (existsSync('../three.js/.git') && '../three.js'),
  cache = resolve('target/three-source', revision),
  offline = process.env.TIDE_THREE_OFFLINE === '1',
  fetchFile = download,
} = {}) {
  return async (file) => {
    const locked = Object.hasOwn(lock.sha256, file);
    if (checkout) {
      // Keep the original git path for local comparisons and extra addons.
      try {
        const { stdout } = await exec(
          'git',
          ['-C', resolve(checkout), 'show', revision + ':' + file],
          options,
        );
        return locked ? verified(file, stdout, checkout + '/' + file) : stdout;
      } catch (cause) {
        throw Error(
          'Expected three.js ' +
            revision +
            ':' +
            file +
            ' in ' +
            checkout +
            '. Check THREE_DIR and the pinned commit. ' +
            cause.message,
          { cause },
        );
      }
    }
    if (!locked)
      throw Error('Unpinned three.js input ' + file + '. Set THREE_DIR for additional examples.');
    const path = join(cache, file);
    try {
      return verified(file, await readFile(path), path);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (offline)
      throw Error(
        'Missing offline three.js file ' + path + '. Warm the cache online or set THREE_DIR.',
      );
    const bytes = verified(file, await fetchFile(file), 'download of ' + file);
    await mkdir(dirname(path), { recursive: true });
    const tmp = path + '.' + randomUUID();
    try {
      await writeFile(tmp, bytes, { flag: 'wx' });
      await rename(tmp, path);
    } finally {
      await rm(tmp, { force: true });
    }
    return bytes;
  };
}
