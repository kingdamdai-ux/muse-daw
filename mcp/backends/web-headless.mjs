import { once } from 'node:events';
import { rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createDevServer } from '../../tools/dev-server.mjs';
import { launchChromium } from '../../tools/chromium.mjs';
import { AudioBackendAdapter } from './backend-interface.mjs';

export class WebHeadlessBackend extends AudioBackendAdapter {
  masterReuseCount = 0;
  #server;
  #browser;
  #page;
  #assetFiles = new Map();
  #stemFiles = new Map();
  #owners = new Map();

  #setAssets(paths) {
    this.#assetFiles.clear();
    for (const [uri, path] of paths ?? []) {
      this.#assetFiles.set('/__muse_assets/' + uri.slice('muse-asset://'.length), path);
    }
  }

  async withStems(stems, consume) {
    const urls = [];
    try {
      for (const { trackId, path, key } of stems) {
        const url = '/__muse_stems/' + (typeof key === 'string' && /^[a-f0-9]{64}$/.test(key) ? key : randomUUID()) + '.wav';
        const owners = this.#owners.get(url) ?? new Set();
        const owner = { path };
        owners.add(owner);
        this.#owners.set(url, owners);
        this.#stemFiles.set(url, path);
        urls.push([trackId, url, owner]);
      }
      return await consume(Object.fromEntries(urls));
    } finally {
      for (const [, url, owner] of urls) {
        const owners = this.#owners.get(url);
        owners.delete(owner);
        if (owners.size) this.#stemFiles.set(url, owners.values().next().value.path);
        else {
          this.#owners.delete(url);
          this.#stemFiles.delete(url);
        }
      }
    }
  }

  async #getPage() {
    if (this.#browser?.isConnected() && this.#page && !this.#page.isClosed()) return this.#page;
    await this.dispose();
    try {
      this.#browser = await launchChromium();
      this.#server = createDevServer(undefined, { stemFiles: this.#stemFiles, assetFiles: this.#assetFiles });
      const listening = once(this.#server, 'listening');
      this.#server.listen(0, '127.0.0.1');
      await listening;
      this.#page = await this.#browser.newPage({ acceptDownloads: true });
      await this.#page.goto('http://127.0.0.1:' + this.#server.address().port + '/tests/headless-runner.html');
      await this.#page.waitForFunction(() => Boolean(window.__MUSE_HEADLESS__));
      return this.#page;
    } catch (error) {
      await this.dispose();
      throw error;
    }
  }

  #resolveProject(project) {
    project = structuredClone(project);
    for (const track of project.tracks) {
      const patch = this.patchResolver.resolve(track.instrument);
      if (patch) track.instrument.params = patch.settings;
    }
    return project;
  }

  async analyzeMix({ project, assetPaths, ...options }) {
    this.#setAssets(assetPaths);
    const page = await this.#getPage();
    return page.evaluate(args => window.__MUSE_HEADLESS__.analyzeProject(args),
      { ...options, project: this.#resolveProject(project) });
  }

  async renderExport({ outputPath, project, assetPaths, ...options }) {
    this.#setAssets(assetPaths);
    const page = await this.#getPage();
    const temporaryPath = outputPath + '.' + randomUUID() + '.tmp';
    try {
      // Changing sample rates (e.g. 24-bit to 16-bit) can require a full
      // offline pass before the first download event, even for a single WAV.
      const bars = (options.endBar ?? project.transport?.totalBars ?? 1) - (options.startBar ?? 1) + 1;
      const renderTimeout = Math.max(120000, bars * 6000);
      // Register before rendering, then wait for the Blob download to finish.
      const [{ reused, ...metadata }, download] = await Promise.all([
        page.evaluate(args => window.__MUSE_HEADLESS__.downloadRender(args),
          { ...options, project: this.#resolveProject(project) }),
        // A stem archive renders each bus and return before the first download event.
        page.waitForEvent('download', { timeout: options.stems ? Math.max(600000, renderTimeout) : renderTimeout }),
      ]);
      if (reused) this.masterReuseCount++;
      await download.saveAs(temporaryPath);
      await download.delete();
      await rename(temporaryPath, outputPath);
      return { outputPath, format: options.format, ...metadata };
    } catch (error) {
      // Closing the page cancels a pending download waiter after a failed render.
      await page.close();
      this.#page = undefined;
      throw error;
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }

  async dispose() {
    const browser = this.#browser;
    const server = this.#server;
    this.#page = this.#browser = this.#server = undefined;
    try {
      await browser?.close();
    } finally {
      if (server?.listening) await new Promise(resolve => server.close(resolve));
    }
  }
}
