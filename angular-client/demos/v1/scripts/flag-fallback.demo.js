// covers: services/feature-options.service components/feature-options/ graph-page/save-graph/
// flag-fallback: switch off the ways to save a graph one by one, down to the default, and switch one back on (spike
// #1087). Needs no backend: graph-mock.js answers for scylla-server, with one Run of made-up data.
const { mockServer, showRun } = require('./graph-mock');

const dialog = (h) => h.page.getByRole('dialog', { name: 'Save Graph' });
const button = (h, name) => dialog(h).getByRole('button', { name, exact: true });
const switchOff = (h, label) => h.click(dialog(h).getByRole('switch', { name: `Show ${label}`, exact: true }));
const openDialog = async (h) => {
  await h.click(h.page.getByRole('button', { name: 'Save Graph', exact: true }));
  await dialog(h).waitFor();
};

module.exports = {
  title: 'One default when every way to save is switched off',
  route: '/graph',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    await mockServer(h.page);
    await showRun(h.page, new URL(h.page.url()).origin);
    await h.wait(500); // the chart draws
  },
  steps: [
    {
      name: 'Four ways to save',
      caption: 'Save Graph offers all four ways to save. Each starts switched on, with its switch beside it.',
      run: async (h) => {
        await openDialog(h);
        await h.dwell(2200);
      },
    },
    {
      name: 'Switch two off',
      caption: 'Switched off, Link and PNG leave the list. The hint below names them.',
      run: async (h) => {
        await switchOff(h, 'Link');
        await h.dwell(700);
        await switchOff(h, 'PNG');
        await h.dwell(2000);
      },
    },
    {
      name: 'Switch everything off',
      caption: 'With all four off, File stays as the default, its switch off, and the hint says why.',
      run: async (h) => {
        await switchOff(h, 'scylla-server');
        await h.dwell(500);
        await switchOff(h, 'File');
        await h.dwell(3200);
      },
    },
    {
      name: 'The default still saves',
      caption: 'File needs no server, so it still saves the graph.',
      run: async (h) => {
        await h.click(button(h, 'Download file'));
        await dialog(h).getByText('Saved as argos-graph-').waitFor();
        await h.dwell(1800);
      },
    },
    {
      name: 'One click back on',
      caption: 'One click in the hint switches Link back on. File, still off, steps aside.',
      run: async (h) => {
        await h.click(button(h, 'Switch on Link'));
        await button(h, 'Copy link').waitFor();
        await h.dwell(2600);
      },
    },
    {
      name: 'Kept after a reload',
      caption: 'The choice is kept in this browser: after a reload, Link is on and the rest wait in the hint.',
      run: async (h) => {
        await h.page.reload();
        await showRun(h.page);
        await openDialog(h);
        await h.dwell(2600);
      },
    },
  ],
};
