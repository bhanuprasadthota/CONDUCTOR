import 'dotenv/config';
import { app, BrowserWindow, BrowserView, session } from "electron";
import path from "path";

// During test runs, force Electron's userData into the workspace so logs
// and tool outputs are accessible from the repo. This keeps artifacts local.
try {
  const devUserData = path.join(process.cwd(), 'electron-user-data');
  app.setPath('userData', devUserData);
} catch (e) {
  // ignore if called too early in some contexts
}
import net from "net";
import { ipcMain } from "electron";
import fs from "fs";
import { promises as fsp } from "fs";
import { registerIpcHandlers } from "./ipc";
import { setMemory, getMemory, listMemory, deleteMemory } from "./memoryStore";
import { AutomationManager } from "./automation";
import { PlaywrightRunner } from "./playwright-runner";
import { planWithOpenAI } from "./llm";
import { Orchestrator } from './orchestrator';
import { tools } from './tools';
import { generatePlan, runAgentPrompt, validatePlan } from './agent';

let mainWindow: BrowserWindow | null = null;
let view: BrowserView | null = null;
let currentInset = 8; // default inset in pixels
let automationPaused = false;
let automationManager: AutomationManager | null = null;
let playwrightRunner: PlaywrightRunner | null = null;

// IPC handlers available immediately so renderer can query inset before createWindow completes
ipcMain.handle("browser:get-inset", async () => {
  return currentInset;
});

// early IPC: expose vision flag even before orchestrator is constructed
ipcMain.handle('orchestrator:get-vision', async () => {
  try {
    // default to false until orchestrator is ready
    return { success: true, enabled: false };
  } catch (e) { return { success: false, error: String(e) }; }
});

ipcMain.handle("browser:set-inset", async (_evt, inset: number) => {
  if (!mainWindow || !view) return { success: false, error: "not ready" };
  currentInset = Math.max(0, Math.floor(inset));
  const [newW, newH] = mainWindow.getContentSize();
  const newQuadW = Math.floor(newW / 2);
  const newQuadH = Math.floor(newH / 2);
  view.setBounds({ x: newQuadW + currentInset, y: currentInset, width: Math.max(0, newQuadW - currentInset * 2), height: Math.max(0, newQuadH - currentInset * 2) });
  return { success: true };
});

// simple automation control handlers
ipcMain.handle("automation:start", async () => {
  automationPaused = false;
  if (automationManager) automationManager.resume();
  if (mainWindow && mainWindow.webContents) mainWindow.webContents.send("automation:state", { paused: automationPaused });
  return { success: true };
});

ipcMain.handle("automation:stop", async () => {
  automationPaused = true;
  if (automationManager) automationManager.pause();
  if (mainWindow && mainWindow.webContents) mainWindow.webContents.send("automation:state", { paused: automationPaused });
  return { success: true };
});

ipcMain.handle("automation:get-state", async () => {
  return { paused: automationPaused };
});

// Logs persistence handlers
ipcMain.handle("logs:append", async (_evt, line: string) => {
  try {
    const logDir = path.join(app.getPath("userData"), "logs");
    await fsp.mkdir(logDir, { recursive: true });
    const name = new Date().toISOString().slice(0, 10);
    const file = path.join(logDir, `conductor-${name}.log`);
    const ts = new Date().toISOString();
    await fsp.appendFile(file, `${ts} - ${line}\n`, { encoding: "utf8" });
    return { success: true, path: file };
  } catch (err) {
    console.error("Failed to append log", err);
    return { success: false, error: String(err) };
  }

  
});

ipcMain.handle("logs:list", async () => {
  try {
    const logDir = path.join(app.getPath("userData"), "logs");
    const entries = await fsp.readdir(logDir).catch(() => []);
    return { success: true, files: entries };
  } catch (err) {
    return { success: false, error: String(err) };
  }
});

ipcMain.handle("logs:export", async () => {
  try {
    const logDir = path.join(app.getPath("userData"), "logs");
    const name = new Date().toISOString().slice(0, 10);
    const file = path.join(logDir, `conductor-${name}.log`);
    // ensure file exists
    await fsp.mkdir(logDir, { recursive: true });
    await fsp.writeFile(file, (await fsp.readFile(file).catch(() => Buffer.from(''))));
    return { success: true, path: file };
  } catch (err) {
    return { success: false, error: String(err) };
  }
});

ipcMain.handle("logs:clear", async () => {
  try {
    const logDir = path.join(app.getPath("userData"), "logs");
    const entries = await fsp.readdir(logDir).catch(() => []);
    await Promise.all(entries.map((f) => fsp.unlink(path.join(logDir, f)).catch(() => {})));
    return { success: true };
  } catch (err) {
    return { success: false, error: String(err) };
  }
});

