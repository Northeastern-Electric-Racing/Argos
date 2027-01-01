// covers: save-graph-dialog/ services/flag.service
// graph-save-flags: the Save Graph dialog's four options, each behind a flag the user switches for their own browser
// (spike #1084). mock-scylla.js answers for scylla-server, so it needs no backend.
const mock = require('./mock-scylla');

const button = (h, name) => h.page.getByRole('button', { name, exact: true });
const option = (h, name) => h.page.getByRole('switch', { name });
const dialog = (h) => h.page.locator('save-graph-dialog');

/** Shows the last 5 minutes: a reload goes back to real time, and the mock sends no live data. */
const showGraph = async (h) => {
  await h.click(h.page.getByText('Quick Select'));
  await h.click(h.page.getByRole('option', { name: '5 minutes', exact: true }));
  await h.page.getByRole('button', { name: 'Save Graph', disabled: false }).waitFor();
};

module.exports = {
  title: 'Switching off ways to save a graph (spike #1084)',
  route: '/graph?topics=MPU/State/Speed,BMS/Cells/Temp_Avg_Value',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    await mock(h.page);
    await h.page.reload();
    await showGraph(h);
    await h.wait(500); // the graph draws
  },
  steps: [
    {
      name: 'Four ways to save',
      caption: 'Save Graph holds all four ways to save. Every one ships switched on.',
      run: async (h) => {
        await h.click(button(h, 'Save Graph'));
        await dialog(h).waitFor();
        await h.dwell(2500);
      },
    },
    {
      name: 'Switch two off',
      caption: 'Choose options swaps each button for a switch, in the same list. Two go off.',
      run: async (h) => {
        await h.click(button(h, 'Choose options'));
        await h.dwell(700);
        await h.click(option(h, 'Download a file'));
        await h.click(option(h, 'Save on this server'));
        await h.dwell(1000);
      },
    },
    {
      name: 'Only what you use',
      caption: 'Done: the dialog lists the two left, and its button says two are off.',
      run: async (h) => {
        await h.click(button(h, 'Done'));
        await h.dwell(2500);
      },
    },
    {
      name: 'Kept after a reload',
      caption: 'The choice is stored in this browser, so it is still there after the page reloads.',
      run: async (h) => {
        await h.page.reload();
        await showGraph(h);
        await h.click(button(h, 'Save Graph'));
        await h.dwell(2200);
      },
    },
    {
      name: 'Everything off',
      caption: 'With every option off the dialog says so, and keeps the way back.',
      run: async (h) => {
        await h.click(button(h, 'Choose options (2 off)'));
        await h.click(option(h, 'Copy a link'));
        await h.click(option(h, 'Download a picture'));
        await h.click(button(h, 'Done'));
        await h.dwell(2200);
      },
    },
    {
      name: 'Back on',
      caption: 'Switched back on, an option works at once: here, a link that holds the graph itself.',
      run: async (h) => {
        await h.page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        await h.click(button(h, 'Choose options (4 off)'));
        await h.click(option(h, 'Copy a link'));
        await h.click(button(h, 'Done'));
        await h.dwell(600);
        await h.click(button(h, 'Copy link'));
        await h.page.getByText('Link copied').first().waitFor();
        await h.dwell(2500);
      },
    },
  ],
};
