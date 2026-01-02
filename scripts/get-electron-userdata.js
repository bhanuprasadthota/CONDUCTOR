const path = require('path');
const { _electron: electron } = require('playwright');
(async ()=>{
  const distMain = path.join(process.cwd(), 'dist', 'app', 'main', 'index.js');
  const args = require('fs').existsSync(distMain) ? [distMain] : [process.cwd()];
  const app = await electron.launch({ args, env: process.env });
  try {
    const userData = await app.evaluate(() => { const { app } = require('electron'); return app.getPath('userData'); });
    console.log('ELECTRON_USERDATA_PATH=' + userData);
    await app.close();
    process.exit(0);
  } catch (e) {
    console.error('ERR', e);
    try{ await app.close(); }catch(e){}
    process.exit(2);
  }
})();
