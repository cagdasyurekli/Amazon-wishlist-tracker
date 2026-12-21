const path = require('path');
const fs = require('fs');
const os = require('os');

const EXTENSION_ROOT = path.resolve(__dirname, '../..');

async function getExtensionId(browser) {
  const workerTarget = await browser.waitForTarget(
    (target) =>
      target.type() === 'service_worker' &&
      target.url().startsWith('chrome-extension://'),
    { timeout: 10000 }
  );

  return new URL(workerTarget.url()).host;
}

describe('Chrome extension E2E', () => {
  let browser;
  let extensionId;
  let temporaryProfiles;

  async function launchExtension(options = {}) {
    const { default: puppeteer } = await import('puppeteer');

    browser = await puppeteer.launch({
      headless: 'new',
      ...options,
      args: [
        `--disable-extensions-except=${EXTENSION_ROOT}`,
        `--load-extension=${EXTENSION_ROOT}`,
        '--no-sandbox'
      ]
    });

    extensionId = await getExtensionId(browser);
    expect(extensionId).toMatch(/^[a-p]{32}$/);
  }

  afterEach(async () => {
    if (browser) {
      await browser.close();
      browser = null;
    }
    for (const profile of temporaryProfiles || []) {
      fs.rmSync(profile, { recursive: true, force: true });
    }
    temporaryProfiles = [];
  });

  it('keeps styled Amazon markup inert under the offscreen CSP', async () => {
    await launchExtension();
    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/background/offscreen.html`);
    const log = await page.createCDPSession();
    const violations = [];
    log.on('Log.entryAdded', ({ entry }) => {
      if (entry.source === 'security') violations.push(entry.text);
    });
    await log.send('Log.enable');
    const worker = await (await browser.waitForTarget(t => t.type() === 'service_worker')).worker();
    const result = await worker.evaluate(() => chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'PARSE_AMAZON_HTML',
      url: 'https://www.amazon.nl/dp/B000000001',
      html: '<style>body { color: red }</style><div style="display:none" onclick="return false"><img onload="void 0"><a onclick>Book</a>' +
        '<span id="kindle-price" style="color: green">€20,26</span></div>'
    }));
    expect(result.data.price).toBe(20.26);
    expect(await page.evaluate(() => document.querySelector('#kindle-price'))).toBeNull();
    expect(violations).toEqual([]);
  }, 20000);

  it('loads the MV3 extension and renders the popup headlessly', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, {
      waitUntil: 'domcontentloaded'
    });

    await page.waitForSelector('.app-container');
    await expect(page.title()).resolves.toBe('Amazon Wishlist Tracker');
    await expect(page.$eval('h1', (node) => node.textContent.trim())).resolves.toBe('Tracked Items');
    // The dashboard must stay reachable from the popup (it has no other entry point).
    await page.waitForSelector('#dashboard-btn');
  }, 30000);

  it('configures balanced adaptive alarms instead of a fixed standard cycle', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`, {
      waitUntil: 'domcontentloaded'
    });

    const alarms = await page.evaluate(async () => {
      const all = await chrome.alarms.getAll();
      return Object.fromEntries(all.map(alarm => [alarm.name, alarm]));
    });

    expect(alarms.checkPricesAlarm).toBeDefined();
    expect(alarms.checkPricesAlarm.periodInMinutes).toBeUndefined();
    expect(alarms.checkPriorityPricesAlarm.periodInMinutes).toBe(2);
    expect(alarms.checkWishlistsAlarm.periodInMinutes).toBe(15);
  }, 30000);

  it('persists the dashboard sorting preference across reloads', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`, {
      waitUntil: 'domcontentloaded'
    });

    await page.evaluate(async () => {
      await chrome.storage.local.set({
        trackedItems: [{
          id: 'BEXPENSIVE1',
          title: 'Expensive Recent Item',
          currentPrice: 20.00,
          currency: '€',
          inStock: true,
          addedAt: Date.now()
        }, {
          id: 'BCHEAP0001',
          title: 'Cheap Older Item',
          currentPrice: 5.00,
          currency: '€',
          inStock: true,
          addedAt: Date.now() - 1000
        }]
      });
      window.location.reload();
    });

    await page.waitForSelector('.item-card');
    await page.select('#sort-select', 'priceAsc');
    await page.waitForFunction(async () => {
      const { settings } = await chrome.storage.sync.get(['settings']);
      return settings?.dashboardSort === 'priceAsc';
    });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.item-card');

    await expect(page.$eval('#sort-select', (node) => node.value)).resolves.toBe('priceAsc');
    await expect(page.$eval('.item-card:first-of-type .item-title', (node) => node.textContent)).resolves.toContain('Cheap Older Item');
  }, 30000);

  it('scales the dashboard with progressive rendering, filters, and safe inline actions', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`, {
      waitUntil: 'domcontentloaded'
    });

    await page.evaluate(async () => {
      const now = Date.now();
      await chrome.storage.local.set({
        trackedItems: Array.from({ length: 75 }, (_, index) => ({
          id: `B${String(index).padStart(9, '0')}`,
          title: `Tracked Product ${index + 1}`,
          currentPrice: 10 + index,
          currency: '€',
          inStock: index % 10 !== 0,
          addedAt: now - index
        }))
      });
      window.location.reload();
    });

    await page.waitForSelector('.item-card');
    await expect(page.$$eval('.item-card', cards => cards.length)).resolves.toBe(50);
    await expect(page.$eval('.list-pagination', node => node.textContent)).resolves.toContain('Showing 50 of 75');
    await expect(page.$eval('#next-checks-summary', node => node.textContent)).resolves.toContain('75 products due now');
    await expect(page.$eval('.item-card .next-check', node => node.textContent)).resolves.toContain('Due now');

    await page.click('.list-pagination button');
    await page.waitForFunction(() => document.querySelectorAll('.item-card').length === 75);

    await page.select('#filter-select', 'outOfStock');
    await page.waitForFunction(() => document.querySelectorAll('.item-card').length === 8);
    await expect(page.$$eval('.stock-status', nodes => nodes.every(node => node.textContent === 'Out of Stock'))).resolves.toBe(true);

    await page.select('#filter-select', 'all');
    await page.waitForFunction(() => document.querySelectorAll('.item-card').length === 50);
    const firstId = await page.$eval('.item-card', card => card.dataset.id);

    await page.click(`.item-card[data-id="${firstId}"] .edit-btn`);
    await page.$eval(`.item-card[data-id="${firstId}"] .target-editor-input`, input => {
      input.value = '7.50';
    });
    await page.click(`.item-card[data-id="${firstId}"] .target-save-btn`);
    await page.waitForFunction(async (id) => {
      const { trackedItems } = await chrome.storage.local.get(['trackedItems']);
      return trackedItems.find(item => item.id === id)?.targetPrice === 7.5;
    }, {}, firstId);

    await page.click(`.item-card[data-id="${firstId}"] .remove-btn`);
    await expect(page.$eval(`.item-card[data-id="${firstId}"] .remove-btn`, node => node.textContent)).resolves.toBe('Confirm remove');
    await expect(page.$(`.item-card[data-id="${firstId}"]`)).resolves.not.toBeNull();
    await page.click(`.item-card[data-id="${firstId}"] .remove-btn`);
    await page.waitForFunction((id) => !document.querySelector(`.item-card[data-id="${id}"]`), {}, firstId);
  }, 30000);

  it('preserves a concurrent target edit during wishlist bulk sync', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`, {
      waitUntil: 'domcontentloaded'
    });

    const result = await page.evaluate(async () => {
      const id = 'BCONCURR01';
      await chrome.storage.local.set({
        trackedItems: [{
          id,
          title: 'Concurrent Item',
          url: `https://www.amazon.nl/dp/${id}`,
          currentPrice: 10,
          currency: '€',
          inStock: true,
          addedAt: Date.now()
        }]
      });

      const responses = await Promise.all([
        chrome.runtime.sendMessage({
          type: 'BULK_ADD_TRACKED_ITEMS',
          historyGeneration: 0,
          items: [{ id, currentPrice: 9, currency: '€', inStock: true }]
        }),
        chrome.runtime.sendMessage({
          type: 'UPDATE_TRACKED_ITEM',
          item: { id, targetPrice: 7.5 }
        })
      ]);
      const { trackedItems } = await chrome.storage.local.get(['trackedItems']);
      return { item: trackedItems.find(item => item.id === id), responses };
    });

    expect(result.responses).toEqual([{ success: true }, { success: true }]);
    expect(result.item.currentPrice).toBe(9);
    expect(result.item.targetPrice).toBe(7.5);
  }, 30000);

  it('refreshes an open dashboard after background checks without losing a target draft', async () => {
    await launchExtension();
    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`);
    await page.evaluate(async () => {
      await chrome.storage.local.set({ trackedItems: [{
        id: 'B012345678', title: 'Book', currency: '€', currentPrice: 2,
        wishlistPriceWhenAdded: 15.78, wishlistPriceDropAmount: 1.55,
        wishlistPriceDropPercent: 9, nextPriceCheckAt: Date.now() - 60000
      }] });
    });
    await page.reload();
    await page.waitForSelector('.edit-btn');
    await page.click('.edit-btn');
    await page.type('.target-editor-input', '7');
    const update = (price) => page.evaluate(async (currentPrice) => {
      const { trackedItems } = await chrome.storage.local.get('trackedItems');
      await chrome.storage.local.set({ trackedItems: [{
        ...trackedItems[0], currentPrice, nextPriceCheckAt: Date.now() + 600000
      }] });
    }, price);
    await update(14.23);
    await page.waitForFunction(() => document.querySelector('#next-checks-summary').textContent.includes('0 products due now'), { timeout: 3000 });
    expect(await page.$eval('.target-editor-input', input => input.value)).toBe('7');
    await page.click('.target-cancel-btn');
    await page.waitForFunction(() => document.querySelector('.item-price')?.textContent === '€14.23', { timeout: 3000 });
    await update(16);
    await page.waitForFunction(() => document.querySelector('.item-price')?.textContent === '€16.00', { timeout: 3000 });
    expect(await page.$eval('.discount-info', node => node.hidden)).toBe(true);
    expect(await page.$$eval('.item-card', cards => cards.length)).toBe(1);
  }, 20000);

  it('renders Amazon wishlist price-drop metadata on dashboard cards', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`, {
      waitUntil: 'domcontentloaded'
    });

    await page.evaluate(async () => {
      await chrome.storage.local.set({
        trackedItems: [{
          id: 'B012345678',
          title: 'The Man Who Knew: The Life and Times of Alan Greenspan (English Edition)',
          url: 'https://www.amazon.nl/dp/B012345678',
          currentPrice: 10.99,
          originalPrice: 11.98,
          wishlistPriceDropPercent: 8,
          wishlistPriceWhenAdded: 11.98,
          wishlistPriceDropText: 'Price dropped 8% (was €11.98 when added to List)',
          currency: '€',
          inStock: true,
          lastChecked: Date.UTC(2026, 5, 10, 11, 30),
          addedAt: Date.now()
        }, {
          id: 'B000000002',
          title: 'Discounted Wishlist Item',
          url: 'https://www.amazon.nl/dp/B000000002',
          currentPrice: 12.25,
          wishlistPriceDropPercent: 2,
          wishlistPriceWhenAdded: 12.50,
          wishlistPriceDropAmount: 0.25,
          wishlistPriceDropText: 'Price dropped 2% (was €12.50 when added to List)',
          currency: '€',
          inStock: true,
          addedAt: Date.now() - 500
        }, {
          id: 'B000000001',
          title: 'Cobalt Red: How the Blood of the Congo Powers Our Lives',
          authors: ['Siddharth Kara'],
          url: 'https://www.amazon.nl/dp/B000000001',
          currentPrice: 10.97,
          originalPrice: 10.97,
          targetPrice: 11,
          trackingStartPrice: 12.19,
          trackingStartedAt: Date.UTC(2026, 5, 1, 12),
          trackingBaselineExact: true,
          currency: '€',
          inStock: true,
          addedAt: Date.now() - 1000
        }],
        priceHistory: {
          B012345678: [
            { price: 10.99, timestamp: Date.UTC(2026, 5, 9, 10, 0) },
            { price: 10.99, timestamp: Date.UTC(2026, 5, 10, 11, 30) }
          ]
        }
      });
      window.location.reload();
    });

    await page.waitForSelector('.discount-info', { visible: true });
    await expect(page.$eval('#next-checks-summary', (node) => node.textContent)).resolves.toContain('3 products due now');
    await expect(page.$eval('.item-card[data-id="B012345678"] .last-checked', (node) => node.textContent)).resolves.toContain('Last checked:');
    await expect(page.$eval('.discount-badge', (node) => node.textContent.trim())).resolves.toBe('Price dropped 8% / €0.99');
    await expect(page.$eval('.discount-info', (node) => node.textContent)).resolves.toContain('was €11.98 when added to List');
    await expect(page.$eval('.item-card[data-id="B000000002"] .discount-badge', (node) => node.textContent.trim())).resolves.toBe('Price dropped 2% / €0.25');
    await expect(page.$eval('.item-card[data-id="B000000002"] .discount-info', (node) => node.textContent)).resolves.toContain('was €12.50 when added to List');

    await page.click('.item-card[data-id="B012345678"] .chart-btn');
    await page.waitForSelector('.item-card[data-id="B012345678"] .chart-meta span');
    await expect(page.$eval('.item-card[data-id="B012345678"] .chart-meta', (node) => node.textContent)).resolves.toContain('Now €10.99');
    await expect(page.$eval('.item-card[data-id="B012345678"] .chart-meta', (node) => node.textContent)).resolves.toContain('2 stored samples · no price changes');
    // Repeated checks at the same price collapse into one held-price row.
    await expect(page.$$eval('.item-card[data-id="B012345678"] .chart-sample', (rows) => rows.map(row => row.textContent))).resolves.toHaveLength(1);
    await expect(page.$eval('.item-card[data-id="B012345678"] .chart-sample', (node) => node.textContent)).resolves.toContain('2 checks');
    await expect(page.$eval('.item-card[data-id="B012345678"] .chart-samples', (node) => node.textContent)).resolves.toContain('€10.99');

    // Cards reuse the popup's since-tracking badge and flag a met target.
    await expect(page.$eval('.item-card[data-id="B000000001"] .tracking-change', (node) => ({
      hidden: node.hidden,
      text: node.textContent,
      down: node.classList.contains('change-down')
    }))).resolves.toEqual({ hidden: false, text: '▼ 10% · €1.22', down: true });
    await expect(page.$eval('.item-card[data-id="B000000001"] .target-price', (node) => node.classList.contains('target-reached'))).resolves.toBe(true);
    await expect(page.$eval('.item-card[data-id="B012345678"] .tracking-change', (node) => node.hidden)).resolves.toBe(true);

    await page.type('#item-search-input', 'siddharth');
    await page.waitForFunction(() => document.querySelector('#main-title')?.textContent?.trim() === 'Tracked Items (1 of 3)');
    await expect(page.$$eval('.item-card', (cards) => cards.map(card => card.textContent))).resolves.toHaveLength(1);
    await expect(page.$eval('.item-card .item-title', (node) => node.textContent)).resolves.toContain('Cobalt Red');
    await expect(page.$eval('#main-title', (node) => node.textContent.trim())).resolves.toBe('Tracked Items (1 of 3)');
  }, 30000);

  it('records lastChecked and appends price history during manual wishlist sync', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`, {
      waitUntil: 'domcontentloaded'
    });

    const beforeSync = Date.now();
    const result = await page.evaluate(async (baselineTimestamp) => {
      await chrome.storage.local.set({
        trackedItems: [{
          id: 'B012345678',
          title: 'Existing Wishlist Item',
          url: 'https://www.amazon.nl/dp/B012345678',
          currentPrice: 12.49,
          originalPrice: 12.49,
          currency: '€',
          inStock: true,
          lastChecked: baselineTimestamp,
          addedAt: baselineTimestamp
        }],
        priceHistory: {
          B012345678: [
            { price: 12.49, timestamp: baselineTimestamp }
          ]
        }
      });

      await chrome.runtime.sendMessage({
        type: 'BULK_ADD_TRACKED_ITEMS',
        historyGeneration: 0,
        items: [{
          id: 'B012345678',
          title: 'Existing Wishlist Item',
          url: 'https://www.amazon.nl/dp/B012345678',
          currentPrice: 10.99,
          originalPrice: 12.49,
          currency: '€',
          inStock: true
        }]
      });

      return chrome.storage.local.get(['trackedItems', 'priceHistory']);
    }, beforeSync - 1000);

    const syncedItem = result.trackedItems.find((item) => item.id === 'B012345678');
    expect(syncedItem.currentPrice).toBe(10.99);
    expect(syncedItem.lastChecked).toBeGreaterThanOrEqual(beforeSync);
    expect(result.priceHistory.B012345678).toHaveLength(2);
    expect(result.priceHistory.B012345678[1].price).toBe(10.99);
    expect(result.priceHistory.B012345678[1].timestamp).toBe(syncedItem.lastChecked);
  }, 30000);

  it('removes a purchased product after a complete manual wishlist sync', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`, {
      waitUntil: 'domcontentloaded'
    });

    const result = await page.evaluate(async () => {
      const id = 'BTHINKFAST';
      const history = [{ price: 12.99, timestamp: 123 }];
      const product = {
        id,
        title: 'Thinking, Fast and Slow',
        url: `https://www.amazon.nl/dp/${id}`,
        currentPrice: 12.99,
        originalPrice: 12.99,
        currency: '€',
        inStock: true,
        trackedIndividually: true,
        wishlistIds: ['LIST-A']
      };
      await chrome.storage.local.set({
        trackedItems: [product],
        priceHistory: { [id]: history }
      });

      const response = await chrome.runtime.sendMessage({
        type: 'BULK_ADD_TRACKED_ITEMS',
        historyGeneration: 0,
        items: [{ ...product, isPurchased: true }],
        syncWishlistUrl: 'https://www.amazon.nl/hz/wishlist/ls/LIST-A',
        complete: true
      });
      const stored = await chrome.storage.local.get(['trackedItems', 'priceHistory']);
      return { response, stored, id };
    });

    expect(result.response).toEqual({ success: true });
    expect(result.stored.trackedItems).toEqual([]);
    expect(result.stored.priceHistory[result.id]).toEqual([{ price: 12.99, timestamp: 123 }]);
  }, 30000);

  it('restores the one-shot wishlist continuation alarm when persisted pagination state exists', async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'amazon-wishlist-e2e-'));
    temporaryProfiles = [profile];
    await launchExtension({ userDataDir: profile });

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`, {
      waitUntil: 'domcontentloaded'
    });

    const beforeRestart = Date.now();
    await page.evaluate(async () => {
      await chrome.alarms.clear('continueWishlistSyncAlarm');
      await chrome.storage.local.set({
        wishlistScrapeState: {
          LIST123: {
            nextPageUrl: 'https://www.amazon.com/hz/wishlist/ls/LIST123?page=9',
            items: [],
            startedAt: Date.now()
          }
        }
      });
    });

    await browser.close();
    browser = null;
    await launchExtension({ userDataDir: profile });
    const probe = await browser.newPage();
    await probe.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`, {
      waitUntil: 'domcontentloaded'
    });
    await probe.waitForFunction(async () => Boolean(await chrome.alarms.get('continueWishlistSyncAlarm')));

    const continuation = await probe.evaluate(() => chrome.alarms.get('continueWishlistSyncAlarm'));
    expect(continuation.periodInMinutes).toBeUndefined();
    expect(continuation.scheduledTime).toBeGreaterThanOrEqual(beforeRestart + 50000);
  }, 30000);

  it('keeps a 784-item dashboard bounded, responsive, lazy, persistent, and keyboard-addressable', async () => {
    await launchExtension();

    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.setViewport({ width: 360, height: 800, deviceScaleFactor: 1 });
    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`, {
      waitUntil: 'domcontentloaded'
    });

    await page.evaluate(async () => {
      const now = Date.now();
      await chrome.storage.local.set({
        trackedItems: Array.from({ length: 784 }, (_, index) => ({
          id: `S${String(index).padStart(9, '0')}`,
          title: `Scale Product ${index + 1} with a deliberately long product title`,
          currentPrice: 10 + (index % 90),
          currency: index % 2 ? '€' : '$',
          inStock: index % 11 !== 0,
          isPriority: index % 9 === 0,
          addedAt: now - index
        })),
        priceHistory: {}
      });
      window.location.reload();
    });

    await page.waitForFunction(() => document.querySelectorAll('.item-card').length === 50);
    await expect(page.$eval('.list-pagination', (node) => node.textContent)).resolves.toContain('Showing 50 of 784');
    await expect(page.$$eval('.chart-meta', (nodes) => nodes.every((node) => node.childElementCount === 0))).resolves.toBe(true);

    const layout = await page.evaluate(() => ({
      documentFits: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      listFits: document.getElementById('item-list').scrollWidth <= document.getElementById('item-list').clientWidth
    }));
    expect(layout).toEqual({ documentFits: true, listFits: true });

    await page.evaluate(() => {
      const list = document.getElementById('item-list');
      list.scrollTop = 400;
      document.querySelector('.list-pagination button').click();
    });
    await page.waitForFunction(() => document.querySelectorAll('.item-card').length === 100);
    await page.waitForFunction(() => Math.abs(document.getElementById('item-list').scrollTop - 400) <= 2);

    await page.select('#filter-select', 'priority');
    await page.waitForFunction(async () => {
      const { settings } = await chrome.storage.sync.get(['settings']);
      return settings?.dashboardFilter === 'priority';
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.item-card');
    await expect(page.$eval('#filter-select', (node) => node.value)).resolves.toBe('priority');
    await expect(page.$$eval('.priority-btn', (nodes) => nodes.every((node) => node.classList.contains('active')))).resolves.toBe(true);

    const firstCard = '.item-card:first-of-type';
    await expect(page.$eval(`${firstCard} .priority-btn`, (node) => node.getAttribute('aria-pressed'))).resolves.toBe('true');
    await expect(page.$eval(`${firstCard} .chart-btn`, (node) => node.getAttribute('aria-expanded'))).resolves.toBe('false');
    await page.click(`${firstCard} .chart-btn`);
    await expect(page.$eval(`${firstCard} .chart-btn`, (node) => node.getAttribute('aria-expanded'))).resolves.toBe('true');

    await page.click(`${firstCard} .edit-btn`);
    await expect(page.evaluate(() => document.activeElement?.classList.contains('target-editor-input'))).resolves.toBe(true);

    const unnamedControls = await page.evaluate(() => Array.from(document.querySelectorAll('button, a, input, select'))
      .filter((node) => node.getClientRects().length > 0 && !node.disabled)
      .filter((node) => {
        const label = node.labels?.[0]?.textContent || '';
        return !(node.getAttribute('aria-label') || node.textContent?.trim() || node.title || label.trim());
      })
      .map((node) => `${node.tagName.toLowerCase()}#${node.id}.${node.className}`));
    expect(unnamedControls).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, 30000);

  it('keeps dashboard content reachable in a short viewport equivalent to 200% zoom', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.setViewport({ width: 720, height: 450, deviceScaleFactor: 2 });
    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`, {
      waitUntil: 'domcontentloaded'
    });
    await page.evaluate(async () => {
      await chrome.storage.local.set({
        trackedItems: [{
          id: 'B000000001',
          title: 'Zoom-safe product',
          currentPrice: 10,
          currency: '€',
          inStock: true,
          addedAt: Date.now()
        }]
      });
      window.location.reload();
    });
    await page.waitForSelector('.item-card');

    const initialLayout = await page.evaluate(() => ({
      documentFitsWidth: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      canScrollPage: document.documentElement.scrollHeight > document.documentElement.clientHeight,
      listTop: document.getElementById('item-list').getBoundingClientRect().top,
      viewportHeight: window.innerHeight
    }));
    expect(initialLayout.documentFitsWidth).toBe(true);
    expect(initialLayout.canScrollPage).toBe(true);
    // The compact two-column toolbar keeps the first product on screen even at 200% zoom
    // (previously a column-direction flex-basis pushed the list below the fold).
    expect(initialLayout.listTop).toBeLessThan(initialLayout.viewportHeight);

    const reachable = await page.evaluate(() => {
      const card = document.querySelector('.item-card');
      card.scrollIntoView({ block: 'center' });
      const cardRect = card.getBoundingClientRect();
      const cardVisible = cardRect.bottom > 0 && cardRect.top < window.innerHeight;

      const footer = document.querySelector('.app-footer');
      footer.scrollIntoView({ block: 'end' });
      const footerRect = footer.getBoundingClientRect();
      const footerVisible = footerRect.bottom > 0 && footerRect.top < window.innerHeight;
      return { cardVisible, footerVisible };
    });
    expect(reachable).toEqual({ cardVisible: true, footerVisible: true });
  }, 30000);

  it('validates options, persists retention, and exports tracked data with history', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/options/options.html`, {
      waitUntil: 'domcontentloaded'
    });
    await page.evaluate(async () => {
      await chrome.storage.local.set({
        trackedItems: [{
          id: 'B000000001',
          title: 'Export me',
          url: 'https://www.amazon.com/dp/B000000001',
          currentPrice: 12.5,
          currency: '€'
        }],
        priceHistory: { B000000001: [{ price: 12.5, timestamp: 123 }] },
        trackedWishlists: [{
          id: 'LIST-A',
          url: 'https://www.amazon.com/hz/wishlist/ls/LIST-A',
          autoSync: true
        }]
      });
      window.__savedSignalDownload = null;
      const nativeCreateObjectUrl = URL.createObjectURL.bind(URL);
      URL.createObjectURL = function captureBlob(blob) {
        blob.text().then((text) => {
          window.__savedSignalBlobPayload = JSON.parse(text);
        });
        return nativeCreateObjectUrl(blob);
      };
      HTMLAnchorElement.prototype.click = function captureDownload() {
        window.__savedSignalDownload = { href: this.href, download: this.download };
      };
    });

    await page.$eval('#default-discount', (input) => {
      input.value = '0';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect(page.$eval('#default-discount', (input) => input.getAttribute('aria-invalid'))).resolves.toBe('true');
    await expect(page.$eval('#settings-status', (node) => node.textContent)).resolves.toBe('Enter a discount from 1 to 99.');

    await page.$eval('#default-discount', (input) => {
      input.value = '20';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.select('#history-retention', '90');
    await page.waitForFunction(async () => {
      const { settings } = await chrome.storage.sync.get('settings');
      return settings?.defaultDiscount === 20 && settings?.historyRetentionDays === '90';
    });

    await page.click('#export-btn');
    await page.waitForFunction(() => Boolean(window.__savedSignalDownload && window.__savedSignalBlobPayload));
    const exported = await page.evaluate(() => {
      const { href, download } = window.__savedSignalDownload;
      return { download, href, payload: window.__savedSignalBlobPayload };
    });
    expect(exported.download).toBe('saved_signal_backup.json');
    expect(exported.href.startsWith('blob:')).toBe(true);
    expect(exported.payload.items).toEqual([
      expect.objectContaining({ id: 'B000000001', title: 'Export me', currentPrice: 12.5 })
    ]);
    expect(exported.payload.history.B000000001).toEqual([]);
    expect(exported.payload.format).toBe('saved-signal-backup');
    expect(exported.payload.version).toBe(2);
    expect(exported.payload.trackedWishlists).toEqual([
      expect.objectContaining({ id: 'LIST-A', autoSync: true })
    ]);
    expect(exported.payload.settings).toEqual(expect.objectContaining({
      defaultDiscount: 20,
      historyRetentionDays: '90'
    }));
    expect(Number.isNaN(Date.parse(exported.payload.exportedAt))).toBe(false);
  }, 30000);

  it('validates a backup before an expiring confirmation replaces local tracking data', async () => {
    await launchExtension();

    temporaryProfiles = temporaryProfiles || [];
    const malformedPath = path.join(os.tmpdir(), `saved-signal-malformed-${Date.now()}.json`);
    const invalidPath = path.join(os.tmpdir(), `saved-signal-invalid-${Date.now()}.json`);
    const backupPath = path.join(os.tmpdir(), `saved-signal-valid-${Date.now()}.json`);
    temporaryProfiles.push(malformedPath, invalidPath, backupPath);
    fs.writeFileSync(malformedPath, '{"items": [');
    fs.writeFileSync(invalidPath, JSON.stringify({
      items: [{
        id: 'BRESTORE01',
        title: 'Unsafe product',
        url: 'https://amazon.com.evil.test/dp/BRESTORE01'
      }],
      history: {}
    }));
    fs.writeFileSync(backupPath, JSON.stringify({
      format: 'saved-signal-backup',
      version: 1,
      items: [{
        id: 'BRESTORE01',
        title: 'Restored product',
        url: 'https://www.amazon.com/dp/BRESTORE01?ref_=backup',
        currentPrice: 8.5,
        originalPrice: 10,
        currency: '$',
        inStock: true,
        targetPrice: 8,
        trackedIndividually: true,
        isPurchased: true
      }],
      history: { BRESTORE01: [{ price: 8.5, timestamp: 456 }] },
      trackedWishlists: [{
        id: 'LIST-R',
        url: 'https://www.amazon.com/hz/wishlist/ls/LIST-R?ref_=backup',
        autoSync: true
      }],
      settings: { defaultDiscount: 25, historyRetentionDays: '365', defaultTargetPrice: 1 }
    }));

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/options/options.html`, {
      waitUntil: 'domcontentloaded'
    });
    await page.evaluate(async () => {
      await chrome.storage.local.set({
        trackedItems: [{ id: 'B000000001', title: 'Keep until confirmation' }],
        priceHistory: { B000000001: [{ price: 20, timestamp: 123 }] },
        scrapeCursor: 9
      });
      await chrome.storage.sync.set({ settings: { defaultDiscount: 10 } });
    });

    await (await page.$('#restore-file-input')).uploadFile(malformedPath);
    await page.waitForFunction(() => document.querySelector('#settings-status')?.textContent.includes('Unexpected'));
    await expect(page.$eval('#restore-btn', (node) => node.hidden)).resolves.toBe(true);

    await (await page.$('#restore-file-input')).uploadFile(invalidPath);
    await page.waitForFunction(() => document.querySelector('#settings-status')?.textContent.includes('Invalid product URL'));
    await expect(page.$eval('#restore-btn', (node) => node.hidden)).resolves.toBe(true);
    await expect(page.evaluate(async () => (await chrome.storage.local.get('trackedItems')).trackedItems[0].id))
      .resolves.toBe('B000000001');

    await (await page.$('#restore-file-input')).uploadFile(backupPath);
    await page.waitForSelector('#restore-btn:not([hidden])');
    await expect(page.$eval('#restore-summary', (node) => node.textContent)).resolves.toContain('1 product, 1 history point, and 1 wishlist');

    // Re-selecting an invalid file clears both the validated candidate and any
    // armed confirmation from the previous selection.
    await (await page.$('#restore-file-input')).uploadFile(invalidPath);
    await page.waitForFunction(() => document.querySelector('#settings-status')?.textContent.includes('Invalid product URL'));
    await expect(page.$eval('#restore-btn', (node) => node.hidden)).resolves.toBe(true);
    await (await page.$('#restore-file-input')).uploadFile(backupPath);
    await page.waitForSelector('#restore-btn:not([hidden])');

    await page.click('#restore-btn');
    await expect(page.$eval('#restore-btn', (node) => node.textContent)).resolves.toBe('Confirm Replace Local Data');
    await expect(page.evaluate(async () => (await chrome.storage.local.get('trackedItems')).trackedItems[0].id))
      .resolves.toBe('B000000001');

    await new Promise((resolve) => setTimeout(resolve, 4100));
    await expect(page.$eval('#restore-btn', (node) => node.textContent)).resolves.toBe('Restore Backup');
    await expect(page.evaluate(async () => (await chrome.storage.local.get('trackedItems')).trackedItems[0].id))
      .resolves.toBe('B000000001');

    await page.focus('#restore-btn');
    await page.keyboard.press('Enter');
    await expect(page.$eval('#restore-btn', (node) => node.textContent)).resolves.toBe('Confirm Replace Local Data');
    await page.keyboard.press('Enter');
    // Do not require the transient disabled state: on fast Chrome versions the
    // restore can finish between the key event and the next Puppeteer round trip.
    await page.waitForFunction(async () => {
      const status = document.querySelector('#settings-status');
      return status?.textContent.includes('Backup restored') ||
        status?.classList.contains('error');
    }, { timeout: 10000 });
    const restoreStatus = await page.$eval('#settings-status', (node) => node.textContent);
    expect(restoreStatus).toContain('Backup restored');
    await page.waitForFunction(async () => {
      const [{ trackedItems, priceHistory, trackedWishlists, scrapeCursor }, { settings }] = await Promise.all([
        chrome.storage.local.get(['trackedItems', 'priceHistory', 'trackedWishlists', 'scrapeCursor']),
        chrome.storage.sync.get('settings')
      ]);
      return trackedItems?.[0]?.id === 'BRESTORE01' &&
        priceHistory?.BRESTORE01?.[0]?.price === 8.5 &&
        trackedWishlists?.[0]?.id === 'LIST-R' &&
        scrapeCursor === 0 &&
        settings?.defaultDiscount === 25 &&
        settings?.historyRetentionDays === '365';
    });
    const restored = await page.evaluate(async () => {
      const [{ trackedItems, trackedWishlists }, { settings }] = await Promise.all([
        chrome.storage.local.get(['trackedItems', 'trackedWishlists']),
        chrome.storage.sync.get('settings')
      ]);
      return { item: trackedItems[0], wishlist: trackedWishlists[0], settings };
    });
    expect(restored.item.url).toBe('https://www.amazon.com/dp/BRESTORE01');
    expect(restored.item.isPurchased).toBeUndefined();
    expect(restored.wishlist.url).toBe('https://www.amazon.com/hz/wishlist/ls/LIST-R');
    expect(restored.settings.defaultTargetPrice).toBeUndefined();
    await expect(page.$eval('#settings-status', (node) => node.textContent)).resolves.toContain('Backup restored');
    await expect(page.$eval('#restore-btn', (node) => ({ hidden: node.hidden, disabled: node.disabled })))
      .resolves.toEqual({ hidden: true, disabled: false });
  }, 60000);

  it('requires an expiring keyboard confirmation before clearing history and preserves tracked items', async () => {
    await launchExtension();

    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(`chrome-extension://${extensionId}/src/options/options.html`, {
      waitUntil: 'domcontentloaded'
    });

    await page.evaluate(async () => {
      await chrome.storage.local.set({
        trackedItems: [{ id: 'B000000001', title: 'Keep me', currentPrice: 10 }],
        priceHistory: { B000000001: [{ price: 10, timestamp: Date.now() }] }
      });
    });

    await page.focus('#clear-history-btn');
    await page.keyboard.press('Enter');
    await expect(page.$eval('#clear-history-btn', (node) => node.textContent)).resolves.toBe('Confirm Clear History');
    await expect(page.evaluate(async () => (await chrome.storage.local.get('priceHistory')).priceHistory.B000000001.length)).resolves.toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 4100));
    await expect(page.$eval('#clear-history-btn', (node) => node.textContent)).resolves.toBe('Clear Price History');
    await expect(page.evaluate(async () => (await chrome.storage.local.get('priceHistory')).priceHistory.B000000001.length)).resolves.toBe(1);

    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.waitForFunction(async () => {
      const { priceHistory } = await chrome.storage.local.get('priceHistory');
      return priceHistory && Object.keys(priceHistory).length === 0;
    });
    const remainingItems = await page.evaluate(async () => (await chrome.storage.local.get('trackedItems')).trackedItems);
    expect(remainingItems).toHaveLength(1);
    await expect(page.$eval('#settings-status', (node) => node.textContent)).resolves.toBe('Price history cleared. Price tracking continues.');
    expect(pageErrors).toEqual([]);
  }, 30000);

  it('applies an allowlisted dashboard filter temporarily and restores focus after Escape', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`, {
      waitUntil: 'domcontentloaded'
    });
    await page.evaluate(async () => {
      await chrome.storage.local.set({
        trackedItems: [{
          id: 'B000000001',
          title: 'Reached target',
          url: 'https://www.amazon.de/dp/B000000001',
          currentPrice: 9,
          targetPrice: 10,
          currency: '€',
          inStock: true,
          wishlistIds: ['AMBIG_LIST', 'DE_LIST-1'],
          addedAt: Date.now()
        }, {
          id: 'B000000002',
          title: 'Still above target',
          url: 'https://www.amazon.fr/dp/B000000002',
          currentPrice: 20,
          targetPrice: 10,
          currency: '€',
          inStock: true,
          wishlistIds: ['AMBIG_LIST'],
          addedAt: Date.now() - 1
        }],
        trackedWishlists: ['AMBIG_LIST', 'DE_LIST-1']
      });
      await chrome.storage.sync.set({ settings: { dashboardFilter: 'priority' } });
    });

    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html?filter=targetReached`, {
      waitUntil: 'domcontentloaded'
    });
    await page.waitForSelector('.item-card');
    await expect(page.$eval('#filter-select', (node) => node.value)).resolves.toBe('targetReached');
    await expect(page.$$eval('.item-card', (cards) => cards.map((card) => card.dataset.id))).resolves.toEqual(['B000000001']);
    await expect(page.evaluate(async () => (await chrome.storage.sync.get('settings')).settings.dashboardFilter)).resolves.toBe('priority');
    await page.waitForFunction(async () => {
      const { trackedWishlists } = await chrome.storage.local.get('trackedWishlists');
      return trackedWishlists?.every((entry) => typeof entry === 'object');
    });
    await expect(page.evaluate(async () => (await chrome.storage.local.get('trackedWishlists')).trackedWishlists)).resolves.toEqual([
      { id: 'AMBIG_LIST', url: null, autoSync: false, needsRegionReview: true },
      { id: 'DE_LIST-1', url: 'https://www.amazon.de/hz/wishlist/ls/DE_LIST-1', autoSync: false }
    ]);

    await page.click('.item-card .chart-btn');
    const detailsButton = await page.$('.item-card .details-btn');
    await detailsButton.click();
    await page.waitForSelector('#details-view:not([hidden])');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#main-view:not([hidden])');
    await page.waitForFunction(() => document.activeElement?.classList.contains('details-btn'));

    await page.select('#filter-select', 'all');
    await page.waitForFunction(async () => (await chrome.storage.sync.get('settings')).settings.dashboardFilter === 'all');
    expect(new URL(page.url()).searchParams.has('filter')).toBe(false);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.$eval('#filter-select', (node) => node.value)).resolves.toBe('all');
    await expect(page.$eval('#status-banner', (node) => ({
      visible: node.classList.contains('visible'),
      text: node.textContent
    }))).resolves.toEqual({
      visible: true,
      text: '1 legacy wishlist needs the original Amazon URL before automatic sync can resume.'
    });
  }, 30000);

  it('labels popup changes from the tracking baseline and links to reached targets', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, {
      waitUntil: 'domcontentloaded'
    });
    await page.evaluate(async () => {
      const now = Date.now();
      await chrome.storage.local.set({
        trackedItems: [{
          id: 'B000000001',
          title: 'Target reached',
          url: 'https://www.amazon.nl/dp/B000000001',
          currentPrice: 8,
          trackingStartPrice: 10,
          trackingStartedAt: now - 400 * 86400000,
          trackingBaselineExact: true,
          targetPrice: 9,
          currency: '€',
          inStock: true,
          addedAt: now
        }],
        priceHistory: {
          B000000001: [
            { price: 5, timestamp: now - 399 * 86400000 },
            { price: 15, timestamp: now - 398 * 86400000 },
            { price: 8, timestamp: now }
          ]
        }
      });
      window.location.reload();
    });

    await page.waitForSelector('#target-reached-btn:not([hidden])');
    await expect(page.$eval('#baseline-note', (node) => ({ hidden: node.hidden, text: node.textContent }))).resolves.toEqual({
      hidden: false,
      text: 'Changes are measured since tracking started.'
    });
    await expect(page.$eval('.price-change', (node) => node.title)).resolves.toContain('Since tracking started');
    await expect(page.$eval('.price-change', (node) => node.textContent)).resolves.toBe('▼ 20%');

    await page.evaluate(async () => {
      const { trackedItems } = await chrome.storage.local.get('trackedItems');
      const { priceHistory } = await chrome.storage.local.get('priceHistory');
      trackedItems[0].trackingStartPrice = priceHistory.B000000001[0].price;
      trackedItems[0].trackingStartedAt = priceHistory.B000000001[0].timestamp;
      trackedItems[0].trackingBaselineExact = false;
      await chrome.storage.local.set({ trackedItems });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.$eval('#baseline-note', (node) => node.textContent)).resolves.toBe(
      'Changes use the earliest retained sample when the tracking-start baseline is unavailable.'
    );
    await expect(page.$eval('.price-change', (node) => node.title)).resolves.toContain('Since earliest retained sample');

    const dashboardTarget = browser.waitForTarget((target) => target.url().includes('/src/dashboard/dashboard.html?filter=targetReached'));
    await page.click('#target-reached-btn');
    const target = await dashboardTarget;
    expect(target.url()).toContain('?filter=targetReached');
  }, 30000);

  it('keeps the popup bounded with three accessible highlights', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, {
      waitUntil: 'domcontentloaded'
    });
    await page.evaluate(async () => {
      await chrome.storage.local.set({
        trackedItems: Array.from({ length: 6 }, (_, index) => ({
          id: `P${String(index).padStart(9, '0')}`,
          title: `Popup Product ${index + 1}`,
          currentPrice: 10 + index,
          currency: '$',
          inStock: true,
          addedAt: Date.now() - index
        }))
      });
      window.location.reload();
    });

    await page.waitForFunction(() => document.querySelectorAll('.recent-item').length === 3);
    const popup = await page.evaluate(() => ({
      width: document.body.scrollWidth,
      height: document.body.scrollHeight,
      overflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      unnamedButtons: Array.from(document.querySelectorAll('button'))
        .filter((node) => node.getClientRects().length > 0)
        .filter((node) => !(node.getAttribute('aria-label') || node.textContent?.trim() || node.title))
        .length
    }));
    expect(popup.width).toBeLessThanOrEqual(400);
    expect(popup.height).toBeLessThanOrEqual(600);
    expect(popup.overflows).toBe(false);
    expect(popup.unnamedButtons).toBe(0);
  }, 30000);

  it('renders the popup despite malformed stored records', async () => {
    await launchExtension();

    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, {
      waitUntil: 'domcontentloaded'
    });
    await page.evaluate(async () => {
      const valid = Array.from({ length: 800 }, (_, index) => {
        const id = `B0${String(index).padStart(8, '0')}`;
        return {
          id,
          title: `Item ${index}`,
          url: `https://www.amazon.nl/dp/${id}`,
          currentPrice: 10 + (index % 50),
          currency: 'EUR',
          addedAt: Date.now() - index
        };
      });
      await chrome.storage.local.set({
        trackedItems: [...valid.slice(0, 400), null, ...valid.slice(400)],
        trackedWishlists: [null, 42, { id: 'WISH123' }]
      });
      window.location.reload();
    });

    await page.waitForFunction(() => document.querySelectorAll('#recent-list li').length === 3);
    await expect(page.$eval('#open-dashboard-btn', (node) => node.textContent)).resolves.toBe('View All 800 Items');
    expect(pageErrors).toEqual([]);
  }, 30000);

  it('renders the dashboard despite malformed tracked wishlist entries', async () => {
    await launchExtension();

    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(`chrome-extension://${extensionId}/src/dashboard/dashboard.html`, {
      waitUntil: 'domcontentloaded'
    });
    await page.evaluate(async () => {
      await chrome.storage.local.set({
        trackedItems: [{
          id: 'B000000001',
          title: 'Valid item',
          url: 'https://www.amazon.nl/dp/B000000001',
          currentPrice: 12,
          currency: 'EUR',
          addedAt: Date.now()
        }],
        trackedWishlists: [null, 42, { id: 'WISH123' }]
      });
      window.location.reload();
    });

    await page.waitForSelector('.item-card');
    // The tab-context check runs in a chrome.tabs.query callback after startup.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(pageErrors).toEqual([]);
  }, 30000);

  it('still shows since-tracking changes when every item has a stored baseline', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, {
      waitUntil: 'domcontentloaded'
    });
    await page.evaluate(async () => {
      const now = Date.now();
      await chrome.storage.local.set({
        trackedItems: [{
          id: 'B000000002',
          title: 'Baselined',
          url: 'https://www.amazon.nl/dp/B000000002',
          currentPrice: 8,
          trackingStartPrice: 10,
          trackingStartedAt: now - 86400000,
          trackingBaselineExact: true,
          currency: 'EUR',
          addedAt: now
        }]
      });
      window.location.reload();
    });

    await page.waitForSelector('.price-change:not([hidden])');
    await expect(page.$eval('.price-change', (node) => node.textContent)).resolves.toBe('▼ 20%');
  }, 30000);

  it('copies a legacy target only after an explicit single-currency action', async () => {
    await launchExtension();

    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/options/options.html`, {
      waitUntil: 'domcontentloaded'
    });
    await page.evaluate(async () => {
      await chrome.storage.local.set({
        trackedItems: [{ id: 'BMIGRATE01', title: 'Euro item', currency: '€', currentPrice: 20 }]
      });
      await chrome.storage.sync.set({ settings: {
        defaultTargetPrice: 12.5,
        defaultDiscount: 20,
        dashboardSort: 'oldest'
      } });
      window.location.reload();
    });
    await page.waitForSelector('#legacy-target-apply-btn:not([hidden])');
    await expect(page.$eval('#legacy-target-apply-btn', (node) => node.textContent)).resolves.toBe('Apply €12.50 to 1 product');

    // Model a remote Chrome Sync update after this Options page loaded. The
    // stale page must neither apply 12.5 nor overwrite unrelated latest keys.
    await page.evaluate(async () => {
      await chrome.storage.sync.set({ settings: {
        defaultTargetPrice: 99,
        defaultDiscount: 30,
        dashboardSort: 'priceAsc'
      } });
    });
    await page.click('#legacy-target-apply-btn');
    await page.waitForFunction(() => document.querySelector('#settings-status')?.textContent.includes('Could not migrate'));
    const staleAttempt = await page.evaluate(async () => {
      const [{ trackedItems }, { settings }] = await Promise.all([
        chrome.storage.local.get(['trackedItems']),
        chrome.storage.sync.get(['settings'])
      ]);
      return { trackedItems, settings };
    });
    expect(staleAttempt.trackedItems[0].targetPrice).toBeUndefined();
    expect(staleAttempt.settings).toEqual({
      defaultTargetPrice: 99,
      defaultDiscount: 30,
      dashboardSort: 'priceAsc'
    });

    await page.evaluate(async () => {
      await chrome.storage.sync.set({ settings: {
        defaultTargetPrice: 12.5,
        defaultDiscount: 30,
        dashboardSort: 'priceAsc'
      } });
      window.location.reload();
    });
    await page.waitForSelector('#legacy-target-apply-btn:not([hidden])');
    await page.click('#legacy-target-apply-btn');
    await page.waitForFunction(async () => {
      const [{ trackedItems }, { settings }] = await Promise.all([
        chrome.storage.local.get(['trackedItems']),
        chrome.storage.sync.get(['settings'])
      ]);
      return trackedItems?.[0]?.targetPrice === 12.5 &&
        Number.isFinite(trackedItems?.[0]?.nextPriceCheckAt) &&
        trackedItems?.[0]?.checkCadence === 'Legacy target migration · due now' &&
        !Object.hasOwn(settings || {}, 'defaultTargetPrice') &&
        settings.defaultDiscount === 30 &&
        settings.dashboardSort === 'priceAsc';
    });

    await page.evaluate(async () => {
      await chrome.storage.local.set({
        trackedItems: [
          { id: 'BMIXED001', title: 'Euro item', currency: '€', currentPrice: 20 },
          { id: 'BMIXED002', title: 'Dollar item', currency: '$', currentPrice: 20 }
        ]
      });
      await chrome.storage.sync.set({ settings: { defaultTargetPrice: 10 } });
      window.location.reload();
    });
    await page.waitForSelector('#legacy-target-migration:not([hidden])');
    await expect(page.$eval('#legacy-target-apply-btn', (node) => node.hidden)).resolves.toBe(true);

    const rejected = await page.evaluate(async () => {
      const response = await chrome.runtime.sendMessage({
        type: 'MIGRATE_LEGACY_TARGET_PRICE',
        targetPrice: 10,
        currency: '€',
        expectedCount: 1
      });
      const { trackedItems } = await chrome.storage.local.get(['trackedItems']);
      return { response, trackedItems };
    });
    expect(rejected.response.error).toBe('Legacy target can no longer be copied safely.');
    expect(rejected.trackedItems.every((item) => !Number.isFinite(item.targetPrice))).toBe(true);
  }, 30000);
});
