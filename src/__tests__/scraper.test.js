/**
 * @jest-environment jsdom
 */

// Mock chrome API for Node environment
global.chrome = {
  runtime: {
    onMessage: {
      addListener: jest.fn()
    }
  }
};

require('../utils/availability.js');
const availabilityFixtures = require('../__fixtures__/availability-fixtures.cjs');
const { parseAmazonHtml, parseAmazonWishlist, parsePrice, parseWishlistPriceDrop } = require('../background/offscreen.js');

describe('Amazon HTML Parser (Offscreen Worker)', () => {
  test.each(availabilityFixtures)('parses $locale product availability with negative precedence', ({ available, unavailable }) => {
    const availableData = parseAmazonHtml(
      `<html><body><div id="availability"><span>${available}</span></div></body></html>`,
      'https://www.amazon.com/dp/B000000001'
    );
    const unavailableData = parseAmazonHtml(
      `<html><body><div id="availability"><span>${unavailable}</span></div></body></html>`,
      'https://www.amazon.com/dp/B000000001'
    );
    expect(availableData.inStock).toBe(true);
    expect(unavailableData.inStock).toBe(false);
  });

  it('parses an available amazon.com.tr product price and currency', () => {
    const data = parseAmazonHtml(`
      <html><body>
        <span id="productTitle">Türkiye Product</span>
        <div id="bylineInfo"><span class="author"><a class="contributorNameID">Ayşe Yılmaz</a></span></div>
        <div id="corePrice_feature_div"><span class="a-offscreen">1.299,00 TL</span></div>
        <div id="availability"><span>Stokta sadece 4 adet kaldı.</span></div>
      </body></html>
    `, 'https://www.amazon.com.tr/dp/B000000001');

    expect(data.price).toBe(1299);
    expect(data.currency).toBe('₺');
    expect(data.inStock).toBe(true);
    expect(data.authors).toEqual(['Ayşe Yılmaz']);
  });

  it('parses an unavailable amazon.com.tr wishlist row without changing its origin', () => {
    const data = parseAmazonWishlist(`
      <html><body>
        <input name="listId" value="LIST1">
        <div id="g-items">
          <li data-itemid="ITEM1">
            <a id="itemName_B000000001" href="/dp/B000000001">Türkiye Wishlist Product</a>
            <span id="item-byline_ITEM1"><a>Mehmet Demir</a></span>
            <span class="a-price"><span class="a-offscreen">109,00 TL</span></span>
            <span>Şu anda mevcut değil.</span>
          </li>
        </div>
      </body></html>
    `, 'https://www.amazon.com.tr/hz/wishlist/ls/LIST1');

    expect(data.completeness).toBe('validated');
    expect(data.items[0]).toMatchObject({
      url: 'https://www.amazon.com.tr/dp/B000000001',
      currentPrice: 109,
      currency: '₺',
      inStock: false
    });
    expect(data.items[0].authors).toEqual(['Mehmet Demir']);
  });

  it('recognizes purchased wishlist status without trusting the product title', () => {
    const result = parseAmazonWishlist(`
      <html><body>
        <input name="listId" value="LIST1">
        <div id="g-items">
          <li data-itemid="ITEM1">
            <a id="itemName_B000000001" href="/dp/B000000001">Thinking, Fast and Slow</a>
            <span>Purchased on 1 September 2026</span>
          </li>
          <li data-itemid="ITEM2">
            <a id="itemName_B000000002" href="/dp/B000000002">I Purchased This Book</a>
          </li>
        </div>
      </body></html>
    `, 'https://www.amazon.com/hz/wishlist/ls/LIST1');

    expect(result.items[0].isPurchased).toBe(true);
    expect(result.items[1].isPurchased).toBe(false);

    const trResult = parseAmazonWishlist(`
      <html><body>
        <input name="listId" value="LIST1">
        <div id="g-items">
          <li data-itemid="ITEM1">
            <a id="itemName_B000000003" href="/dp/B000000003">Satın alındı Başlıklı Kitap</a>
            <span class="a-price"><span class="a-offscreen">850,00 TL</span></span>
            <div>Fiyatı %15 düştü (listeye eklendiğinde 1.000,00 TL idi)</div>
          </li>
          <li data-itemid="ITEM2">
            <a id="itemName_B000000004" href="/dp/B000000004">Normal Ürün</a>
            <span>Satın alındı: 12 Ekim 2026</span>
          </li>
        </div>
      </body></html>
    `, 'https://www.amazon.com.tr/hz/wishlist/ls/LIST1');

    expect(trResult.items[0].isPurchased).toBe(false);
    expect(trResult.items[0].wishlistPriceDropPercent).toBe(15);
    expect(trResult.items[0].wishlistPriceWhenAdded).toBe(1000);
    expect(trResult.items[0].wishlistPriceDropAmount).toBe(150);
    expect(trResult.items[0].originalPrice).toBe(1000);
    expect(trResult.items[1].isPurchased).toBe(true);
  });

  it('should throw an error if a CAPTCHA is detected via the title', () => {
    const html = `
      <html>
        <head><title>Robot Check</title></head>
        <body>
          <form action="/errors/validateCaptcha">
            <label for="captchacharacters">Please enter the captcha</label>
            <input id="captchacharacters">
          </form>
        </body>
      </html>
    `;
    expect(() => parseAmazonHtml(html, 'https://amazon.com')).toThrow('CAPTCHA_BLOCKED');
  });

  it('should detect a CAPTCHA when the title looks normal but the body is a challenge', () => {
    // Amazon sometimes serves the interstitial without changing the <title>.
    const html = `
      <html>
        <head><title>Amazon.com</title></head>
        <body>
          <p>Type the characters you see in this image:</p>
          <form action="/errors/validateCaptcha">
            <img src="captcha.jpg" />
            <input name="captchacharacters">
          </form>
        </body>
      </html>
    `;
    expect(() => parseAmazonHtml(html, 'https://amazon.com')).toThrow('CAPTCHA_BLOCKED');
  });

  it('should parse price, title, and stock from standard Amazon product page', () => {
    const html = `
      <html>
        <head><title>Some Product</title></head>
        <body>
          <span id="productTitle">   Test Product Title   </span>
          <div id="bylineInfo"><span class="author"><a class="contributorNameID">Virginia Evans</a></span></div>
          <div id="corePrice_feature_div">
            <span class="a-offscreen">$49.99</span>
          </div>
          <div id="availability">
            <span>In Stock.</span>
          </div>
          <div id="merchant-info">Ships from and sold by Amazon.com.</div>
        </body>
      </html>
    `;
    
    const data = parseAmazonHtml(html, 'https://amazon.com/dp/123');
    
    expect(data.success).toBe(true);
    expect(data.title).toBe('Test Product Title');
    expect(data.price).toBe(49.99);
    expect(data.buyBoxPrice).toBe(49.99);
    expect(data.inStock).toBe(true);
    expect(data.soldByAmazon).toBe(true);
    expect(data.authors).toEqual(['Virginia Evans']);
  });

  it.each([
    ['B000000101', '20,26', 20.26, '<span class="a-color-price apex-savings-percentage">-2%</span>'],
    ['B000000102', '4,79', 4.79, '']
  ])('reads the Amazon.nl Kindle purchase amount for %s', (asin, amount, price, savings) => {
    const [whole, fraction] = amount.split(',');
    const html = `
      <div id="priceBlock-outsideOfForm_feature_div">
        ${savings}
        <span class="a-price apex-pricetopay-value">
          <span class="a-offscreen"> </span>
          <span aria-hidden="true"><span class="a-price-symbol">€</span>
            <span class="a-price-whole">${whole}<span class="a-price-decimal">,</span></span>
            <span class="a-price-fraction">${fraction}</span>
          </span>
        </span>
        <span class="a-price apex-basisprice-value">€20,75</span>
      </div>
      <aside><span class="a-price"><span class="a-offscreen">€2,77</span></span></aside>`;
    expect(parseAmazonHtml(html, 'https://www.amazon.nl/dp/' + asin)).toMatchObject({
      price, buyBoxPrice: price, currency: '€', inStock: true
    });
  });

  it('prefers the Kindle offer over a generic recommendation and ignores unrelated colored prices', () => {
    const url = 'https://www.amazon.nl/dp/B012345678';
    const recommendation = '<aside><span class="a-color-price">€2.00</span></aside>';
    expect(parseAmazonHtml(recommendation, url).price).toBeNull();
    const html = '<div class="a-price aok-align-center reinventPricePriceToPayMargin"><span class="a-offscreen">€2.00</span></div>' +
      '<span id="kindle-price">€14.23</span>';
    expect(parseAmazonHtml(html, url).price).toBe(14.23);
  });

  it('should mark items as purchased if purchased text exists on the page', () => {
    const html = `
      <html>
        <head><title>Product Title</title></head>
        <body>
          <div id="productTitle">Some Book</div>
          <span id="kindle-price">$9.99</span>
          <div class="a-box">Purchased on 6 Jul 2026</div>
        </body>
      </html>
    `;
    const data = parseAmazonHtml(html, 'https://amazon.com/dp/123');
    expect(data.isPurchased).toBe(true);
    expect(data.price).toBe(9.99);
  });

  it('should parse European price formats (comma as decimal)', () => {
    const html = `
      <html>
        <body>
          <span id="priceblock_ourprice">€ 19,95</span>
        </body>
      </html>
    `;
    
    const data = parseAmazonHtml(html, 'https://amazon.nl/dp/123');
    expect(data.price).toBe(19.95);
  });

  it('should detect out of stock items', () => {
    const html = `
      <html>
        <body>
          <div id="availability">
            <span>Currently unavailable.</span>
          </div>
        </body>
      </html>
    `;
    
    const data = parseAmazonHtml(html, 'https://amazon.com');
    expect(data.inStock).toBe(false);
  });

  it('should parse US prices with a thousands separator (regression: $1,299.99)', () => {
    const html = `
      <html>
        <body>
          <div id="corePrice_feature_div">
            <span class="a-offscreen">$1,299.99</span>
          </div>
        </body>
      </html>
    `;
    const data = parseAmazonHtml(html, 'https://amazon.com/dp/123');
    // Previously parsed as 1.299 because the first comma was naively turned
    // into a decimal point.
    expect(data.price).toBe(1299.99);
    expect(data.currency).toBe('$');
  });

  it('should parse EU prices with a thousands separator (1.299,95)', () => {
    const html = `
      <html>
        <body>
          <span id="priceblock_ourprice">€ 1.299,95</span>
        </body>
      </html>
    `;
    const data = parseAmazonHtml(html, 'https://amazon.de/dp/123');
    expect(data.price).toBe(1299.95);
  });

  it('should treat a grouped integer with no decimals as a whole number', () => {
    // e.g. JPY-style or a list price rendered without cents.
    expect(parsePrice('1,234,567')).toBe(1234567);
    expect(parsePrice('1.234.567')).toBe(1234567);
  });

  it('parsePrice handles both conventions and junk input', () => {
    expect(parsePrice('$49.99')).toBe(49.99);
    expect(parsePrice('19,95')).toBe(19.95);
    expect(parsePrice('1.299,95')).toBe(1299.95);
    expect(parsePrice('1,299.99')).toBe(1299.99);
    expect(parsePrice('')).toBeNull();
    expect(parsePrice(null)).toBeNull();
    expect(parsePrice('Currently unavailable')).toBeNull();
  });

  it('should return a null price when no price selector matches', () => {
    const html = `
      <html>
        <body>
          <span id="productTitle">A Product With No Visible Price</span>
        </body>
      </html>
    `;
    const data = parseAmazonHtml(html, 'https://amazon.com/dp/123');
    expect(data.price).toBeNull();
    expect(data.buyBoxPrice).toBeNull();
    // No availability node and no price -> should not be falsely "in stock".
    expect(data.inStock).toBe(false);
  });

  it('should treat "Only N left in stock" as in stock', () => {
    const html = `
      <html>
        <body>
          <div id="availability"><span>Only 2 left in stock - order soon.</span></div>
        </body>
      </html>
    `;
    const data = parseAmazonHtml(html, 'https://amazon.com');
    expect(data.inStock).toBe(true);
  });

  it('should NOT treat "Available from these sellers" as in stock (buy box empty)', () => {
    // Classic false positive: "available" is present but the item has no buy box.
    const html = `
      <html>
        <body>
          <div id="availability"><span>Available from these sellers.</span></div>
        </body>
      </html>
    `;
    const data = parseAmazonHtml(html, 'https://amazon.com');
    expect(data.inStock).toBe(false);
  });

  it('should treat "Temporarily out of stock" as out of stock', () => {
    const html = `
      <html>
        <body>
          <div id="availability"><span>Temporarily out of stock.</span></div>
        </body>
      </html>
    `;
    const data = parseAmazonHtml(html, 'https://amazon.com');
    expect(data.inStock).toBe(false);
  });

  it('should mark soldByAmazon false for third-party sellers', () => {
    const html = `
      <html>
        <body>
          <div id="merchant-info">Ships from and sold by SomeThirdPartyShop.</div>
        </body>
      </html>
    `;
    const data = parseAmazonHtml(html, 'https://amazon.com');
    expect(data.soldByAmazon).toBe(false);
  });

  it('should pick the buy-box price selector ahead of legacy selectors', () => {
    const html = `
      <html>
        <body>
          <div class="a-price aok-align-center reinventPricePriceToPayMargin">
            <span class="a-offscreen">$24.50</span>
          </div>
          <span id="priceblock_ourprice">$99.99</span>
        </body>
      </html>
    `;
    const data = parseAmazonHtml(html, 'https://amazon.com');
    expect(data.price).toBe(24.50);
  });

  it('should parse split whole/fraction price spans when a-offscreen is missing', () => {
    const html = `
      <html>
        <body>
          <div id="corePrice_feature_div">
            <span class="priceToPay">
              <span class="a-price-whole">1,299.</span>
              <span class="a-price-fraction">99</span>
            </span>
          </div>
        </body>
      </html>
    `;
    const data = parseAmazonHtml(html, 'https://amazon.com/dp/123');
    expect(data.price).toBe(1299.99);
  });

  it('should parse price from the apex_desktop buy-box container', () => {
    const html = `
      <html>
        <body>
          <div id="apex_desktop">
            <span class="priceToPay">
              <span class="a-offscreen">$32.10</span>
            </span>
          </div>
        </body>
      </html>
    `;
    const data = parseAmazonHtml(html, 'https://amazon.com/dp/123');
    expect(data.price).toBe(32.10);
  });

  it('should treat usually-ships availability text as in stock/orderable', () => {
    const html = `
      <html>
        <body>
          <div id="availability"><span>Usually ships within 2 to 3 days.</span></div>
        </body>
      </html>
    `;
    const data = parseAmazonHtml(html, 'https://amazon.com');
    expect(data.inStock).toBe(true);
  });

  it('should not treat "not available" text as in stock', () => {
    const html = `
      <html>
        <body>
          <div id="availability"><span>This item is not available for purchase.</span></div>
        </body>
      </html>
    `;
    const data = parseAmazonHtml(html, 'https://amazon.com');
    expect(data.inStock).toBe(false);
  });

  it('should parse wishlist native price-drop metadata from Amazon text', () => {
    const parsed = parseWishlistPriceDrop('Price dropped 8% (was €11.98 when added to List)', 10.99);
    expect(parsed.percent).toBe(8);
    expect(parsed.wasPrice).toBe(11.98);
    expect(parsed.amount).toBe(0.99);
    expect(parsed.currency).toBe('€');
  });

  it('should preserve wishlist price-drop details on extracted wishlist items', () => {
    const html = `
      <html>
        <body>
          <ul>
            <li data-itemid="abc">
              <a id="itemName_B012345678" href="https://www.amazon.nl/dp/B012345678">
                The Man Who Knew: The Life and Times of Alan Greenspan
              </a>
              <span class="a-price"><span class="a-offscreen">€10.99</span></span>
              <div>
                <strong>Price dropped 8%</strong>
                <span>(was €11.98 when added to List)</span>
              </div>
              <img src="https://m.media-amazon.com/images/I/book.jpg">
            </li>
          </ul>
        </body>
      </html>
    `;

    const data = parseAmazonWishlist(html, 'https://www.amazon.nl/hz/wishlist/ls/ABC123');
    expect(data.items).toHaveLength(1);
    expect(data.items[0].currentPrice).toBe(10.99);
    expect(data.items[0].originalPrice).toBe(11.98);
    expect(data.items[0].wishlistPriceDropPercent).toBe(8);
    expect(data.items[0].wishlistPriceWhenAdded).toBe(11.98);
    expect(data.items[0].wishlistPriceDropAmount).toBe(0.99);
    expect(data.items[0].currency).toBe('€');
  });

  it('should preserve price-drop metadata for duplicate-title wishlist rows by ASIN', () => {
    const html = `
      <html>
        <body>
          <ul>
            <li data-itemid="I2KRWKMZ0JY1G6">
              <a id="itemName_B01FR8MGXS" href="https://www.amazon.nl/-/en/dp/B01FR8MGXS/">
                The Man Who Knew: The Life & Times of Alan Greenspan (English Edition)
              </a>
              <span class="a-price"><span class="a-offscreen">€13.49</span></span>
              <img src="https://m.media-amazon.com/images/I/first.jpg">
            </li>
            <li data-itemid="I29PZ3CYGRJ5ML">
              <a id="itemName_B01CDVCAXS" href="https://www.amazon.nl/-/en/dp/B01CDVCAXS/">
                The Man Who Knew: The Life and Times of Alan Greenspan (English Edition)
              </a>
              <span class="a-price"><span class="a-offscreen">€10.99</span></span>
              <div>Price dropped 8%  (was €11.98 when added to List)</div>
              <img src="https://m.media-amazon.com/images/I/second.jpg">
            </li>
          </ul>
        </body>
      </html>
    `;

    const data = parseAmazonWishlist(html, 'https://www.amazon.nl/hz/wishlist/ls/2P9W94G73GF4E');
    expect(data.items).toHaveLength(2);
    const droppedItem = data.items.find(item => item.id === 'B01CDVCAXS');
    expect(droppedItem.currentPrice).toBe(10.99);
    expect(droppedItem.originalPrice).toBe(11.98);
    expect(droppedItem.wishlistPriceDropPercent).toBe(8);
    expect(droppedItem.wishlistPriceWhenAdded).toBe(11.98);
    expect(droppedItem.wishlistPriceDropAmount).toBe(0.99);
  });
});
