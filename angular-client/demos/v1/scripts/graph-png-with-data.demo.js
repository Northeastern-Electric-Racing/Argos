// covers: graph/graph-image.utils pages/graph-page/graph-page.component pages/graph-page/graph/graph.component
// graph-png-with-data: a graph's Save PNG also carries its data (spike #862), so dropping the image back on the
// graph page redraws the graph from the file alone; a re-encoded copy of the same picture has lost it.
// Playwright can't drag a file in from the OS, so a card stands in for the file and the drop is a synthesized
// DragEvent holding its bytes. Needs a Run with driver "Demo" at "Test Track" (BMS temperature topics, 20 minutes).
const fs = require('fs');

/** The saved PNG and its re-encoded copy, as base64, kept between steps. */
const files = {};

/** Bytes of the iTXt chunk the graph is stored in (keyword argos-graph), 0 if the PNG has none. */
const dataBytes = (png) => {
  for (let at = 8; at + 12 <= png.length; at += 12 + png.readUInt32BE(at)) {
    const type = png.toString('latin1', at + 4, at + 8);
    if (type === 'iTXt' && png.toString('latin1', at + 8, at + 20) === 'argos-graph\0') return png.readUInt32BE(at);
  }
  return 0;
};
const kb = (n) => `${Math.round(n / 1000)} KB`;

/** Shows a file card (thumbnail, name, size) in the sidebar's empty corner: the file as it sits on the desktop. */
const showCard = (h, b64, name, detail) =>
  h.page.evaluate(
    ([b64, name, detail]) => {
      document.getElementById('demo-file')?.remove();
      const card = document.createElement('div');
      card.id = 'demo-file';
      card.style.cssText =
        'position:fixed;left:24px;bottom:24px;z-index:2147483646;pointer-events:none;width:220px;padding:8px;' +
        'border-radius:8px;background:rgba(40,40,40,.95);border:1px solid #666;box-shadow:0 6px 18px rgba(0,0,0,.5);' +
        'color:#fff;font:500 12px/1.4 ui-sans-serif,system-ui,sans-serif;transition:opacity .2s';
      card.innerHTML =
        `<img src="data:image/png;base64,${b64}" style="display:block;width:100%;border-radius:4px">` +
        `<div style="margin-top:6px;font-weight:700;word-break:break-all">${name}</div><div style="opacity:.8">${detail}</div>`;
      document.body.appendChild(card);
    },
    [b64, name, detail],
  );

/** Drags the card to the graph (it follows the cursor) and leaves it hovering there. */
const dragCard = async (h) => {
  await h.moveTo(h.page.locator('#demo-file'));
  const { x, y } = await h.page.evaluate(() => {
    const card = document.getElementById('demo-file');
    const box = card.getBoundingClientRect();
    window.__demoGrab = { dx: box.left - window.__demoX, dy: box.top - window.__demoY };
    return { x: window.__demoX, y: window.__demoY };
  });
  await h.page.evaluate(() => {
    const card = document.getElementById('demo-file');
    card.style.bottom = 'auto';
    card.style.opacity = '.85';
    window.__demoFollow = (e) => {
      card.style.left = `${e.clientX + window.__demoGrab.dx}px`;
      card.style.top = `${e.clientY + window.__demoGrab.dy}px`;
    };
    addEventListener('mousemove', window.__demoFollow, true);
  });
  await h.page.mouse.move(x + 1, y + 1); // pins the card to the cursor before it travels
  const graph = await h.page.locator('graph canvas').first().boundingBox();
  await h.page.mouse.move(graph.x + graph.width * 0.55, graph.y + graph.height * 0.45, { steps: 40 });
};

