const path = require('path');
const fs = require('fs');
const { _electron: electron } = require('playwright');

(async () => {
  const outDir = path.join(process.cwd(), 'logs');
  try { fs.mkdirSync(outDir, { recursive: true }); } catch(e) {}
  const ts = new Date().toISOString().replace(/[:.]/g,'-');
  const logfile = path.join(outDir, `agent-electron-${ts}.log`);
  const url = 'apply for AI/ML jobs at tesla';
  let app = null;
  try {
    // Launch Electron pointing explicitly at the compiled dist entry so main's
    // IPC handlers (including 'agent:plan-and-run') are registered from the
    // compiled code path. Fall back to cwd if dist entry is missing.
    const distMain = path.join(process.cwd(), 'dist', 'app', 'main', 'index.js');
    const launchArgs = fs.existsSync(distMain) ? [distMain] : [process.cwd()];
    app = await electron.launch({ args: launchArgs, env: process.env });
    const window = await app.firstWindow();
    // wait for renderer to be ready and for preload to expose window.agent
    await window.waitForLoadState('domcontentloaded');
    // poll for window.agent availability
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
    // invoke planAndRun, retry if main hasn't registered handler yet
    let res = null;
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        res = await window.evaluate(async (p) => {
          try { return await window.agent.planAndRun(p); } catch (e) { return { success:false, error: String(e) }; }
        }, url);
        if (res && res.success) break;
        // If IPC reported no handler, keep retrying until timeout
        if (res && typeof res.error === 'string' && res.error.includes('No handler registered')) {
          // continue retrying
        } else {
          // other errors likely mean call reached main — stop retrying
          break;
        }
      } catch (e) {
        // swallow and retry
      }
      await new Promise(r => setTimeout(r, 500));
    }
    fs.writeFileSync(logfile, JSON.stringify({ prompt: url, result: res }, null, 2));
    console.log('Wrote agent-electron log to', logfile);
    // wait to allow orchestrator to execute the plan and log vision/decision/execution events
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
