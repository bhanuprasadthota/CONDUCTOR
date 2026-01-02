import path from 'path';
import { promises as fsp } from 'fs';
import { app } from 'electron';

export type ToolContext = { webContents: Electron.WebContents };

export async function domCaptureTool(ctx: ToolContext) {
  const { webContents } = ctx;
  const logDir = path.join(app.getPath('userData'), 'logs');
  await fsp.mkdir(logDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const htmlPath = path.join(logDir, `dom-${ts}.html`);
  const imgPath = path.join(logDir, `screenshot-${ts}.png`);
  const snapshotPath = path.join(logDir, `dom-snapshot-${ts}.json`);

  let html = '';
  try {
    // @ts-ignore
    html = await webContents.executeJavaScript('document.documentElement.outerHTML', true);
  } catch (e) {
    html = `<!-- capture failed: ${String(e)} -->`;
  }
  await fsp.writeFile(htmlPath, html, { encoding: 'utf8' });

  let snapshot = null;
  try {
    const script = `(() => {
      const meta = { url: location.href, title: document.title, elements: [], forms: [] };
      function cssPath(el) {
        if (!(el instanceof Element)) return '';
        const parts = [];
        while (el && el.nodeType === Node.ELEMENT_NODE) {
          let selector = el.nodeName.toLowerCase();
          if (el.id) { selector += '#' + el.id; parts.unshift(selector); break; }
          else {
            let sib = el, nth = 1;
            while (sib = sib.previousElementSibling) { if (sib.nodeName.toLowerCase() === selector) nth++; }
            selector += ':nth-of-type(' + nth + ')';
          }
          parts.unshift(selector);
          el = el.parentElement;
        }
        return parts.join(' > ');
      }
      const candidates = Array.from(document.querySelectorAll('a, button, input[type=submit], input[type=button], [role=button], input, select, textarea'));
      meta.elements = candidates.slice(0,200).map(el => {
        const rect = (el.getBoundingClientRect && el.getBoundingClientRect()) || { x:0,y:0,width:0,height:0 };
        return { tag: el.tagName.toLowerCase(), text: (el.textContent||'').trim().slice(0,200), selector: cssPath(el), type: el.getAttribute && el.getAttribute('type') || null, name: el.getAttribute && el.getAttribute('name') || null, href: el.href || null, x: rect.x, y: rect.y };
      });
      Array.from(document.forms || []).slice(0,20).forEach(f => {
        const inputs = Array.from(f.querySelectorAll('input,select,textarea')).map(i => ({ name: i.name || i.id || '', type: i.type || i.tagName.toLowerCase(), selector: cssPath(i) }));
        meta.forms.push({ name: f.getAttribute('name') || f.getAttribute('id') || '', action: f.getAttribute('action') || '', method: f.getAttribute('method') || 'get', inputs });
      });
      return meta;
    })()`;
    // @ts-ignore
    snapshot = await webContents.executeJavaScript(script, true);
    await fsp.writeFile(snapshotPath, JSON.stringify(snapshot, null, 2), { encoding: 'utf8' });
  } catch (e) {
    snapshot = { error: String(e) };
  }

  try {
    const img = await webContents.capturePage();
    const buffer = img.toPNG();
    await fsp.writeFile(imgPath, buffer);
  } catch (e) {
    // ignore screenshot failures
  }

  return { success: true, htmlPath, imgPath, snapshotPath, snapshot };
}
