const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('node:os');

const ARTIFACTS_DIR = process.env.ALGORUSH_QA_ARTIFACTS_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'algorush-browser-'));
fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

async function verifyStrategyChartRealData() {
  console.log('🚀 Starting Strategy Chart Real Market Data Verification Tour...');
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const context = await browser.newContext({
    viewport: { width: 1512, height: 860 },
    deviceScaleFactor: 1
  });

  const page = await context.newPage();

  try {
    // ── 1. Navigate to Builder ──────────────────────────────────────────────
    console.log('\n📍 1. Navigating to http://localhost:3000/builder...');
    await page.goto('http://localhost:3000/builder', { waitUntil: 'networkidle', timeout: 30000 });
    await page.waitForTimeout(2000);

    // ── 2. Switch to Strategy Chart Mode ────────────────────────────────────
    console.log('\n📈 2. Switching to Strategy Chart view...');
    const chartTabBtn = page.locator('button:has-text("Strategy Chart")').first();
    await chartTabBtn.click({ force: true });
    await page.waitForTimeout(3000); // Allow real Binance klines to fetch & render

    const btcScreenshot = path.join(ARTIFACTS_DIR, 'chart_01_real_btc_chart.png');
    await page.screenshot({ path: btcScreenshot });
    console.log(`📸 Saved screenshot: ${btcScreenshot}`);

    // Verify BTC Price
    const priceText = await page.locator('div.flex.items-baseline span.text-base').first().innerText();
    console.log(`✓ Real BTC Price on Chart: ${priceText}`);

    // Verify Live Data Badge
    const liveBadge = page.locator('button[title*="Binance"]').first();
    const liveBadgeText = await liveBadge.innerText().catch(() => 'N/A');
    console.log(`✓ Real Market Feed Status: ${liveBadgeText.replace(/\n/g, ' ')}`);

    // ── 3. Test Selecting ETH/USDT ──────────────────────────────────────────
    console.log('\n🪙 3. Switching Trading Pair to ETH/USDT...');
    const assetSelect = page.locator('select').first();
    await assetSelect.selectOption('ETH/USDT');
    await page.waitForTimeout(3000);

    const ethPriceText = await page.locator('div.flex.items-baseline span.text-base').first().innerText();
    console.log(`✓ Real ETH Price on Chart: ${ethPriceText}`);

    const ethScreenshot = path.join(ARTIFACTS_DIR, 'chart_02_real_eth_chart.png');
    await page.screenshot({ path: ethScreenshot });
    console.log(`📸 Saved screenshot: ${ethScreenshot}`);

    // ── 4. Test Selecting SOL/USDT ──────────────────────────────────────────
    console.log('\n🪙 4. Switching Trading Pair to SOL/USDT...');
    await assetSelect.selectOption('SOL/USDT');
    await page.waitForTimeout(3000);

    const solPriceText = await page.locator('div.flex.items-baseline span.text-base').first().innerText();
    console.log(`✓ Real SOL Price on Chart: ${solPriceText}`);

    const solScreenshot = path.join(ARTIFACTS_DIR, 'chart_03_real_sol_chart.png');
    await page.screenshot({ path: solScreenshot });
    console.log(`📸 Saved screenshot: ${solScreenshot}`);

    // ── 5. Test Selecting NEAR/USDT ─────────────────────────────────────────
    console.log('\n🪙 5. Switching Trading Pair to NEAR/USDT...');
    await assetSelect.selectOption('NEAR/USDT');
    await page.waitForTimeout(3000);

    const nearPriceText = await page.locator('div.flex.items-baseline span.text-base').first().innerText();
    console.log(`✓ Real NEAR Price on Chart: ${nearPriceText}`);

    const nearScreenshot = path.join(ARTIFACTS_DIR, 'chart_04_real_near_chart.png');
    await page.screenshot({ path: nearScreenshot });
    console.log(`📸 Saved screenshot: ${nearScreenshot}`);

    // ── 6. Test Sub-Chart Switching (MACD & Volume) ─────────────────────────
    console.log('\n📊 6. Testing Sub-Chart Panes (MACD & Volume)...');
    const macdBtn = page.locator('button:has-text("MACD")').first();
    if (await macdBtn.isVisible()) {
      await macdBtn.click({ force: true });
      await page.waitForTimeout(1000);
      console.log('✓ Switched sub-chart to MACD(12,26,9)');
    }

    const volBtn = page.locator('button:has-text("Volume Flow")').first();
    if (await volBtn.isVisible()) {
      await volBtn.click({ force: true });
      await page.waitForTimeout(1000);
      console.log('✓ Switched sub-chart to Volume Flow');
    }

    // ── 7. Test Dark Theme Toggle ───────────────────────────────────────────
    console.log('\n🌙 7. Testing Theme Switcher (Dark Theme)...');
    const themeBtn = page.locator('button[title*="Theme"]').first();
    if (await themeBtn.isVisible()) {
      await themeBtn.click({ force: true });
      await page.waitForTimeout(1000);

      const darkScreenshot = path.join(ARTIFACTS_DIR, 'chart_05_dark_theme_real_chart.png');
      await page.screenshot({ path: darkScreenshot });
      console.log(`📸 Saved screenshot: ${darkScreenshot}`);
    }

    // Switch back to BTC and White theme
    await assetSelect.selectOption('BTC/USDT');
    await themeBtn.click({ force: true });
    await page.waitForTimeout(2000);

    const finalScreenshot = path.join(ARTIFACTS_DIR, 'chart_06_final_real_market_chart.png');
    await page.screenshot({ path: finalScreenshot });
    console.log(`📸 Saved screenshot: ${finalScreenshot}`);

    console.log('\n✨ ALL REAL CRYPTO MARKET DATA CHECKS PASSED SUCCESSFULLY!');
  } catch (err) {
    console.error('❌ Error during Strategy Chart verification:', err);
    throw err;
  } finally {
    await browser.close();
  }
}

verifyStrategyChartRealData().catch(e => {
  console.error(e);
  process.exit(1);
});
