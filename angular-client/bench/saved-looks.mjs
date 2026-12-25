// How well saved graphs' lines can be told apart, and live lines seen over them (#1141): opens /overlay-bench headless
// and reads what its canvases show. Prints one JSON object; synthetic data, no backend.
//
//   node bench/saved-looks.mjs <url> [--parts=identity,contrast] [--probes=<folder>]
//
// closeToAnotherPct: how much of the saved lines runs within 4 px of another of its topic, where they merge.
// identity: at points every 10 px along each saved line, how far (px) the nearest badge naming its saved graph is, on
//   the same line. A badge counts only if it can be read: no other badge and no live line over its letter.
// liveContrast: along the live lines, the contrast (WCAG) of a live line with what is just above and below it, for each
//   kind of color vision: with no saved graph, with five, and with five drawn as #1099 drew one, 60% see-through.
// --probes writes a sheet of random points on saved lines, in grey, for a person to name (probes.png), with no legend
//   entry lit, and the answers (probes.json): once with badges and once with dashes alone.
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const { chromium } = createRequire(`${execSync('npm root -g', { encoding: 'utf8' }).trim()}/`)('playwright');
const args = process.argv.slice(2);
const origin = new URL(args.find((arg) => !arg.startsWith('--')) ?? 'http://localhost:4225').origin;
const probesFolder = args.find((arg) => arg.startsWith('--probes='))?.slice('--probes='.length);

/** Machado et al. (2009) at full severity, on linear RGB; achromatopsia keeps luminance alone. */
const GREY = [0.2126, 0.7152, 0.0722];
const VISION = {
  normal: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1]
  ],
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998]
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881]
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039]
  ],
  achromatopsia: [GREY, GREY, GREY]
};

/**
 * Before the page loads: notes the letters the saved chart's last draw put on its canvas and where, and, as asked,
 * leaves the badges out or draws the saved lines as #1099 did, solid and see-through.
 */
function watchSavedCanvas({ noBadges, as1099 }) {
  const proto = CanvasRenderingContext2D.prototype;
  const isSaved = (context) => context.canvas.dataset?.layer === 'saved';
  window.__badges = [];
  const { clearRect, fillText, fill, stroke } = proto;
  proto.clearRect = function (...rect) {
    if (isSaved(this)) window.__badges = [];
    return clearRect.apply(this, rect);
  };
  proto.fillText = function (text, ...rest) {
    if (isSaved(this)) {
      const { e, f } = this.getTransform();
      window.__badges.push({ letter: text, x: e / devicePixelRatio, y: f / devicePixelRatio });
      if (noBadges) return;
    }
    return fillText.call(this, text, ...rest);
  };
  proto.fill = function (...path) {
    if (!(isSaved(this) && noBadges)) return fill.apply(this, path);
  };
  proto.stroke = function (...path) {
    if (!isSaved(this)) return stroke.apply(this, path);
    // A badge's outline is the live line's own color; the lines are that mixed 60:40 with the page's #101010
    const isBadge = this.textBaseline === 'middle' || (this.lineJoin === 'miter' && this.getTransform().e !== 0);
    if (isBadge && noBadges) return;
    if (!isBadge && as1099) {
      const live = [1, 3, 5].map((i) => Math.round((parseInt(this.strokeStyle.slice(i, i + 2), 16) - 6.4) / 0.6));
      this.strokeStyle = `rgba(${live.join()}, 0.6)`;
      this.setLineDash([]);
      this.lineWidth = 1;
    }
    return stroke.apply(this, path);
  };
}

const browser = await chromium.launch({ args: ['--use-mock-keychain'] });

/** The bench page with `runs` saved graphs, once live lines have grown for a while, zoomed in `zoom` times. */
async function open({ query, runs = 5, zoom = 1, width = 1440, height = 900, liveMs = 20_000, scale = 1, ...watch }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
  await context.route((url) => url.origin !== origin, (route) => route.abort()); // prettier-ignore
  await context.routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
  const page = await context.newPage();
  await page.addInitScript(watchSavedCanvas, watch);
  await page.goto(`${origin}/overlay-bench?saved=${runs}&${query}`);
  await page.waitForFunction(() => document.body.dataset.ready === '1');
  await page.waitForTimeout(liveMs);
  if (zoom > 1) await page.evaluate((factor) => window.overlayBench.zoom(factor), zoom);
  await page.waitForTimeout(500);
  return { page, context };
}

/** In the page: every line as drawn, in canvas px: the live ones, and the saved ones with their saved graph's letter. */
function readLines() {
  const { chart: live } = ng.getComponent(document.querySelector('graph'));
  const saved = Object.values(live.constructor.instances).find(({ canvas }) => canvas.dataset.layer === 'saved');
  const topics = live.data.datasets.length;
  const pixels = (chart, i) => chart.getDatasetMeta(i).data.map(({ x, y }) => [x, y]);
  return {
    area: { ...live.chartArea },
    live: live.data.datasets.map((_, i) => pixels(live, i)),
    saved: (saved?.data.datasets ?? []).map((_, i) => ({
      letter: String.fromCharCode(65 + Math.floor(i / topics)),
      topic: i % topics,
      points: pixels(saved, i)
    })),
    badges: window.__badges
  };
}

