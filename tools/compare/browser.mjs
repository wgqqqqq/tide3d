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

export async function launch(profile) {
  const { chromium } = await playwright();
  // Restart the browser with the same on-disk origin storage for save tests.
  const start = (options = {}) => {
    const config = { ...options, headless: true };
    return profile ? chromium.launchPersistentContext(profile, config) : chromium.launch(config);
  };
  const executablePath = process.env.CHROME_PATH;
  if (executablePath) return start({ executablePath });
  // Prefer a local stable Chrome if installed. Never download a browser on launch.
  try {
    return await start({ channel: 'chrome' });
  } catch {
    return start();
  }
}
