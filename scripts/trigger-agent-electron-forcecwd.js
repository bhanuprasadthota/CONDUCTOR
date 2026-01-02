const path = require('path');
const fs = require('fs');
const { _electron: electron } = require('playwright');

(async () => {
  const outDir = path.join(process.cwd(), 'logs');
  try { fs.mkdirSync(outDir, { recursive: true }); } catch(e) {}
  const ts = new Date().toISOString().replace(/[:.]/g,'-');
  const logfile = path.join(outDir, `agent-electron-force-${ts}.log`);
  const url = 'apply for AI/ML jobs at tesla';
  let app = null;
  try {
    // Force launching Electron with cwd so it uses source code (not dist)
    app = await electron.launch({ args: [process.cwd()], env: process.env });
    const window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    let avail = false;
    for (let i = 0; i < 30; i++) {
      try {
        const has = await window.evaluate(() => { return typeof window.agent !== 'undefined' && typeof window.agent.planAndRun === 'function'; });
        if (has) { avail = true; break; }
      } catch (e) {}
      await new Promise(r => setTimeout(r, 500));
    }
    if (!avail) {
      const msg = 'window.agent.planAndRun not available in renderer';
      fs.writeFileSync(logfile, msg);
      console.error(msg);
      await app.close();
      process.exit(2);
    }
    // Clear cookies/site storage to ensure fresh session for the test
    try {
      await window.evaluate(async () => {
        try { if (window.session && typeof window.session.clearCookies === 'function') { await window.session.clearCookies(); } } catch (e) {}
      });
    } catch (e) {}

    let res = null;
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        res = await window.evaluate(async (p) => {
          try { return await window.agent.planAndRun(p); } catch (e) { return { success:false, error: String(e) }; }
        }, url);
        if (res && res.success) break;
        if (res && typeof res.error === 'string' && res.error.includes('No handler registered')) {
        } else {
          break;
        }
      } catch (e) {}
      await new Promise(r => setTimeout(r, 500));
    }
    fs.writeFileSync(logfile, JSON.stringify({ prompt: url, result: res }, null, 2));
    console.log('Wrote agent-electron log to', logfile);
    await new Promise(r => setTimeout(r, 10000));
    await app.close();
    process.exit(0);
  } catch (e) {
    try { fs.writeFileSync(logfile, String(e)); } catch (er) {}
    console.error('Failed:', e);
    if (app) try { await app.close(); } catch (er) {}
    process.exit(3);
  }
})();