// Session helpers: clear cookies/storage for a fresh run (non-destructive)
ipcMain.handle('session:clear-cookies', async () => {
  try {
    const s = session.defaultSession;
    // Clear only cookies and site data to avoid wiping app state
    await s.clearStorageData({ storages: ['cookies', 'localstorage', 'serviceworkers'] });
    return { success: true };
  } catch (e) {
    return { success: false, error: String(e) };
  }
});

// Memory IPC handlers (local on-disk store)
ipcMain.handle("memory:set", async (_evt, record: any) => {
  try {
    const res = await setMemory(record || {});
    return { success: true, record: res };
  } catch (err) {
    return { success: false, error: String(err) };
  }
});

ipcMain.handle("memory:get", async (_evt, id: string) => {
  try {
    const res = await getMemory(String(id));
    return { success: true, record: res };
  } catch (err) {
    return { success: false, error: String(err) };
  }
});

ipcMain.handle("memory:list", async () => {
  try {
    const res = await listMemory();
    return { success: true, records: res };
  } catch (err) {
    return { success: false, error: String(err) };
  }
});

ipcMain.handle("memory:delete", async (_evt, id: string) => {
  try {
    const ok = await deleteMemory(String(id));
    return { success: ok };
  } catch (err) {
    return { success: false, error: String(err) };
  }
});

