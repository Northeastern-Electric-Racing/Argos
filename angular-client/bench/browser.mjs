// The browser the benchmarks run in.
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
 * Headless Chromium at 1x on software rendering, or on the GPU (ANGLE on Metal, macOS) with BENCH_GPU=1. Headed:
 * Google Chrome in a visible window; BENCH_SW=1 turns the GPU off (software compositing, SwiftShader for WebGL), and
 * occluded-window throttling is off so a covered window keeps drawing.
 */
export async function launchChromium({ headed = false } = {}) {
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