const yAt = (points, x) => {
  const i = points.findIndex(([px]) => px >= x);
  if (i <= 0) return i === 0 && points[0][0] === x ? points[0][1] : undefined;
  const [[x0, y0], [x1, y1]] = [points[i - 1], points[i]];
  return x1 === x0 ? y1 : y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
};
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] * 100) / 100
    : null;
};

/** How far (px, up or down) the nearest other saved line of its topic is from a line at x. */
const gapToAnother = (saved, line, x) =>
  Math.min(
    ...saved
      .filter((other) => other !== line && other.topic === line.topic)
      .map((other) => Math.abs((yAt(other.points, x) ?? 1e9) - yAt(line.points, x)))
  );

/** How much of the saved lines is under 4 px from another, where they merge and no look can part them. */
function closeToAnother(saved, area) {
  const gaps = saved.flatMap((line) => {
    const at = [];
    for (let x = area.left; x <= area.right; x += 10)
      if (yAt(line.points, x) !== undefined) at.push(gapToAnother(saved, line, x));
    return at;
  });
  return Math.round((100 * gaps.filter((gap) => gap < 4).length) / gaps.length);
}

/** How far each point of each saved line is from a badge that names it and can be read. */
function measureIdentity({ area, live, saved, badges }) {
  const readable = badges.filter(({ x, y }, i) => {
    const covered = badges.some((other, j) => j !== i && Math.hypot(other.x - x, other.y - y) < 14);
    // A live line is 3 px wide and a letter about 7: this close, it crosses the letter
    const crossed = live.some((points) => points.some(([px, py]) => Math.abs(px - x) < 4 && Math.abs(py - y) < 5));
    return !covered && !crossed;
  });
  const distances = [];
  let unnamed = 0;
  for (const { letter, points } of saved) {
    const own = readable.filter((badge) => badge.letter === letter && Math.abs((yAt(points, badge.x) ?? 1e9) - badge.y) < 2);
    for (let x = area.left; x <= area.right; x += 10) {
      if (yAt(points, x) === undefined) continue;
      if (own.length) distances.push(Math.min(...own.map((badge) => Math.abs(badge.x - x))));
      else unnamed++;
    }
  }
  return {
    lines: saved.length,
    closeToAnotherPct: closeToAnother(saved, area),
    badges: badges.length,
    readableBadges: readable.length,
    pxToOwnBadge: { p50: percentile(distances, 50), p95: percentile(distances, 95), max: percentile(distances, 100) },
    pointsOnLinesWithNoReadableBadge: unnamed
  };
}

