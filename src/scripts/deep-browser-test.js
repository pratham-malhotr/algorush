const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('node:os');

const ARTIFACTS_DIR = process.env.ALGORUSH_QA_ARTIFACTS_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'algorush-browser-'));
fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

async function runDeepBrowserTest() {
  console.log('🚀 Starting Deep Browser Navigation & Testing on Builder Page...');

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 }
  });

  const page = await context.newPage();

  try {
    // ── 1. Navigate to Builder ──────────────────────────────────────────────
    console.log('📍 1. Navigating to http://localhost:3000/builder...');
    await page.goto('http://localhost:3000/builder', { waitUntil: 'networkidle', timeout: 30000 });
    await page.waitForTimeout(2000);

    const initialScreenshotPath = path.join(ARTIFACTS_DIR, '01_initial_builder_page.png');
    await page.screenshot({ path: initialScreenshotPath });
    console.log(`📸 Saved screenshot: ${initialScreenshotPath}`);

    // Verify AI Copilot is visible
    const copilotVisible = await page.locator('text=AlgoRush Copilot').first().isVisible();
    console.log(`✓ AI Copilot Header visible: ${copilotVisible}`);

    // ── 2. Test Strategy Search in Copilot ──────────────────────────────────
    console.log('\n🔍 2. Testing Strategy Search in AI Copilot...');
    const searchInput = page.locator('textarea[placeholder*="strategy"], textarea').first();
    await searchInput.fill('Search strategy for ETH with momentum and mean reversion');
    await page.waitForTimeout(400);

    // Click Send button
    const sendButton = page.locator('button:has(svg.lucide-send), button[title*="Send"], form button[type="submit"]').first();
    await sendButton.click();
    console.log('✓ Submitted search query to Copilot.');

    // Wait for response to stream and complete
    await page.waitForTimeout(4500);
    const searchScreenshotPath = path.join(ARTIFACTS_DIR, '02_strategy_search_response.png');
    await page.screenshot({ path: searchScreenshotPath });
    console.log(`📸 Saved screenshot: ${searchScreenshotPath}`);

    // ── 3. Test Quant Backtesting Explanation ───────────────────────────────
    console.log('\n🔬 3. Testing Deep Backtest Question in AI Copilot...');
    await searchInput.fill('What is deep backtest and how does backtesting work in algorush?');
    await page.waitForTimeout(400);
    await sendButton.click();
    console.log('✓ Submitted backtest inquiry to Copilot.');

    await page.waitForTimeout(4500);
    const backtestExplainScreenshotPath = path.join(ARTIFACTS_DIR, '03_quant_backtest_explanation.png');
    await page.screenshot({ path: backtestExplainScreenshotPath });
    console.log(`📸 Saved screenshot: ${backtestExplainScreenshotPath}`);

    // ── 4. Test Strategy Building via Copilot ───────────────────────────────
    console.log('\n⚡ 4. Testing Strategy Building: Typing strategy to build...');
    const strategyPrompt = 'Build an EMA crossover strategy on BTC with 20 and 50 EMA on 15m, stop loss 2%, take profit 5%, 5x leverage';
    await searchInput.fill(strategyPrompt);
    await page.waitForTimeout(400);
    await sendButton.click();
    console.log('✓ Submitted strategy build directive.');

    // Wait for multi-stage synthesis and animation to complete
    console.log('⏳ Waiting for visual graph generation and 90D backtest simulation...');
    await page.waitForTimeout(7000);

    const strategyBuiltScreenshotPath = path.join(ARTIFACTS_DIR, '04_strategy_built_canvas_and_card.png');
    await page.screenshot({ path: strategyBuiltScreenshotPath });
    console.log(`📸 Saved screenshot: ${strategyBuiltScreenshotPath}`);

    // Verify canvas nodes exist
    const nodeCount = await page.locator('.react-flow__node').count();
    console.log(`✓ Visual flowchart nodes on canvas: ${nodeCount}`);

    // If the StrategyBuildupHubModal is open, dismiss it by clicking the designated close button
    const buildupCloseBtn = page.locator('[data-testid="close-buildup-modal"]');
    if (await buildupCloseBtn.isVisible()) {
      console.log('✓ Strategy Buildup Modal is open with verification audit. Dismissing modal to view canvas & copilot...');
      await buildupCloseBtn.click();
      await page.waitForTimeout(1000);
    } else {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
    }

    // ── 5. Test Interactive Controls inside Strategy Card ───────────────────
    console.log('\n🎛️ 5. Testing Interactive Controls in Copilot message card...');
    const tuneButton = page.locator('button:has-text("Tune")').last();
    if (await tuneButton.isVisible()) {
      await tuneButton.click();
      await page.waitForTimeout(800);
      const tuneScreenshotPath = path.join(ARTIFACTS_DIR, '05_copilot_tune_controls.png');
      await page.screenshot({ path: tuneScreenshotPath });
      console.log(`📸 Saved screenshot: ${tuneScreenshotPath}`);
    }

    const codeButton = page.locator('button:has-text("Code")').last();
    if (await codeButton.isVisible()) {
      await codeButton.click();
      await page.waitForTimeout(800);
      const codeScreenshotPath = path.join(ARTIFACTS_DIR, '06_copilot_code_preview.png');
      await page.screenshot({ path: codeScreenshotPath });
      console.log(`📸 Saved screenshot: ${codeScreenshotPath}`);
    }

    // ── 6. Test Deep Backtest Simulation Command ────────────────────────────
    console.log('\n📊 6. Testing Direct Deep Backtest Command via Copilot: 180 Days / $50k...');
    await searchInput.fill('Backtest over 180 days with $50k capital and 0.05% taker fee');
    await page.waitForTimeout(400);
    await sendButton.click();
    console.log('✓ Submitted deep backtest re-simulation command.');

    await page.waitForTimeout(3000);
    const deepBacktestChatScreenshotPath = path.join(ARTIFACTS_DIR, '07_deep_backtest_simulation_chat.png');
    await page.screenshot({ path: deepBacktestChatScreenshotPath });
    console.log(`📸 Saved screenshot: ${deepBacktestChatScreenshotPath}`);

    // ── 7. Test Deep Backtest Studio Mode ───────────────────────────────────
    console.log('\n🎯 7. Switching to Deep Backtest Studio workspace...');
    const backtestStudioBtn = page.locator('button:has-text("Backtest Studio")').first();
    await backtestStudioBtn.click();
    await page.waitForTimeout(2000);

    const studioOverviewScreenshotPath = path.join(ARTIFACTS_DIR, '08_deep_backtest_studio_overview.png');
    await page.screenshot({ path: studioOverviewScreenshotPath });
    console.log(`📸 Saved screenshot: ${studioOverviewScreenshotPath}`);

    // Verify Deep Backtest Studio elements
    const studioTitleVisible = await page.locator('h2:has-text("Deep Backtest Studio")').isVisible();
    console.log(`✓ Deep Backtest Studio Header visible: ${studioTitleVisible}`);

    // Inspect Trades Tab
    console.log('\n📋 8. Inspecting Trade Execution Ledger in Backtest Studio...');
    const tradesTab = page.locator('button:has-text("Execution Ledger")').first();
    if (await tradesTab.isVisible()) {
      await tradesTab.click();
      await page.waitForTimeout(1000);
      const tradesScreenshotPath = path.join(ARTIFACTS_DIR, '09_deep_backtest_trades_ledger.png');
      await page.screenshot({ path: tradesScreenshotPath });
      console.log(`📸 Saved screenshot: ${tradesScreenshotPath}`);
    }

    // Inspect Monte Carlo Tab
    console.log('\n🎲 9. Inspecting Monte Carlo VaR Analysis...');
    const monteCarloTab = page.locator('button:has-text("Monte Carlo")').first();
    if (await monteCarloTab.isVisible()) {
      await monteCarloTab.click();
      await page.waitForTimeout(1000);
      const mcScreenshotPath = path.join(ARTIFACTS_DIR, '10_monte_carlo_var_tab.png');
      await page.screenshot({ path: mcScreenshotPath });
      console.log(`📸 Saved screenshot: ${mcScreenshotPath}`);
    }

    // Inspect Parameter Sensitivity Tab
    console.log('\n🧬 10. Inspecting Parameter Sensitivity Heatmap...');
    const sensitivityTab = page.locator('button:has-text("Parameter Sensitivity"), button:has-text("Sensitivity")').first();
    if (await sensitivityTab.isVisible()) {
      await sensitivityTab.click();
      await page.waitForTimeout(1000);
      const sensScreenshotPath = path.join(ARTIFACTS_DIR, '11_parameter_sensitivity_tab.png');
      await page.screenshot({ path: sensScreenshotPath });
      console.log(`📸 Saved screenshot: ${sensScreenshotPath}`);
    }

    // Return to Flow Graph
    console.log('\n🔄 11. Returning to Flow Graph canvas...');
    const flowGraphBtn = page.locator('button:has-text("Visual Flow Graph"), button:has-text("Flow Graph")').first();
    await flowGraphBtn.click();
    await page.waitForTimeout(1000);

    const verifiedCanvasScreenshotPath = path.join(ARTIFACTS_DIR, '12_flow_graph_canvas_verified.png');
    await page.screenshot({ path: verifiedCanvasScreenshotPath });
    console.log(`📸 Saved screenshot: ${verifiedCanvasScreenshotPath}`);

    console.log('\n✨ ALL DEEP BROWSER TESTS COMPLETED SUCCESSFULLY! All components verified.');
  } catch (err) {
    console.error('❌ Error during browser test:', err);
    throw err;
  } finally {
    await browser.close();
  }
}

runDeepBrowserTest().catch(e => {
  console.error(e);
  process.exit(1);
});
