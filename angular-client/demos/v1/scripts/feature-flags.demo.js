// covers: services/feature-flag graph-page/save-graph-dialog/ graph-page/graph/graph.component
// feature-flags: the four ways to save a graph are flags each user switches off and on, kept in their browser
// (spike #1085). Needs only the client: mock-scylla.js answers for scylla-server.
const mock = require('./mock-scylla');

const dialog = (h) => h.page.getByRole('dialog');
const button = (h, name) => dialog(h).getByRole('button', { name, exact: true });
const flip = (h, name) => h.click(dialog(h).getByRole('switch', { name }));
const toolbar = (h, name) => h.page.locator('graph').getByRole('button', { name, exact: true });

/** Waits until the graph has data to save. */
const drawn = async (h) => {
  await h.page.locator('graph button:enabled', { hasText: 'Save CSV' }).waitFor({ timeout: 30000 });
  await h.wait(500);
};
const openDialog = async (h) => {
  await h.click(toolbar(h, 'Save / Open'));
  await dialog(h).waitFor();
};

module.exports = {
  title: 'Feature flags as a signals service',
  route: '/graph?topics=BMS/Pack/Voltage,VCU/CarState/speed',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    await mock.install(h.page);
    await drawn(h);
  },
  steps: [
    {
      name: 'Every option starts on',
      caption: 'Save / Open offers all four ways to save the graph. Save PNG is on the toolbar too.',
      run: async (h) => {
        await openDialog(h);
        await h.dwell(1800);
      },
    },
    {
      name: 'Switch two off',
      caption: 'Choose Options puts a switch on each. Behind the dialog, Save PNG leaves the toolbar as its flag goes off.',
      run: async (h) => {
        await h.click(button(h, 'Choose Options'));
        await h.dwell(700);
        await flip(h, 'PNG');
        await h.dwell(600);
        await flip(h, 'Argos server');
        await h.dwell(600);
      },
    },
    {
      name: 'A shorter dialog',
      caption: 'Only what is on is left, with a count of what is off.',
      run: async (h) => {
        await h.click(button(h, 'Done'));
        await h.dwell(1500);
      },
    },
    {
      name: 'Kept after a reload',
      caption: 'The choices are in this browser: after a reload the dialog and the toolbar are as they were left.',
      run: async (h) => {
        await h.page.reload();
        await drawn(h);
        await h.moveTo(toolbar(h, 'Save CSV'));
        await h.dwell(1000);
        await openDialog(h);
        await h.dwell(1500);
      },
    },
    {
      name: 'Everything off',
      caption: 'With every option off the dialog says so, and still leads to the switches.',
      run: async (h) => {
        await h.click(button(h, 'Choose Options'));
        await flip(h, 'Link');
        await flip(h, 'File');
        await h.click(button(h, 'Done'));
        await h.dwell(1500);
      },
    },
    {
      name: 'Back on',
      caption: 'Switched back on, each option returns at once, Save PNG on the toolbar with it.',
      run: async (h) => {
        await h.click(button(h, 'Choose Options'));
        for (const name of ['Link', 'File', 'PNG', 'Argos server']) await flip(h, name);
        await h.click(button(h, 'Done'));
        await h.dwell(1200);
        await h.click(button(h, 'Close'));
        await h.dwell(1500);
      },
    },
  ],
};
