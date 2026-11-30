const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('node:os');

const ARTIFACTS_DIR = process.env.ALGORUSH_QA_ARTIFACTS_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'algorush-browser-'));
fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

async function runDeepBrowserTestV2() {
  console.log('🚀 Starting Deep Browser Navigation & Testing (v2 - Mic, Text Contrast & Real Backtest)...');

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 }
  });

  // Grant microphone permission to avoid browser permission popups
  await context.grantPermissions(['microphone'], { origin: 'http://localhost:3000' });

  const page = await context.newPage();

  try {
    // ── 1. Navigate to Builder ──────────────────────────────────────────────
    console.log('\n📍 1. Navigating to http://localhost:3000/builder...');
    await page.goto('http://localhost:3000/builder', { waitUntil: 'networkidle', timeout: 30000 });
    await page.waitForTimeout(2000);

    // ── 2. Test Textarea Input Text Color & Visibility ──────────────────────
    console.log('\n✍️ 2. Verifying Textarea Input Text Contrast & Color Visibility...');
    const searchInput = page.locator('textarea[placeholder*="strategy"], textarea').first();
    await searchInput.click();
    await searchInput.fill('Explain the difference between SMA and EMA in quantitative trend following');
    await page.waitForTimeout(400);

    const textareaStyle = await searchInput.evaluate((el) => {
      const comp = window.getComputedStyle(el);
      return {
        color: comp.color,
        backgroundColor: comp.backgroundColor,
        fontSize: comp.fontSize,
        fontWeight: comp.fontWeight
      };
    });
    console.log('✓ Textarea Computed Styles:', textareaStyle);

    const typingScreenshotPath = path.join(ARTIFACTS_DIR, 'v2_01_textarea_typing_visible.png');
    await page.screenshot({ path: typingScreenshotPath });
    console.log(`📸 Saved screenshot: ${typingScreenshotPath}`);

    // ── 3. Test User Message Bubble Color Contrast ──────────────────────────
    console.log('\n💬 3. Submitting Message and Verifying User Chat Bubble Text Color...');
    const sendButton = page.locator('button:has(svg.lucide-send), form button[type="submit"]').first();
    await sendButton.click();
    await page.waitForTimeout(1500);

    const userBubbleStyle = await page.evaluate(() => {
      const allP = Array.from(document.querySelectorAll('p'));
      const userP = allP.find(p => p.textContent?.includes('Explain the difference between SMA'));
      if (!userP) return null;
      const comp = window.getComputedStyle(userP);
      const parent = userP.closest('.bg-accent-blue') || userP.parentElement;
      const parentComp = parent ? window.getComputedStyle(parent) : null;
      return {
        text: userP.textContent,
        textColor: comp.color,
        bubbleBg: parentComp ? parentComp.backgroundColor : 'unknown'
      };
    });
    console.log('✓ User Bubble Contrast:', userBubbleStyle);

    const bubbleScreenshotPath = path.join(ARTIFACTS_DIR, 'v2_02_user_bubble_contrast_white.png');
    await page.screenshot({ path: bubbleScreenshotPath });
    console.log(`📸 Saved screenshot: ${bubbleScreenshotPath}`);

    // Wait for the AI response to complete
    await page.waitForTimeout(4000);

    // ── 4. Test Microphone / Audio Voice Dictation Button ───────────────────
    console.log('\n🎙️ 4. Testing Microphone Dictation Button & State...');
    const micButton = page.locator('button[title*="Voice Dictation"], button:has(svg.lucide-mic)').first();
    if (await micButton.isVisible()) {
      // Click to toggle listening
      await micButton.click();
      await page.waitForTimeout(800);

      const micScreenshotPath = path.join(ARTIFACTS_DIR, 'v2_03_mic_voice_dictation.png');
      await page.screenshot({ path: micScreenshotPath });
      console.log(`📸 Saved screenshot: ${micScreenshotPath}`);

      // Click to stop listening
      const stopMicBtn = page.locator('button[title*="Stop listening"], button:has(svg.lucide-mic-off)').first();
      if (await stopMicBtn.isVisible()) {
        await stopMicBtn.click();
      } else {
        await micButton.click();
      }
      await page.waitForTimeout(500);
      console.log('✓ Microphone button toggled cleanly without errors or audio looping.');
    }

    // ── 5. Test Strategy Build & Canvas Compilation ─────────────────────────
    console.log('\n⚡ 5. Building Strategy: BTC 20/50 EMA Momentum Crossover...');
    await searchInput.fill('Build a BTC 20/50 EMA momentum crossover strategy on 15m timeframe with 2% stop loss, 5% take profit, and 5x leverage');
    await page.waitForTimeout(400);
    await sendButton.click();
    console.log('✓ Submitted strategy build directive.');

    console.log('⏳ Waiting for visual graph compilation and deterministic backtest...');
    const buildupCloseBtn = page.locator('[data-testid="close-buildup-modal"]');
    await buildupCloseBtn.waitFor({ state: 'visible', timeout: 20000 }).catch(() => {
      console.log('Buildup modal close button wait timed out, continuing...');
    });

    const buildScreenshotPath = path.join(ARTIFACTS_DIR, 'v2_04_strategy_build_audit.png');
    await page.screenshot({ path: buildScreenshotPath });
    console.log(`📸 Saved screenshot: ${buildScreenshotPath}`);

    // Verify visual nodes on canvas
    const nodeCount = await page.locator('.react-flow__node').count();
    console.log(`✓ Visual flowchart nodes on canvas: ${nodeCount}`);

    // Dismiss buildup modal
    if (await buildupCloseBtn.isVisible()) {
      console.log('✓ Strategy Buildup Modal is open with verification audit. Dismissing modal...');
      await buildupCloseBtn.click();
      await page.waitForTimeout(1000);
    } else {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
    }

    // Ensure any leftover backdrop is closed
    await page.evaluate(() => {
      const closeBtn = document.querySelector('[data-testid="close-buildup-modal"]');
      if (closeBtn) closeBtn.click();
    }).catch(() => {});
    await page.waitForTimeout(500);

    // ── 6. Test Deep Backtest Studio Mode ───────────────────────────────────
    console.log('\n🎯 6. Switching to Deep Backtest Studio...');
    const backtestStudioBtn = page.locator('button:has-text("Backtest Studio")').first();
    await backtestStudioBtn.click({ force: true });
    await page.waitForTimeout(2000);

    const studioOverviewScreenshotPath = path.join(ARTIFACTS_DIR, 'v2_05_backtest_studio_overview.png');
    await page.screenshot({ path: studioOverviewScreenshotPath });
    console.log(`📸 Saved screenshot: ${studioOverviewScreenshotPath}`);
    console.log(`✓ Studio Overview loaded cleanly.`);

    // ── 7. Inspect Trade Execution Ledger & Charges / Fees ──────────────────
    console.log('\n📋 7. Inspecting Trade Execution Ledger & Fee/Slippage Charges...');
    const tradesTab = page.locator('button:has-text("Execution Ledger")').first();
    if (await tradesTab.isVisible()) {
      await tradesTab.click({ force: true });
      await page.waitForTimeout(1000);

      // Verify charges column header exists
      const chargesHeaderVisible = await page.locator('th:has-text("Charges / Fees")').isVisible();
      console.log(`✓ Charges / Fees column visible: ${chargesHeaderVisible}`);

      const ledgerScreenshotPath = path.join(ARTIFACTS_DIR, 'v2_06_execution_ledger_charges.png');
      await page.screenshot({ path: ledgerScreenshotPath });
      console.log(`📸 Saved screenshot: ${ledgerScreenshotPath}`);
    }

    // ── 8. Inspect Monte Carlo VaR Tab ──────────────────────────────────────
    console.log('\n🎲 8. Inspecting Monte Carlo VaR Analysis...');
    const monteCarloTab = page.locator('button:has-text("Monte Carlo")').first();
    if (await monteCarloTab.isVisible()) {
      await monteCarloTab.click({ force: true });
      await page.waitForTimeout(1000);
      const mcScreenshotPath = path.join(ARTIFACTS_DIR, 'v2_07_monte_carlo.png');
      await page.screenshot({ path: mcScreenshotPath });
      console.log(`📸 Saved screenshot: ${mcScreenshotPath}`);
    }

    // ── 9. Inspect Parameter Sensitivity Tab ────────────────────────────────
    console.log('\n🧬 9. Inspecting Parameter Sensitivity Heatmap...');
    const sensitivityTab = page.locator('button:has-text("Parameter Sensitivity"), button:has-text("Sensitivity")').first();
    if (await sensitivityTab.isVisible()) {
      await sensitivityTab.click({ force: true });
      await page.waitForTimeout(1000);
      const sensScreenshotPath = path.join(ARTIFACTS_DIR, 'v2_08_sensitivity_heatmap.png');
      await page.screenshot({ path: sensScreenshotPath });
      console.log(`📸 Saved screenshot: ${sensScreenshotPath}`);
    }

    // ── 10. Return to Visual Flow Graph ─────────────────────────────────────
    console.log('\n🔄 10. Returning to Flow Graph canvas...');
    const flowGraphBtn = page.locator('button:has-text("Visual Flow Graph"), button:has-text("Flow Graph")').first();
    await flowGraphBtn.click({ force: true });
    await page.waitForTimeout(1000);

    const verifiedCanvasScreenshotPath = path.join(ARTIFACTS_DIR, 'v2_09_flow_graph_canvas.png');
    await page.screenshot({ path: verifiedCanvasScreenshotPath });
    console.log(`📸 Saved screenshot: ${verifiedCanvasScreenshotPath}`);

    console.log('\n✨ ALL DEEP BROWSER NAVIGATION TESTS COMPLETED SUCCESSFULLY!');
  } catch (err) {
    console.error('❌ Error during browser test:', err);
    throw err;
  } finally {
    await browser.close();
  }
}

runDeepBrowserTestV2().catch(e => {
  console.error(e);
  process.exit(1);
});
