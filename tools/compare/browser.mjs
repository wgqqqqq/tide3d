import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

async function playwright() {
  if (process.env.PLAYWRIGHT_PATH) return import(process.env.PLAYWRIGHT_PATH);
  try {
    return await import('playwright');
  } catch (err) {
    if (err.code !== 'ERR_MODULE_NOT_FOUND') throw err;
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const root = execFileSync(npm, ['root', '-g'], { encoding: 'utf8' }).trim();
    const file = join(root, 'playwright', 'index.mjs');
    if (!existsSync(file))
      throw Error('Install Playwright or set PLAYWRIGHT_PATH. See docs/compare.md.');
    return import(pathToFileURL(file).href);
  }
}

export async function launch() {
  const { chromium } = await playwright();
  const executablePath = process.env.CHROME_PATH;
  if (executablePath) return chromium.launch({ executablePath });
  // Prefer a local stable Chrome if installed. Never download a browser on launch.
  try {
    return await chromium.launch({ channel: 'chrome' });
  } catch {
    return chromium.launch();
  }
}
