// Author check. Record all attempts including compilation and runtime failures.
import { appendFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { smoke } from './harness.mjs';
const [mode, source, output] = process.argv.slice(2);
const dir = resolve(output);
mkdirSync(dir, { recursive: true });
const event = { started: Date.now(), mode };
try {
  event.result = await smoke(resolve(source, 'main.ts'), mode, dir);
  console.log(
    'Interactive WebGPU startup and ArrowRight input passed.',
    JSON.stringify(event.result),
  );
} catch (e) {
  event.error = e.message.replaceAll(process.cwd(), '<package>');
  console.error(event.error);
  process.exitCode = 1;
} finally {
  event.ended = Date.now();
  appendFileSync(join(dir, 'attempts.jsonl'), JSON.stringify(event) + '\n');
}
