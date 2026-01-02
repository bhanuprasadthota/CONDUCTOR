const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

(async function(){
  const outDir = path.join(process.cwd(), 'logs');
  try { fs.mkdirSync(outDir, { recursive: true }); } catch(e) {}
  const ts = new Date().toISOString().replace(/[:.]/g,'-');
  const screenshot = path.join(outDir, `tesla-smoke-${ts}.png`);
  const resultFile = path.join(outDir, `tesla-smoke-${ts}.json`);
  const url = 'https://www.tesla.com/careers';
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const log = { url, steps: [] };
  try {
    await page.goto(url, { timeout: 30000 });
    log.steps.push({ step: 'navigate', url, ok: true });

    // try the planned selector first
    const plannedSel = "a[href*='AI/ML']";
    const exists = await page.$(plannedSel);
    if (exists) {
      log.steps.push({ step: 'planned-selector-found', selector: plannedSel });
      await exists.click();
      log.steps.push({ step: 'click', selector: plannedSel, ok: true });
    } else {
      log.steps.push({ step: 'planned-selector-missing', selector: plannedSel });
      // fallback: find anchors/buttons with AI/ML related text
      const tokens = ['ai', 'ml', 'machine learning', 'data science', 'artificial intelligence', 'opportunities'];
      const candidates = await page.$$eval('a,button,[role="button"]', (nodes, tokens) => {
        return nodes.map(n => ({ text: (n.innerText||n.textContent||'').trim().slice(0,300), href: n.href||null })).filter(x => x.text).slice(0,200);
      }, tokens);
      // score candidates
      function scoreText(t){ const s = String(t||'').toLowerCase(); let sc=0; if(/apply|jobs|careers|positions|openings|opportunity/.test(s)) sc+=0.5; for(const tk of tokens) if(s.includes(tk)) sc+=1; return sc; }
      let best = null; for(const c of candidates){ const sc = scoreText(c.text); if(sc>0 && (!best || sc>best.score)) best = { ...c, score: sc }; }
      if (best) {
        log.steps.push({ step: 'vision-fallback-chosen', text: best.text, score: best.score, href: best.href||null });
        // attempt to click the anchor with matching text
        const clicked = await page.$$eval('a,button,[role="button"]', (nodes, bestText) => {
          for(const n of nodes){ try{ const t = (n.innerText||n.textContent||'').trim(); if(t && t.indexOf(bestText) !== -1){ n.click(); return { ok:true, tag: n.tagName }; } }catch(e){} }
          return { ok:false };
        }, best.text);
        log.steps.push({ step: 'click-vision', result: clicked });
      } else {
        log.steps.push({ step: 'no-vision-candidate' });
      }
    }

    await page.screenshot({ path: screenshot, fullPage: true }).catch(()=>{});
    log.screenshot = screenshot;
    log.ok = true;
  } catch (e) {
    log.ok = false;
    log.error = String(e);
  } finally {
    try { fs.writeFileSync(resultFile, JSON.stringify(log, null, 2)); } catch(e){}
    try { await browser.close(); } catch(e){}
    console.log('Smoke test result written to', resultFile);
    process.exit(log.ok?0:2);
  }
})();
