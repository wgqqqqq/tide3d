import { execFileSync } from 'node:child_process';
import { resolve, join } from 'node:path';
const root = resolve(process.env.TIDE_JS_OUT || 'target/campus');
for (const host of ['r180', 'r188', 'web']) {
  const gl = host !== 'web';
  console.log(host);
  execFileSync(process.execPath, ['tools/three/native/web.mjs', ...(gl ? ['--webgl'] : [])], {
    env: { ...process.env, TIDE_JS_OUT: gl ? join(root, host) : root },
    stdio: 'inherit',
  });
}
