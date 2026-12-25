// covers: pages/graph-page/save-graph/ services/feature-flag
// save-options-defer: switch the Save dialog's options off and on, with the files they download listed in the corner
// (spike #1086). Needs readable file names and historical data for two topics, with no backend from:
//   npx ng build --configuration production --named-chunks && node bench/serve.js dist/angular-client/browser 4233
const OPTIONS = { Link: 'save-link', File: 'save-file', Image: 'save-image', Server: 'save-server' };

/** Runs in the page before the app: lists each option's file once the browser has downloaded it. */
function files(options) {
  const draw = () => {
    let box = document.getElementById('demo-files');
    if (!box && document.body) {
      box = document.createElement('div');
      box.id = 'demo-files';
      box.setAttribute('popover', 'manual');
      box.style.cssText =
        'inset:auto;left:16px;bottom:16px;margin:0;padding:12px 16px;border:1px solid #8fcadd;border-radius:8px;' +
        'pointer-events:none;background:#101010;color:#efefef;font:600 15px/1.6 ui-monospace,Menlo,monospace;white-space:pre;';
      document.body.appendChild(box);
      box.showPopover();
      // Above the dialog's own top layer, whichever opens last
      addEventListener('toggle', (e) => {
        if (e.newState !== 'open' || !String(e.target.className).includes('cdk-overlay')) return;
        box.hidePopover();
        box.showPopover();
      }, true);
    }
    if (!box) return;
    const loaded = performance.getEntriesByType('resource').filter((entry) => entry.responseStatus === 200);
    const lines = Object.entries(options).map(([name, file]) => {
      const entry = loaded.find((e) => new URL(e.name).pathname.startsWith(`/${file}`));
      const size = entry && `${(entry.decodedBodySize / 1000).toFixed(1)} kB in ${Math.round(entry.duration)} ms`;
      return `<span style="color:${entry ? '#4ade80' : '#8a8a8a'}">${name.padEnd(8)}${entry ? size : 'not downloaded'}</span>`;
    });
    const html = `Downloaded by this page load\n${lines.join('\n')}`;
    if (box.innerHTML !== html) box.innerHTML = html;
  };
  setInterval(draw, 100);
}

const dialog = (h) => h.page.locator('save-graph-dialog');
const flip = (h, name) => h.click(dialog(h).getByRole('switch', { name }));
const openDialog = async (h) => {
  await h.click(h.page.getByRole('button', { name: 'Save / Open' }));
  await dialog(h).waitFor();
};
const chooseOptions = (h) => h.click(dialog(h).getByRole('button', { name: 'Choose Options' }));
/** A minute of history on the graph; picked at once, as a reload would keep the viewer waiting. */
const showData = async (h) => {
  await h.page.getByRole('combobox').first().click();
  await h.page.getByRole('option', { name: '1 minute', exact: true }).click();
  await h.page.getByRole('button', { name: 'Save CSV', disabled: false }).waitFor();
};

module.exports = {
  title: 'Save options behind @defer',
  route: '/graph?topics=BMS/Pack/Voltage,VCU/CarState/speed',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    await h.page.addInitScript(files, OPTIONS);
    await h.page.evaluate(() => localStorage.removeItem('argos.flagsOff'));
    await h.page.reload();
    await showData(h);
    await h.page.getByText(/Server +\d/).waitFor();
  },
  steps: [
    {
      name: 'Every option on',
      caption: 'Save / Open holds the four ways to save a graph. All start on, so the page fetched their files once idle.',
      run: async (h) => {
        await openDialog(h);
        await dialog(h).locator('save-server').waitFor();
        await h.dwell(2200);
      },
    },
    {
      name: 'Switch three off',
      caption: 'Choose Options switches off the ones this user does not want. They leave the dialog.',
      run: async (h) => {
        await chooseOptions(h);
        await flip(h, 'Link');
        await flip(h, 'Image');
        await flip(h, 'Server');
        await h.dwell(1200);
      },
    },
    {
      name: 'Reload: only File downloads',
      caption: 'The choice survives a reload, and the switched-off options are now never downloaded or built.',
      run: async (h) => {
        // As on a browser that never had them: the first step left every option's file in the HTTP cache
        const cdp = await h.page.context().newCDPSession(h.page);
        await cdp.send('Network.clearBrowserCache');
        await h.page.reload();
        await showData(h);
        await h.page.getByText(/File +\d/).waitFor();
        await openDialog(h);
        await dialog(h).locator('save-file').waitFor();
        await h.dwell(2500);
      },
    },
    {
      name: 'Switch Image back on',
      caption: 'Switching Image on downloads its file and shows it.',
      run: async (h) => {
        await chooseOptions(h);
        await flip(h, 'Image');
        await dialog(h).locator('save-image').waitFor();
        await h.page.getByText(/Image +\d/).waitFor();
        await h.dwell(2200);
      },
    },
    {
      name: 'Offline, a new one fails',
      caption: 'With no connection, an option not downloaded yet cannot load, and stays failed until the page reloads. The others work.',
      run: async (h) => {
        await h.page.context().setOffline(true);
        await flip(h, 'Server');
        await dialog(h).getByRole('alert').waitFor();
        await h.dwell(3000);
      },
    },
    {
      name: 'Everything off',
      caption: 'With every option off, the dialog says so and keeps the switches in reach.',
      run: async (h) => {
        await h.page.context().setOffline(false);
        await flip(h, 'Server');
        await flip(h, 'Image');
        await flip(h, 'File');
        await dialog(h).getByText('Every way to save is switched off').waitFor();
        await h.dwell(1800);
      },
    },
    {
      name: 'File back on',
      caption: 'Already loaded by this page, File comes straight back.',
      run: async (h) => {
        await flip(h, 'File');
        await dialog(h).locator('save-file').waitFor();
        await h.dwell(1500);
      },
    },
  ],
};