// DOM capture tool: save DOM snapshot and screenshot of the embedded BrowserView
ipcMain.handle("tools:dom-capture", async () => {
  try {
    if (!view) return { success: false, error: "view not ready" };
    const logDir = path.join(app.getPath("userData"), "logs");
    await fsp.mkdir(logDir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const htmlPath = path.join(logDir, `dom-${ts}.html`);
    const imgPath = path.join(logDir, `screenshot-${ts}.png`);

    // capture page HTML
    let html = "";
    try {
      // get outerHTML safely
      // @ts-ignore
      html = await view.webContents.executeJavaScript('document.documentElement.outerHTML', true);
    } catch (e) {
      html = `<!-- failed to capture html: ${String(e)} -->`;
    }
    await fsp.writeFile(htmlPath, html, { encoding: "utf8" });

    // capture screenshot
    try {
      const img = await view.webContents.capturePage();
      const buffer = img.toPNG();
      await fsp.writeFile(imgPath, buffer);
    } catch (e) {
      // ignore screenshot failures
    }

    // persist to memory store (best-effort)
    try {
      await setMemory({
        title: `DOM Capture ${ts}`,
        text: `DOM snapshot and screenshot saved at ${htmlPath} ${imgPath}`,
        tags: ["dom-capture"],
        data: { htmlPath, imgPath },
      });
    } catch (e) {
      console.error('Failed to persist dom-capture to memory', e);
    }

    return { success: true, htmlPath, imgPath };
  } catch (err) {
    console.error("tools:dom-capture failed", err);
    return { success: false, error: String(err) };
  }
});

// DOM context extractor: return clickable elements with selector and bounding rects
ipcMain.handle("tools:extract-elements", async () => {
  try {
    if (!view) return { success: false, error: "view not ready" };
    const script = `(() => {
      function cssPath(el) {
        if (!(el instanceof Element)) return '';
        const parts = [];
        while (el && el.nodeType === Node.ELEMENT_NODE) {
          let selector = el.nodeName.toLowerCase();
          if (el.id) {
            selector += '#' + el.id;
            parts.unshift(selector);
            break;
          } else {
            let sib = el, nth = 1;
            while (sib = sib.previousElementSibling) {
              if (sib.nodeName.toLowerCase() === selector) nth++;
            }
            selector += ':nth-of-type(' + nth + ')';
          }
          parts.unshift(selector);
          el = el.parentElement;
        }
        return parts.join(' > ');
      }
      const candidates = Array.from(document.querySelectorAll('a, button, input[type="button"], input[type="submit"], [role="button"]'));
      const out = candidates.slice(0,200).map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          tag: el.tagName,
          text: (el.textContent || '').trim().slice(0,200),
          selector: cssPath(el),
          x: rect.x, y: rect.y, width: rect.width, height: rect.height
        };
      });
      return { found: out };
    })()`;

    // execute in the BrowserView
    // @ts-ignore
    const res = await view.webContents.executeJavaScript(script, true);
    // persist element extraction to memory (best-effort)
    try {
      const small = (res?.found || []).slice(0, 200);
      await setMemory({
        title: `Element extraction ${new Date().toISOString().replace(/[:.]/g, "-")}`,
        text: `Extracted ${small.length} elements from page`,
        tags: ["elements", "extract"],
        data: { count: small.length, sample: small.slice(0, 40) },
      });
    } catch (e) {
      console.error('Failed to persist extract-elements to memory', e);
    }

    return { success: true, elements: res?.found || [] };
  } catch (err) {
    console.error('tools:extract-elements failed', err);
    return { success: false, error: String(err) };
  }
});

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    webPreferences: {
      preload: path.join(__dirname, "../preload.js"),
      sandbox: true,
    },
  });
  try {
    const preloadPath = path.join(__dirname, "../preload.js");
    console.log('createWindow: resolved preload path ->', preloadPath);
    try { const exists = fs.existsSync(preloadPath); console.log('createWindow: preload exists?', exists); } catch (e) { console.log('createWindow: preload exists? check failed', String(e)); }
  } catch (e) { console.log('createWindow: preload path logging failed', String(e)); }

  view = new BrowserView({
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "browser-preload.js"),
    },
  });

  mainWindow.setBrowserView(view);

  // initial layout: divide window into 4 equal parts (2x2 grid)
  // place BrowserView in the top-right quadrant with a small inset so a border/margin is visible
  const [w, h] = mainWindow.getContentSize();
  const quadW = Math.floor(w / 2);
  const quadH = Math.floor(h / 2);
  const inset = currentInset; // pixels of margin around the embedded browser
  // top-right: x = right half start + inset, y = inset
  view.setBounds({ x: quadW + inset, y: inset, width: Math.max(0, quadW - inset * 2), height: Math.max(0, quadH - inset * 2) });
  view.setAutoResize({ width: true, height: true });

  // attempt to find a running Vite dev server on the typical port range
  const BASE_PORT = 5173;
  const MAX_TRIES = 13; // try 5173..5185
  function checkPort(h: string, p: number, timeout = 600) {
    return new Promise<boolean>((resolve) => {
      const sock = new net.Socket();
      let done = false;
      sock.setTimeout(timeout);
      sock.on("connect", () => {
        done = true;
        sock.destroy();
        resolve(true);
      });
      sock.on("timeout", () => {
        if (done) return;
        done = true;
        sock.destroy();
        resolve(false);
      });
      sock.on("error", () => {
        if (done) return;
        done = true;
        sock.destroy();
        resolve(false);
      });
      try {
        sock.connect(p, h);
      } catch (err) {
        resolve(false);
      }
    });
  }

  // quick HTTP probe to validate that the port serves our renderer index (not just any open socket)
  function probeHttpRoot(port: number, timeout = 800) {
    return new Promise<boolean>((resolve) => {
      try {
        const http = require('http');
        const opts = { host: '127.0.0.1', port, path: '/', method: 'GET', timeout };
        const req = http.request(opts, (res: any) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => { body += chunk; if (body.length > 2000) { req.destroy(); } });
          res.on('end', () => {
            const snippet = (body || '').toLowerCase().slice(0, 2000);
            // heuristics: look for vite HMR client, root div, or index.html markers
            const ok = snippet.includes('/@vite/client') || snippet.includes('<div id="root"') || snippet.includes('vite') || snippet.includes('index.html');
            resolve(Boolean(ok));
          });
        });
        req.on('error', () => resolve(false));
        req.on('timeout', () => { try { req.destroy(); } catch(e){}; resolve(false); });
        req.end();
      } catch (e) { resolve(false); }
    });
  }

  // Try scanning ports but allow a short retry window in case Vite hasn't bound yet.
  let loadedDev = false;
  const scanTimeoutMs = 5000;
  const start = Date.now();
  while (Date.now() - start < scanTimeoutMs && !loadedDev) {
    for (let i = 0; i < MAX_TRIES; i++) {
      const tryPort = BASE_PORT + i;
      // try both IPv4 and IPv6 localhost and hostname
      // eslint-disable-next-line no-await-in-loop
      const up4 = await checkPort("127.0.0.1", tryPort).catch(() => false);
      // eslint-disable-next-line no-await-in-loop
      const up6 = await checkPort("::1", tryPort).catch(() => false);
      if (up4 || up6) {
        // validate that the HTTP root looks like our renderer before loading into the window
        const looksLikeRenderer = await probeHttpRoot(tryPort).catch(() => false);
        if (!looksLikeRenderer) {
          // skip this open socket if it doesn't appear to serve our renderer index
          continue;
        }
        const url = `http://localhost:${tryPort}`;
        try {
          await mainWindow.loadURL(url);
          console.log(`Attempted to load dev URL: ${url}`);
          console.log('webContents url after load:', mainWindow.webContents.getURL());
          console.log('webContents isLoading:', mainWindow.webContents.isLoading());
          mainWindow.webContents.once('did-finish-load', async () => {
            console.log('did-finish-load fired for', mainWindow?.webContents.getURL());
            // give renderer a moment then try to read small HTML
            setTimeout(async () => {
              try {
                // @ts-ignore
                const snippet = await mainWindow?.webContents.executeJavaScript("(function(){return document.documentElement.innerHTML.slice(0,200)})()", true);
                console.log('Post-load HTML snippet:', String(snippet).slice(0,400));
                try {
                  const diag = await mainWindow?.webContents.executeJavaScript(`(function(){
                    const root = !!document.getElementById('root');
                    const scripts = Array.from(document.querySelectorAll('script')).map(s => ({ src: s.getAttribute('src') || s.src || null, type: s.type || null, inlineLen: (s.innerText || '').length }));
                    return { root, scripts, htmlLength: document.documentElement.outerHTML.length };
                  })()`, true);
                  console.log('Post-load diagnostics:', JSON.stringify(diag));
                  try {
                    const logDir = path.join(app.getPath('userData'), 'logs');
                    await fsp.mkdir(logDir, { recursive: true });
                    const file = path.join(logDir, `renderer-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
                    await fsp.appendFile(file, `${new Date().toISOString()} - POST_LOAD DIAGNOSTICS: ${JSON.stringify(diag)}\n`, { encoding: 'utf8' }).catch(() => {});
                    console.log('Wrote diagnostics to', file);
                  } catch (werr) {
                    console.log('Failed to write diagnostics file', String(werr));
                  }
                  // If the loaded page doesn't look like our Vite renderer, attempt
                  // to re-scan the port range and load the correct dev URL. This
                  // handles cases where Vite auto-shifted to another port (e.g.
                  // 5174) while our initial detection picked a stale open socket.
                  try {
                    const looksLikeRenderer = Boolean(diag && diag.root);
                    if (!looksLikeRenderer) {
                      console.warn('Loaded page does not appear to be renderer; re-scanning ports for Vite dev server');
                      for (let j = 0; j < MAX_TRIES; j++) {
                        const tryPort2 = BASE_PORT + j;
                        // eslint-disable-next-line no-await-in-loop
                        const ok2 = await probeHttpRoot(tryPort2).catch(() => false);
                        if (ok2) {
                          const newUrl = `http://localhost:${tryPort2}`;
                          const cur = mainWindow?.webContents.getURL() || '';
                          if (!cur.includes(String(tryPort2))) {
                            console.log(`Re-loading dev URL with detected port ${tryPort2}: ${newUrl}`);
                            try { await mainWindow?.loadURL(newUrl); } catch (e) { console.warn('Reload failed', e); }
                            break;
                          }
                        }
                      }
                    }
                  } catch (e) {
                    console.warn('Re-scan for dev server failed', String(e));
                  }
                } catch (e) {
                  console.log('Post-load diagnostics failed', String(e));
                }
              } catch (err) {
                console.log('Post-load snippet read failed', String(err));
              }
            }, 600);
            // If we're loading the Vite dev server, relax CSP to allow HMR during development
            try {
              await mainWindow?.webContents.executeJavaScript(`(function(){
                try {
                  const m = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
                  if (m) {
                    // allow eval and websocket/connect for HMR during dev
                    m.setAttribute('content', "default-src 'self' 'unsafe-eval' 'unsafe-inline'; script-src 'self' 'unsafe-eval' 'unsafe-inline'; connect-src ws: http: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; img-src 'self' data:;");
                    return { relaxed: true };
                  }
                  return { relaxed: false };
                } catch (e) { return { error: String(e) }; }
              })()`, true).then((r) => console.log('Dev CSP relaxation result:', JSON.stringify(r))).catch((e) => console.log('Dev CSP relaxation failed', String(e)));
            } catch (e) {
              console.log('Failed to attempt CSP relaxation', String(e));
            }
          });
          loadedDev = true;
          break;
        } catch (e) {
          // continue
        }
      }
    }
    if (!loadedDev) {
      // small delay before retrying
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  if (!loadedDev) {
    // show a helpful static page instead of the dynamic renderer index
    const msg = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Renderer not available</title></head><body style="font-family: sans-serif; padding: 40px;"><h2>Renderer not available</h2><p>The Vite dev server was not found on ports 5173–5185. Start the dev server with:</p><pre>npm run dev</pre><p>Or open the app after building the renderer assets.</p></body></html>`;
    await mainWindow.loadURL('data:text/html,' + encodeURIComponent(msg));
  }

  // diagnostic hooks: log when renderer DOM is ready and capture a small HTML snippet
  if (mainWindow && mainWindow.webContents) {
    mainWindow.webContents.on('dom-ready', async () => {
      try {
        const url = mainWindow?.webContents.getURL();
        console.log('Renderer DOM ready, URL=', url);
        const title = mainWindow?.webContents.getTitle();
        console.log('Renderer title=', title);
        // capture a short HTML snippet (best-effort)
        try {
          // @ts-ignore
          const snippet = await mainWindow?.webContents.executeJavaScript("(function(){return document.documentElement.innerHTML.slice(0,200)})()", true);
          console.log('Renderer HTML snippet:', String(snippet).slice(0,400));
        } catch (e) {
          console.log('Failed to read renderer HTML snippet', String(e));
        }
      } catch (e) {
        console.error('Error during dom-ready diagnostics', e);
      }
    });
  }

  // load a default page into the embedded view
  await view.webContents.loadURL("https://www.google.com");

  // when the embedded view finishes loading, attempt to autofill known personal info
  if (view && view.webContents) {
    view.webContents.on('did-finish-load', async () => {
      try {
        const rec = await getMemory('personal-info').catch(() => null);
        const data = (rec && rec.data && typeof rec.data === 'object') ? rec.data : {};
        const json = JSON.stringify(data || {});
        if (Object.keys(data || {}).length === 0) return;
        const script = `(function(){
          try {
            const data = ${json};
            const savedKeys = Object.keys(data||{}).map(k => ({ raw: k, lower: (k||'').toString().toLowerCase() }));
            function probeFor(el) {
              try {
                const parts = [];
                if (el.name) parts.push(el.name);
                if (el.id) parts.push(el.id);
                if (el.placeholder) parts.push(el.placeholder);
                if (el.getAttribute && el.getAttribute('aria-label')) parts.push(el.getAttribute('aria-label'));
                try {
                  const id = el.id;
                  if (id) {
                    const lab = document.querySelector("label[for='"+id+"']");
                    if (lab && lab.innerText) parts.unshift(lab.innerText.trim());
                  }
                  let p = el.parentElement;
                  while (p) { if (p.tagName && p.tagName.toLowerCase() === 'label' && p.innerText) { parts.unshift(p.innerText.trim()); break; } p = p.parentElement; }
                } catch (e) {}
                return parts.join(' ').toLowerCase();
              } catch (e) { return ''; }
            }

            const els = Array.from(document.querySelectorAll('input, textarea, select'));
            els.forEach((el) => {
              try {
                const t = (el.type || '').toLowerCase();
                if (!['text','email','tel','date','number','search','textarea'].includes(t) && el.tagName !== 'TEXTAREA') return;
                const probe = probeFor(el);
                if (!probe) return;
                // find a saved key that matches probe text (substring match both ways)
                for (let i=0;i<savedKeys.length;i++){
                  const k = savedKeys[i];
                  if (!k.lower) continue;
                  if (probe.includes(k.lower) || k.lower.includes(probe)) {
                    const v = data[k.raw];
                    if (v && v.length>0) {
                      el.focus(); el.value = v; el.dispatchEvent(new Event('input',{bubbles:true}));
                      break;
                    }
                  }
                }
              } catch (e) {}
            });
            return true;
          } catch (e) { return false; }
        })()`;
        // execute autofill script in BrowserView
        try {
          // Only run autofill when page appears to be a booking/reservation form to avoid filling newsletter/email fields
          const look = await (view as any).webContents.executeJavaScript(`(function(){try{const t=(document.body&&document.body.innerText||'').toLowerCase(); return /(book|reservation|check\-?in|room|arrival|rate|booking|reservations)/.test(t);}catch(e){return false;}})()`);
          if (look) {
            // @ts-ignore
            await (view as any).webContents.executeJavaScript(script, true);
            console.log('Autofill attempted with personal-info keys (page matched booking keywords)');
          } else {
            console.log('Autofill skipped (page did not match booking keywords)');
          }
        } catch (e) {
          console.log('Autofill execution failed', String(e));
        }
      } catch (e) {
        console.error('Autofill handler error', e);
      }
    });
  }

  // register IPC handlers and pass the view's webContents for control
  registerIpcHandlers(view.webContents);

  // expose tool list and tool-run over IPC (tools are safe and sandboxed to webContents)
  ipcMain.handle('tools:list', async () => {
    try {
      return { success: true, tools: Object.keys(tools) };
    } catch (e) { return { success: false, error: String(e) }; }
  });

  ipcMain.handle('tools:run', async (_evt, name: string) => {
    try {
      if (!view) return { success: false, error: 'view not ready' };
      // @ts-ignore
      const fn = (tools as any)[name];
      if (typeof fn !== 'function') return { success: false, error: 'unknown tool' };
      const out = await fn({ webContents: view.webContents });
      // persist result
      await setMemory({ title: `tool:${name}:${new Date().toISOString()}`, text: `Tool ${name} output`, tags: ['tool', name], data: out }).catch(() => {});
      return { success: true, out };
    } catch (e) { return { success: false, error: String(e) }; }
  });

  // orchestrator instance for this window
  let orchestrator: Orchestrator | null = null;
  if (view && view.webContents) orchestrator = new Orchestrator(view.webContents);

  // forward orchestrator events to renderer for UI updates
  if (orchestrator && mainWindow && mainWindow.webContents) {
    orchestrator.on('step:start', (d: any) => mainWindow!.webContents.send('orchestrator:step:start', d));
    orchestrator.on('step:done', (d: any) => mainWindow!.webContents.send('orchestrator:step:done', d));
    orchestrator.on('step:error', (d: any) => mainWindow!.webContents.send('orchestrator:step:error', d));
    orchestrator.on('step:exec', (d: any) => mainWindow!.webContents.send('orchestrator:step:exec', d));
    orchestrator.on('step:dom-failed', (d: any) => mainWindow!.webContents.send('orchestrator:step:dom-failed', d));
    orchestrator.on('tool:result', (d: any) => mainWindow!.webContents.send('orchestrator:tool:result', d));
    orchestrator.on('paused', (d: any) => {
      // mark automation paused and notify renderer so UI toggles to 'Start'
      automationPaused = true;
      try { if (automationManager) automationManager.pause(); } catch (e) {}
      try { mainWindow!.webContents.send('automation:state', { paused: automationPaused }); } catch (e) {}
      try { mainWindow!.webContents.send('automation:paused', d); } catch (e) {}
      try { mainWindow!.webContents.send('orchestrator:paused', d); } catch (e) {}
    });
      orchestrator.on('vision:attempt', (d: any) => mainWindow!.webContents.send('orchestrator:vision:attempt', d));
      orchestrator.on('vision:result', (d: any) => mainWindow!.webContents.send('orchestrator:vision:result', d));
      orchestrator.on('vision:clickAttempt', (d: any) => mainWindow!.webContents.send('orchestrator:vision:clickAttempt', d));
      orchestrator.on('vision:clickSuccess', (d: any) => mainWindow!.webContents.send('orchestrator:vision:clickSuccess', d));
      orchestrator.on('vision:enabled', (d: any) => mainWindow!.webContents.send('orchestrator:vision:enabled', d));
    orchestrator.on('plan:finished', () => mainWindow!.webContents.send('orchestrator:finished'));
  }

  // Re-register automation:start to also resume orchestrator if present.
  try { ipcMain.removeHandler && ipcMain.removeHandler('automation:start'); } catch (e) {}
  ipcMain.handle('automation:start', async () => {
    automationPaused = false;
    if (automationManager) try { automationManager.resume(); } catch (e) {}
    try { if (orchestrator) (orchestrator as any).emit('resume'); } catch (e) {}
    if (mainWindow && mainWindow.webContents) mainWindow.webContents.send('automation:state', { paused: automationPaused });
    return { success: true };
  });

  ipcMain.handle('orchestrator:run-plan', async (_evt, plan: any[], opts?: any) => {
    try {
      if (!orchestrator) return { success: false, error: 'not ready' };
      // persist requested plan
      await setMemory({ title: `plan:${new Date().toISOString()}`, text: 'User plan', tags: ['plan'], data: { plan } }).catch(() => {});
      orchestrator.runPlan(plan || [], { persist: true }).catch((e: any) => console.error('orchestrator runPlan failed', e));
      return { success: true };
    } catch (e) { return { success: false, error: String(e) }; }
  });

  ipcMain.handle('orchestrator:set-vision', async (_evt, enabled: boolean) => {
    try {
      if (!orchestrator) return { success: false, error: 'orchestrator not ready' };
      try { orchestrator.setVisionEnabled(Boolean(enabled)); } catch (e) { return { success: false, error: String(e) }; }
      return { success: true, enabled: Boolean(enabled) };
    } catch (e) { return { success: false, error: String(e) }; }
  });

  // Re-register the full orchestrator:get-vision handler here. If an early
  // placeholder handler was registered at startup to allow the renderer to
  // query vision availability before the orchestrator was constructed, remove
  // it first to avoid ipcMain.handle duplicate-registration errors.
  try {
    // remove existing placeholder handler if present
    // @ts-ignore
    ipcMain.removeHandler && ipcMain.removeHandler('orchestrator:get-vision');
  } catch (e) {
    // ignore - no prior handler or removal failed harmlessly
  }

  ipcMain.handle('orchestrator:get-vision', async () => {
    try {
      if (!orchestrator) return { success: false, error: 'orchestrator not ready' };
      // @ts-ignore
      return { success: true, enabled: Boolean(orchestrator._visionEnabled) };
    } catch (e) { return { success: false, error: String(e) }; }
  });

  // allow renderer to resume a paused orchestrator and optionally provide answers
  ipcMain.handle('orchestrator:resume', async (_evt, payload?: any) => {
    try {
      if (!orchestrator) return { success: false, error: 'orchestrator not ready' };
      try {
        orchestrator.emit('resume', payload);
        return { success: true };
      } catch (e) {
        return { success: false, error: String(e) };
      }
    } catch (e) { return { success: false, error: String(e) }; }
  });

  // Agent IPC: plan-only and plan-and-run
  ipcMain.handle('agent:plan', async (_evt, prompt: string) => {
    try {
      console.log('agent:plan invoked with prompt:', String(prompt || ''));
      const plan = await generatePlan(String(prompt || ''));
      try { console.log('agent:plan generated plan:', JSON.stringify(plan).slice(0, 1000)); } catch (e) { console.log('agent:plan generated plan (stringify failed)'); }
      const v = validatePlan(plan);
      if (!v.ok) {
        console.warn('agent:plan validation failed', v.error);
        try {
          const logDir = path.join(app.getPath('userData'), 'logs');
          await fsp.mkdir(logDir, { recursive: true });
          const file = path.join(logDir, `agent-plan-failed-${new Date().toISOString().replace(/[:.]/g,'-')}.json`);
          await fsp.writeFile(file, JSON.stringify({ prompt: String(prompt || ''), error: v.error, plan }, null, 2), { encoding: 'utf8' }).catch(() => {});
          console.log('Wrote agent plan failure diagnostics to', file);
          try {
            const projectLogs = path.join(process.cwd(), 'logs');
            await fsp.mkdir(projectLogs, { recursive: true });
            const projectFile = path.join(projectLogs, path.basename(file));
            await fsp.writeFile(projectFile, JSON.stringify({ prompt: String(prompt || ''), error: v.error, plan }, null, 2), { encoding: 'utf8' }).catch(() => {});
            console.log('Also wrote agent plan failure diagnostics to workspace', projectFile);
          } catch (e) {}
        } catch (e) {}
        return { success: false, error: v.error, plan };
      }
      // persist plan snippet for diagnostics
      try { await setMemory({ title: `agent-plan:${new Date().toISOString()}`, text: `Prompt: ${String(prompt || '').slice(0,200)}`, tags: ['agent','plan'], data: { plan } }).catch(() => {}); } catch (e) {}
      try {
        const logDir = path.join(app.getPath('userData'), 'logs');
        await fsp.mkdir(logDir, { recursive: true });
        const file = path.join(logDir, `agent-plan-${new Date().toISOString().replace(/[:.]/g,'-')}.json`);
        await fsp.writeFile(file, JSON.stringify({ prompt: String(prompt || ''), plan }, null, 2), { encoding: 'utf8' }).catch(() => {});
        console.log('Wrote agent plan diagnostics to', file);
        try {
          const projectLogs = path.join(process.cwd(), 'logs');
          await fsp.mkdir(projectLogs, { recursive: true });
          const projectFile = path.join(projectLogs, path.basename(file));
          await fsp.writeFile(projectFile, JSON.stringify({ prompt: String(prompt || ''), plan }, null, 2), { encoding: 'utf8' }).catch(() => {});
          console.log('Also wrote agent plan diagnostics to workspace', projectFile);
        } catch (e) {}
      } catch (e) {}
      return { success: true, plan };
    } catch (e) { console.error('agent:plan handler error', e); return { success: false, error: String(e) }; }
  });

  ipcMain.handle('agent:plan-and-run', async (_evt, prompt: string) => {
    try {
      console.log('agent:plan-and-run invoked with prompt:', String(prompt || ''));
      if (!orchestrator) {
        console.warn('agent:plan-and-run failed: orchestrator not ready');
        try {
          const logDir = path.join(app.getPath('userData'), 'logs');
          await fsp.mkdir(logDir, { recursive: true });
          const file = path.join(logDir, `agent-run-failed-no-orch-${new Date().toISOString().replace(/[:.]/g,'-')}.json`);
          await fsp.writeFile(file, JSON.stringify({ prompt: String(prompt || ''), error: 'orchestrator not ready' }, null, 2), { encoding: 'utf8' }).catch(() => {});
          try {
            const projectLogs = path.join(process.cwd(), 'logs');
            await fsp.mkdir(projectLogs, { recursive: true });
            const projectFile = path.join(projectLogs, path.basename(file));
            await fsp.writeFile(projectFile, JSON.stringify({ prompt: String(prompt || ''), error: 'orchestrator not ready' }, null, 2), { encoding: 'utf8' }).catch(() => {});
          } catch (e) {}
        } catch (e) {}
        return { success: false, error: 'orchestrator not ready' };
      }
      const res = await runAgentPrompt(String(prompt || ''), orchestrator);
      try { console.log('agent:plan-and-run result:', JSON.stringify(res).slice(0, 1000)); } catch (e) { console.log('agent:plan-and-run result stringify failed'); }
      try {
        const logDir = path.join(app.getPath('userData'), 'logs');
        await fsp.mkdir(logDir, { recursive: true });
        const file = path.join(logDir, `agent-run-${new Date().toISOString().replace(/[:.]/g,'-')}.json`);
        await fsp.writeFile(file, JSON.stringify({ prompt: String(prompt || ''), res }, null, 2), { encoding: 'utf8' }).catch(() => {});
        console.log('Wrote agent run diagnostics to', file);
        try {
          const projectLogs = path.join(process.cwd(), 'logs');
          await fsp.mkdir(projectLogs, { recursive: true });
          const projectFile = path.join(projectLogs, path.basename(file));
          await fsp.writeFile(projectFile, JSON.stringify({ prompt: String(prompt || ''), res }, null, 2), { encoding: 'utf8' }).catch(() => {});
          console.log('Also wrote agent run diagnostics to workspace', projectFile);
        } catch (e) {}
      } catch (e) {}
      try { await setMemory({ title: `agent-run:${new Date().toISOString()}`, text: `Prompt: ${String(prompt || '').slice(0,200)}`, tags: ['agent','run'], data: res }).catch(() => {}); } catch (e) {}
      return res;
    } catch (e) { console.error('agent:plan-and-run handler error', e); return { success: false, error: String(e) }; }
  });

  // listen for captured personal info coming from the BrowserView preload
  ipcMain.on('browser:personal-info', async (_evt, payload) => {
    try {
      const key = String(payload?.key || '').trim();
      const value = String(payload?.value || '');
      if (!key || !value) return;
      // merge into existing personal-info record
      try {
        const existing = await getMemory('personal-info').catch(() => null);
        const baseData = (existing && existing.data && typeof existing.data === 'object') ? existing.data : {};
        baseData[key] = value;
        await setMemory({ id: 'personal-info', title: 'Personal Info', text: '', data: baseData, tags: ['personal'] });
        // also notify renderer UI that personal info updated
        if (mainWindow && mainWindow.webContents) mainWindow.webContents.send('personal-info:updated', { key, value });
      } catch (e) {
        console.error('Failed to persist browser personal-info', e);
      }
    } catch (e) {}
  });

  // setup the automation manager for scripted flows
  automationManager = new AutomationManager(view.webContents, mainWindow.webContents, (s) => {
    if (typeof s?.paused === "boolean") {
      automationPaused = Boolean(s.paused);
      if (mainWindow && mainWindow.webContents) mainWindow.webContents.send("automation:state", { paused: automationPaused });
    }
  });

  // expose an IPC to run a script (array of steps)
  ipcMain.handle("automation:run-script", async (_evt, script) => {
    if (!automationManager) return { success: false, error: "not ready" };
    try {
      // start script but don't await here so IPC caller won't block
      automationManager.runScript(script).catch((e) => console.error(e));
      return { success: true };
    } catch (err) {
      return { success: false, error: String(err) };
    }
  });

  // LLM plan IPC (uses OPENAI_API_KEY from env)
  ipcMain.handle("llm:plan", async (_evt, prompt: string) => {
    try {
      const plan = await planWithOpenAI(String(prompt || ""));
      return { success: true, plan };
    } catch (err) {
      console.error("llm:plan failed", err);
      return { success: false, error: String(err) };
    }
  });

  ipcMain.handle("automation:stop-script", async () => {
    if (automationManager) automationManager.requestStop();
    return { success: true };
  });

  // Playwright runner handlers (runs externally, not inside BrowserView)
  playwrightRunner = new PlaywrightRunner();

  ipcMain.handle("automation:run-playwright", async (_evt, script) => {
    if (!playwrightRunner) return { success: false, error: "playwright not initialized" };
    try {
      playwrightRunner.runScript(script).catch((e) => console.error(e));
      return { success: true };
    } catch (err) {
      return { success: false, error: String(err) };
    }
  });

  ipcMain.handle("automation:stop-playwright", async () => {
    if (playwrightRunner) await playwrightRunner.stop();
    return { success: true };
  });

  // notify renderer that the embedded browser and IPC are ready
  if (mainWindow && mainWindow.webContents) {
    mainWindow.webContents.send("conductor:ready");
    // open DevTools only when explicitly enabled via env var
    try {
      if (process.env.ALLOW_OPEN_DEVTOOLS === 'true') {
        mainWindow.webContents.openDevTools({ mode: "detach" });
        // also open the BrowserView's devtools to inspect the embedded page
        view.webContents.openDevTools({ mode: "detach" });
      }
    } catch (err) {
      // ignore failures (may not be available in some environments)
    }
  }

  // forward renderer console messages and load failures to main stdout for easier debugging
  if (mainWindow && mainWindow.webContents) {
    mainWindow.webContents.on('console-message', (_e: any, level: number, message: string, line: number, sourceId: string) => {
      console.log(`Renderer console (${level}) ${sourceId}:${line} — ${message}`);
    });
    mainWindow.webContents.on('did-fail-load', (_e: any, errorCode: number, errorDescription: string, validatedURL: string) => {
      console.error(`Renderer failed to load ${validatedURL} (${errorCode}): ${errorDescription}`);
    });
    // listen to diagnostics forwarded from preload
    ipcMain.on('renderer:diagnostic', (_evt, payload) => {
      try {
        console.error('Renderer diagnostic:', payload);
      } catch (e) {}
    });
    mainWindow.webContents.on('render-process-gone', (_e: any, details: any) => {
      console.error('Renderer process gone:', details?.reason || details);
    });
  }



  mainWindow.on("resize", () => {
    if (!mainWindow || !view) return;
    const [newW, newH] = mainWindow.getContentSize();
    const newQuadW = Math.floor(newW / 2);
    const newQuadH = Math.floor(newH / 2);
    view.setBounds({ x: newQuadW + inset, y: inset, width: Math.max(0, newQuadW - inset * 2), height: Math.max(0, newQuadH - inset * 2) });
  });
}

app.whenReady().then(createWindow);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