/** In the page: the composited canvases' contrast between each live line and what is just beside it, per color vision. */
function measureLiveContrast(vision) {
  const { chart: live } = ng.getComponent(document.querySelector('graph'));
  const flat = document.createElement('canvas');
  flat.width = live.canvas.width;
  flat.height = live.canvas.height;
  const context = flat.getContext('2d', { willReadFrequently: true });
  context.fillStyle = '#101010';
  context.fillRect(0, 0, flat.width, flat.height);
  for (const canvas of document.querySelectorAll('graph canvas'))
    if (canvas.width === flat.width) context.drawImage(canvas, 0, 0);
  const { data } = context.getImageData(0, 0, flat.width, flat.height);
  const liveData = live.ctx.getImageData(0, 0, flat.width, flat.height).data;
  // Grid lines, which the live chart draws too, are fainter than this
  const isLive = (x, y) => liveData[(Math.round(y) * flat.width + Math.round(x)) * 4 + 3] > 60;
  const luminance = (x, y, matrix) => {
    const at = (Math.round(y) * flat.width + Math.round(x)) * 4;
    const linear = [0, 1, 2].map((i) => {
      const v = data[at + i] / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    const seen = matrix.map((row) =>
      Math.min(
        1,
        Math.max(
          0,
          row.reduce((sum, m, i) => sum + m * linear[i], 0)
        )
      )
    );
    return 0.2126 * seen[0] + 0.7152 * seen[1] + 0.0722 * seen[2];
  };
  const result = {};
  const { chartArea } = live;
  for (const [kind, matrix] of Object.entries(vision)) {
    const contrasts = [];
    live.data.datasets.forEach((_, i) => {
      const points = live.getDatasetMeta(i).data;
      for (let k = 1; k < points.length - 1; k++) {
        const { x, y } = points[k];
        if (y < chartArea.top + 1 || y > chartArea.bottom - 1) continue;
        const on = luminance(x, y, matrix);
        for (const side of [-1, 1]) {
          // The first pixel up or down that no live line touches: beyond the line itself, however thick it wiggles
          let beside = y;
          while (Math.abs(beside - y) < 40 && isLive(x, beside)) beside += side;
          if (isLive(x, beside)) continue;
          const off = luminance(x, beside, matrix);
          contrasts.push((Math.max(on, off) + 0.05) / (Math.min(on, off) + 0.05));
        }
      }
    });
    contrasts.sort((a, b) => a - b);
    const at = (p) => Math.round(contrasts[Math.floor(p * (contrasts.length - 1))] * 100) / 100;
    result[kind] = {
      p5: at(0.05),
      p50: at(0.5),
      under1_5Pct: Math.round((1000 * contrasts.filter((c) => c < 1.5).length) / contrasts.length) / 10
    };
  }
  return result;
}

const LAPS = 'topics=2&data=laps';
const identityViews = {
  'laps, 1440 px': { query: LAPS },
  'laps, 1440 px, 4x zoom': { query: LAPS, zoom: 4 },
  'laps, 390 px phone': { query: LAPS, width: 390, height: 844 },
  'laps, 10 topics': { query: 'topics=10&data=laps' },
  'dense waves, 1 minute of 20': { query: 'topics=2', zoom: 20 }
};
const output = { identity: {}, liveContrast: {} };
const parts = args
  .find((arg) => arg.startsWith('--parts='))
  ?.slice('--parts='.length)
  .split(',') ?? ['identity', 'contrast'];
try {
  for (const [name, view] of Object.entries(parts.includes('identity') ? identityViews : {})) {
    const { page, context } = await open(view);
    output.identity[name] = measureIdentity(await page.evaluate(readLines));
    await context.close();
  }
  const contrastViews = { laps: { query: LAPS }, 'dense waves': { query: 'topics=2', zoom: 20 } };
  for (const [data, view] of Object.entries(parts.includes('contrast') ? contrastViews : {})) {
    for (const [name, how] of Object.entries({ none: { runs: 0 }, five: {}, 'five, see-through': { as1099: true } })) {
      const { page, context } = await open({ ...view, ...how });
      output.liveContrast[`${data}: ${name}`] = await page.evaluate(measureLiveContrast, VISION);
      await context.close();
    }
  }
  if (probesFolder) await writeProbes(probesFolder);
} finally {
  await browser.close();
}
console.log(JSON.stringify(output, null, 2));

/** Fifteen random points on saved lines, each dotted in a crop of the graph in grey, with badges, then with dashes alone. */
async function writeProbes(folder) {
  mkdirSync(folder, { recursive: true });
  const answers = {};
  for (const [sheet, noBadges] of Object.entries({ badges: false, 'dashes-only': true })) {
    const { page, context } = await open({ query: LAPS, noBadges, scale: 2 });
    const { area, saved } = await page.evaluate(readLines);
    const canvasBox = await page.locator('graph canvas:not([data-layer])').boundingBox();
    const probes = Array.from({ length: 15 }, () => {
      const line = saved[Math.floor(Math.random() * saved.length)];
      const x = area.left + 120 + Math.random() * (area.right - area.left - 240);
      return {
        letter: line.letter,
        gap: Math.round(gapToAnother(saved, line, x)),
        x: canvasBox.x + x,
        y: canvasBox.y + yAt(line.points, x)
      };
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'achromatopsia' });
    const crops = [];
    for (const { x, y } of probes) {
      await page.evaluate(
        ([left, top]) => {
          document.getElementById('probe')?.remove();
          const dot = document.createElement('div');
          dot.id = 'probe';
          dot.style.cssText = `position:fixed;left:${left - 3}px;top:${top - 3}px;width:6px;height:6px;background:#fff;border-radius:50%`;
          document.body.append(dot);
        },
        [x, y]
      );
      const clip = { x: x - 150, y: Math.max(61, y - 90), width: 300, height: 180 };
      crops.push((await page.screenshot({ clip })).toString('base64'));
    }
    const images = crops.map(
      (crop, i) => `<figure><figcaption>${i + 1}</figcaption><img src="data:image/png;base64,${crop}"></figure>`
    );
    await page.setViewportSize({ width: 1240, height: 1200 });
    await page.setContent(
      `<body style="margin:0;background:#444;color:#fff;font:16px sans-serif;display:grid;grid-template-columns:repeat(4,1fr);gap:8px"><style>figure{margin:0}img{width:300px}</style>${images.join('')}`
    );
    await page.screenshot({ path: join(folder, `${sheet}.png`), fullPage: true });
    answers[sheet] = probes.map(({ letter, gap }) => ({ letter, gapToNearestLinePx: gap }));
    await context.close();
  }
  writeFileSync(join(folder, 'answers.json'), JSON.stringify(answers));
}
