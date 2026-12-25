// What the overlay-bench scripts share: finding Playwright, launching the browser, and opening the page off the backend.
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

/** Playwright isn't a dependency of the client; use a global install when the client doesn't have it. */
async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return createRequire(`${root}/`)('playwright');
  }
}

/**
 * Chromium, headless on software rendering unless BENCH_GPU=1 (ANGLE on Metal, macOS). Headed: Google Chrome in a
 * visible window, where BENCH_SW=1 turns the GPU off (software compositing, SwiftShader for WebGL), and
 * occluded-window throttling is off so a covered window keeps drawing.
 */
export async function launch({ headed = false } = {}) {
  const { chromium } = await loadPlaywright();
  return chromium.launch(
    headed
      ? {
          channel: 'chrome',
          headless: false,
          args: [
            '--use-mock-keychain',
            '--enable-precise-memory-info',
            '--window-size=1440,1000',
            '--window-position=0,0',
            '--disable-backgrounding-occluded-windows',
            '--disable-renderer-backgrounding',
            '--disable-background-timer-throttling',
            ...(process.env.BENCH_SW ? ['--disable-gpu', '--enable-unsafe-swiftshader'] : [])
          ]
        }
      : {
          headless: true,
          args: [
            '--use-mock-keychain',
            '--enable-precise-memory-info',
            ...(process.env.BENCH_GPU ? ['--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist'] : [])
          ]
        }
  );
}

/** Opens `url` in a context of its own, and resolves once the page has drawn its graph. Close the context when done. */
export async function openBench(browser, url, { headed = false, name = '' } = {}) {
  const context = await browser.newContext({ viewport: headed ? null : { width: 1440, height: 900 } });
  // Synthetic data only: cut the app shell off from any backend running on this machine, whose live topics would
  // load the main thread unevenly across scenarios. The dev server (same origin) still serves the client.
  await context.route(
    (requested) => requested.origin !== url.origin,
    (route) => route.abort()
  );
  await context.routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error(`[${name}] page error: ${error.message}`));
  console.error(`[${name}] ${url}`);
  await page.goto(url.href);
  await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
  return { context, page };
}