/** Drops the hovering card's file on the page under the cursor, as the OS would, and removes the card. */
const dropCard = (h, b64, name) =>
  h.page.evaluate(
    ([b64, name]) => {
      removeEventListener('mousemove', window.__demoFollow, true);
      document.getElementById('demo-file')?.remove();
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], name, { type: 'image/png' }));
      const at = { clientX: window.__demoX, clientY: window.__demoY };
      const target = document.elementFromPoint(at.clientX, at.clientY);
      for (const type of ['dragenter', 'dragover', 'drop']) {
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer, ...at }));
      }
    },
    [b64, name],
  );

module.exports = {
  title: 'A saved graph PNG carries its data (spike #862)',
  route: '/graph',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    await h.page.getByRole('treeitem', { name: 'BMS' }).waitFor();
    // Where the cursor is, for the card to follow and the drop to land
    await h.page.evaluate(() => {
      addEventListener('mousemove', (e) => ((window.__demoX = e.clientX), (window.__demoY = e.clientY)), true);
    });
  },
  steps: [
    {
      name: 'Select the demo Run',
      caption: 'On the graph page, pick a recorded Run: driver Demo at Test Track, 20 minutes of BMS data.',
      run: async (h) => {
        const { page } = h;
        await h.click(page.getByRole('button', { name: 'Select Run' }));
        await h.click(page.getByRole('button', { name: 'Stop automatic slide show' }));
        const slide = page.getByRole('group', { name: / of / });
        for (let i = 0; i < 12 && !/Demo[\s\S]*Test Track/.test(await slide.innerText()); i++) {
          const shown = await slide.getAttribute('aria-label');
          await h.click(page.getByRole('button', { name: 'Next run' }));
          // The slide re-renders a beat after the click
          await page.waitForFunction(
            (shown) => document.querySelector('[aria-roledescription=slide]')?.getAttribute('aria-label') !== shown,
            shown,
          );
          await h.dwell(400);
        }
        await h.dwell(800);
        await h.click(slide.getByRole('button', { name: 'Select this Run' }));
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
      },
    },
    {
      name: 'Pick topics',
      caption: 'Graph three of its temperature topics: two segment temperatures and the average cell temperature.',
      run: async (h) => {
        const { page } = h;
        await h.click(page.getByRole('switch', { name: 'Flatten topic tree' }));
        const search = page.getByRole('searchbox', { name: 'Select Data Type' });
        await h.click(search);
        await h.type('Segment_Temp');
        await h.click(page.getByRole('treeitem', { name: /^BMS\/Segment_Temp\/0 / }));
        await h.click(page.getByRole('treeitem', { name: /^BMS\/Segment_Temp\/1 / }));
        await search.fill('');
        await h.type('Temp_Avg');
        await h.click(page.getByRole('treeitem', { name: /^BMS\/Cells\/Temp_Avg_Value / }));
        await page.getByRole('button', { name: 'Save PNG' }).and(page.locator(':enabled')).waitFor();
        await h.wait(2500); // the Run's 20 minutes load and draw
        await h.park(170, 420);
        await h.dwell(2500);
      },
    },
    {
      name: 'Save PNG',
      caption:
        'Save PNG downloads the picture as before, now with the graph\'s data (series, view, y range, title) ' +
        'compressed into a PNG text chunk. The card bottom left stands in for the downloaded file.',
      run: async (h) => {
        const { page } = h;
        const [download] = await Promise.all([
          page.waitForEvent('download'),
          h.click(page.getByRole('button', { name: 'Save PNG' })),
        ]);
        const png = fs.readFileSync(await download.path());
        files.name = download.suggestedFilename();
        files.saved = png.toString('base64');
        await showCard(h, files.saved, files.name, `${kb(png.length)}, ${kb(dataBytes(png))} of it graph data`);
        await h.park(170, 420);
        await h.dwell(3500);
      },
    },
    {
      name: 'Switch the graph away',
      caption: 'Go back to real time and clear the topics: the Run\'s graph is gone from the page.',
      run: async (h) => {
        const { page } = h;
        await h.click(page.getByRole('button', { name: 'Realtime' }));
        await h.wait(2500); // live data draws in
        await h.click(page.getByRole('button', { name: 'Clear Topics' }));
        await page.getByText('Select a topic to graph').waitFor();
        await h.park(170, 420);
        await h.dwell(2000);
      },
    },
    {
      name: 'Drag the saved PNG in',
      caption: 'Drag the saved PNG onto the graph page (a synthesized drop: the test browser can\'t drag from the desktop).',
      run: async (h) => {
        await dragCard(h);
        await h.dwell(1000);
      },
    },
    {
      name: 'Redrawn from the file',
      caption:
        'The page reads the data out of the image and redraws the graph as "Saved: Run #…", with no query to the ' +
        'server: the same series, view and title as when it was saved.',
      run: async (h) => {
        const { page } = h;
        await dropCard(h, files.saved, files.name);
        await page.getByText(/^\s*Saved: /).waitFor();
        await h.wait(1500); // the chart draws
        await h.park(170, 420);
        await h.dwell(3500);
      },
    },
    {
      name: 'Its topics are selected',
      caption:
        'The sidebar (and the URL) now hold the saved graph\'s topics. Deselect one and its line leaves the graph; ' +
        'the rest stay, still drawn from the file.',
      run: async (h) => {
        const { page } = h;
        const search = page.getByRole('searchbox', { name: 'Select Data Type' });
        await h.click(search);
        await search.fill('');
        await h.click(page.getByRole('switch', { name: 'Show only selected topics' }));
        await h.dwell(1500);
        await h.click(page.getByRole('treeitem', { name: /^BMS\/Cells\/Temp_Avg_Value / }));
        await page.locator('canvas').first().waitFor();
        await h.wait(1000); // the chart redraws
        await h.park(170, 420);
        await h.dwell(2500);
      },
    },
    {
      name: 'Zoom in',
      caption: 'It is a live graph again, not a picture: zoom in and the full-resolution points are there.',
      run: async (h) => {
        const { page } = h;
        const zoomIn = page.getByRole('button', { name: 'Zoom In' });
        await h.click(zoomIn);
        await h.dwell(700);
        await h.click(zoomIn);
        await h.dwell(700);
        await h.click(zoomIn);
        await h.wait(500);
        await h.park(170, 420);
        await h.dwell(3000);
      },
    },
    {
      name: 'A re-encoded copy',
      caption:
        'Now the same picture re-encoded, here redrawn through a canvas, as the browser clipboard and services ' +
        'that recompress uploads (likely Slack and Discord) do. The pixels survive; the data chunk does not.',
      run: async (h) => {
        const { page } = h;
        files.reencoded = await page.evaluate(async (b64) => {
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          canvas.getContext('2d').drawImage(bitmap, 0, 0);
          const out = new Uint8Array(await (await new Promise((r) => canvas.toBlob(r, 'image/png'))).arrayBuffer());
          let text = '';
          for (let i = 0; i < out.length; i += 0x8000) text += String.fromCharCode(...out.subarray(i, i + 0x8000));
          return btoa(text);
        }, files.saved);
        const png = Buffer.from(files.reencoded, 'base64');
        await showCard(h, files.reencoded, 'copy (re-encoded).png', `${kb(png.length)}, ${kb(dataBytes(png))} of graph data`);
        await h.dwell(3000);
        await dragCard(h);
        await h.dwell(800);
      },
    },
    {
      name: 'No graph in this image',
      caption:
        'Dropped, it says "No graph in this image" and leaves the graph alone. So the data survives the original ' +
        'file, Drive and likely email attachments, but not the clipboard or re-encoding uploads; about 210 KB ' +
        'of data for 10 topics at 10 Hz.',
      run: async (h) => {
        const { page } = h;
        await dropCard(h, files.reencoded, 'copy (re-encoded).png');
        await page.getByText('No graph in this image').waitFor();
        await h.park(170, 420);
        await h.dwell(4500);
      },
    },
  ],
};
