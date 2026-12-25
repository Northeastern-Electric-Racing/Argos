// The graph page without a backend: a synthetic car's topics, plotting live over a saved Run of the same car (#1143).
// Used by saved-gap-hover.demo.js, and by bench/try-saved-gap.mjs to try the page by hand. Needs a development build:
// it reaches the page through Angular's debug API, as nothing on the page opens a saved graph yet.
const TOPICS = [
  { name: 'MPU/State/Speed', unit: 'mph' },
  { name: 'BMS/Pack/Current', unit: 'A' },
  { name: 'DTI/Temps/Motor_Temperature', unit: 'C' },
  { name: 'BMS/Status/Temp_Average', unit: 'C' },
];

/** In the page: sets the saved Run and feeds live values through the page's own storage, as the socket does. */
function plot({ headStartMs, spanMs }) {
  const swing = (t, period, phase = 0) => Math.sin((2 * Math.PI * t) / period + phase);
  // Each topic's live and saved curve, how often each Run sampled it, and decimals; the saved Run is a little slower,
  // and its motor and cells a little warmer or cooler
  const topics = {
    'MPU/State/Speed': {
      live: [50, (t) => 36 + 15 * swing(t, 17_000) + 5 * swing(t, 5_300)],
      saved: [100, (t) => 33 + 14 * swing(t, 17_600, -0.35) + 5 * swing(t, 5_300, -0.6)],
      decimals: 1,
    },
    'BMS/Pack/Current': {
      live: [20, (t) => 78 + 14 * swing(t, 8_500, 0.6) + 3 * swing(t, 900)],
      saved: [50, (t) => 74 + 14 * swing(t, 8_800, 0.4) + 3 * swing(t, 900, 1)],
      // The saved Run lost 6 s of it
      dropout: [20_000, 26_000],
      decimals: 1,
    },
    'DTI/Temps/Motor_Temperature': {
      live: [500, (t) => 104 + 14 * (1 - Math.exp(-t / 50_000))],
      saved: [2_000, (t) => 107 + 18 * (1 - Math.exp(-t / 50_000))],
      decimals: 1,
    },
    'BMS/Status/Temp_Average': {
      live: [500, (t) => 5 + 4 * swing(t, 40_000)],
      saved: [2_000, (t) => 5 + 4 * swing(t, 43_000, 0.05)],
      decimals: 1,
    },
  };
  const page = window.ng.getComponent(document.querySelector('graph-page'));
  const start = Date.now() - headStartMs;
  page.savedGraph.set(
    Object.entries(topics).map(([name, { saved, dropout, decimals }]) => {
      const [period, curve] = saved;
      // Off the live clock, as another Run's would be
      const times = Array.from({ length: Math.floor(spanMs / period) }, (_, i) => i * period + 7).filter(
        (t) => !dropout || t < dropout[0] || t > dropout[1],
      );
      return {
        key: `${name} 0`,
        times: Float64Array.from(times, (t) => start + t),
        values: Float64Array.from(times, (t) => Number(curve(t).toFixed(decimals))),
      };
    }),
  );
  const next = Object.fromEntries(Object.keys(topics).map((name) => [name, 0]));
  setInterval(() => {
    for (const [name, { live, decimals }] of Object.entries(topics)) {
      const [period, curve] = live;
      for (; start + next[name] <= Date.now(); next[name] += period) {
        const value = { values: [curve(next[name]).toFixed(decimals)], time: String(start + next[name]), unit: '' };
        page.storage.addValue(name, value);
      }
    }
  }, 20);
}

module.exports = {
  route: `/graph?topics=${TOPICS.map(({ name }) => name).join(',')}`,
  /** Answers the page's requests, then plots `headStartMs` of live data at once over a saved Run of `spanMs`. */
  start: async (page, { headStartMs = 40_000, spanMs = 90_000 } = {}) => {
    const { origin } = new URL(page.url());
    await page.context().route(
      (url) => url.origin !== origin,
      (route) => route.fulfill({ json: route.request().url().endsWith('/datatypes') ? TOPICS : [] }),
    );
    await page.context().routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
    await page.reload();
    await page.locator('graph canvas').first().waitFor();
    // As long as the saved Run, or live points older than the default 30 s go
    await page.locator('#graph-range-value').fill(String(spanMs / 1000));
    await page.evaluate(plot, { headStartMs, spanMs });
    await page.locator('graph canvas[data-layer="saved"]').waitFor();
  },
};
