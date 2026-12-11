import { existsSync } from 'node:fs';

export class BrowserUnavailableError extends Error {}

export async function launchChromium() {
  const { chromium } = await import('playwright-core');
  const paths = [
    process.env.CHROMIUM_PATH, process.env.CHROME_PATH,
    '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
  ];
  const candidates = [
    ...paths.filter(path => path && existsSync(path)).map(executablePath => ({ executablePath })),
    { channel: 'chrome' }, { channel: 'msedge' },
    ...(existsSync(chromium.executablePath()) ? [{ executablePath: chromium.executablePath() }] : []),
  ];
  const errors = [];
  const missingExecutable = /executable doesn't exist|distribution .+ is not found/i;
  for (const candidate of candidates) {
    try {
      return await chromium.launch({ ...candidate, headless: true, timeout: 15000 });
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.every(error => missingExecutable.test(error.message))) {
    throw new BrowserUnavailableError('Chromium is unavailable. Install Chromium or set CHROMIUM_PATH.');
  }
  throw new Error(`Unable to launch Chromium: ${errors.find(error =>
    !missingExecutable.test(error.message))?.message ?? errors[0]?.message}`);
}
