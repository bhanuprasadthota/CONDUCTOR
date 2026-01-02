import path from 'path';
import { promises as fsp } from 'fs';
import { app } from 'electron';

export type ToolContext = { webContents: Electron.WebContents };

// Minimal, safe stubs for main-process tools so the project can compile.

export async function domCaptureTool(ctx: ToolContext) {
  const { webContents } = ctx;
  const logDir = path.join(app.getPath('userData'), 'logs');
  await fsp.mkdir(logDir, { recursive: true }).catch(() => {});
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const htmlPath = path.join(logDir, `dom-${ts}.html`);
  let html = '';
  try {
    // @ts-ignore
    html = await webContents.executeJavaScript('document.documentElement.outerHTML', true);
  } catch (e) {
    html = `<!-- capture failed: ${String(e)} -->`;
  }
  await fsp.writeFile(htmlPath, String(html || ''), { encoding: 'utf8' }).catch(() => {});
  return { success: true, htmlPath };
}

export async function extractElementsTool(ctx: ToolContext) {
  const { webContents } = ctx;
  const script = `(() => {
    try {
      const els = Array.from(document.querySelectorAll('a,button,input,textarea,select'));
      return els.slice(0,200).map(e => {
        try {
          const r = e.getBoundingClientRect();
          return { tag: e.tagName, text: (e.textContent||'').trim().slice(0,200), selector: '', x: r.x, y: r.y, width: r.width, height: r.height };
        } catch (err) { return null; }
      }).filter(Boolean);
    } catch (e) { return []; }
  })()`;
  // @ts-ignore
  const res = await webContents.executeJavaScript(script, true).catch(() => []);
  return { success: true, elements: Array.isArray(res) ? res : [] };
}

export async function extractJobsTool(ctx: ToolContext) {
  const { webContents } = ctx;
  const script = `(() => {
    try {
      const out = [];
      Array.from(document.querySelectorAll('a[href]')).forEach(a => {
        try {
          const href = a.href || '';
          const text = (a.textContent||href).trim().slice(0,300);
          if (/jobs|careers|openings|positions/i.test(href + ' ' + text)) out.push({ title: text, href });
        } catch (e) {}
      });
      return out.slice(0, 50);
    } catch (e) { return []; }
  })()`;
  // @ts-ignore
  const res = await webContents.executeJavaScript(script, true).catch(() => []);
  return { success: true, jobs: Array.isArray(res) ? res : [] };
}

export async function goalDecisionTool(_ctx: ToolContext, _opts?: any) {
  return { action: 'awaitHuman', reason: 'goal-decision-stub' };
}

export async function interactionGroundingTool(_ctx: ToolContext, _opts?: any) {
  return { success: true, grounded: false, plan: [], followup: null };
}

export async function semanticInteractionTool(_ctx: ToolContext, _opts?: any) {
  return { success: false, reason: 'semantic-interaction-stub' };
}

export async function visionOmniTool(_ctx: ToolContext, _opts?: any) {
  return { targets: [] };
}

export async function visionClickTool(_ctx: ToolContext, _opts?: any) {
  return { success: false, reason: 'vision-click-stub' };
}

// Generic, non-hardcoded smart search tool.
// Derives a short search query from the provided `goalText` and tries
// a set of common input heuristics to enter the text and trigger results.
export async function smartSearchTool(ctx: ToolContext, opts?: { goalText?: string, timeoutMs?: number }) {
  const { webContents } = ctx;
  const goal = (opts && opts.goalText) ? String(opts.goalText) : '';
  const timeoutMs = (opts && typeof opts.timeoutMs === 'number') ? opts.timeoutMs : 5000;

  // Execute a DOM-focused script that is purely heuristic-based and not
  // specific to any single site. It returns { success, attemptedQuery, reason }.
  const script = `(function(goal, timeoutMs){
    try {
      const stopwords = new Set(['for','apply','apply for','jobs','job','positions','position','openings','at','in','the','a','an','to','on','site']);
      function deriveQuery(text){
        if(!text) return '';
        const cleaned = text.toLowerCase().replace(/[\"'.,;:()]/g,' ');
        const parts = cleaned.split(/\s+/).filter(Boolean).filter(w=>!stopwords.has(w));
        if(parts.length === 0) return cleaned.trim().slice(0,80);
        return parts.slice(0,6).join(' ').slice(0,80);
      }
      function visible(el){
        if(!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 8 && rect.height > 8 && window.getComputedStyle(el).visibility !== 'hidden' && window.getComputedStyle(el).display !== 'none';
      }
      const q = deriveQuery(goal) || '';
      const candidateSelectors = [
        'input[type=search]',
        "input[aria-label*='search']",
        "input[placeholder*='search']",
        "input[placeholder*='job']",
        "input[name*='search']",
        "input[name*='query']",
        'input[type=text]',
        'input'
      ];
      const tried = [];
      function dispatchInputEvents(el, value){
        try{
          el.focus && el.focus();
          el.value = value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }catch(e){return false;}
      }

      // Prefer inputs that have placeholders/aria-labels hinting at search/job
      const ranked = [];
      candidateSelectors.forEach(sel => {
        Array.from(document.querySelectorAll(sel)).forEach(el=>{
          if(!visible(el)) return;
          let score = 0;
          const attr = ((el.getAttribute('placeholder')||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.name||'') + ' ' + (el.className||'')).toLowerCase();
          if(/search|job|position|role|title/.test(attr)) score += 3;
          if(el.tagName && el.tagName.toLowerCase() === 'input') score += 1;
          ranked.push({el,score});
        });
      });
      ranked.sort((a,b)=>b.score-a.score);

      const now = Date.now();
      for(let r of ranked){
        try{
          const el = r.el;
          const value = q || '';
          tried.push({ selector: el.tagName + (el.name?('#'+el.name):'') , score: r.score });
          const ok = dispatchInputEvents(el, value);
          if(!ok) continue;
          // wait briefly for dynamic results
          const deadline = Date.now() + Math.max(300, Math.min(timeoutMs, 2000));
          function foundResultCandidates(){
            // heuristics for actionables: list items, job cards, links with job text
            return document.querySelectorAll('[role=listitem], [data-testid*=job], a[href*="/jobs"], a[href*="/careers"], .card, .job').length > 0;
          }
          return new Promise(resolve=>{
            const iv = setInterval(()=>{
              if(foundResultCandidates()){ clearInterval(iv); resolve({ success:true, attemptedQuery: value, tried }); }
              else if(Date.now() > deadline){ clearInterval(iv); resolve({ success:true, attemptedQuery: value, tried }); }
            }, 150);
          });
        }catch(e){ }
      }

      // fallback: try focusing first visible input and set value
      const allInputs = Array.from(document.querySelectorAll('input,textarea')).filter(visible);
      if(allInputs.length){
        const el = allInputs[0];
        const value = q || '';
        dispatchInputEvents(el, value);
        return { success:true, attemptedQuery: value, tried };
      }
      return { success:false, reason:'no-input-found', tried };
    }catch(e){ return { success:false, reason: String(e) }; }
  })(${JSON.stringify(goal)}, ${Number(timeoutMs)});`;

  try {
    // @ts-ignore
    const res = await webContents.executeJavaScript(script, true).catch(() => ({ success:false, reason: 'execution-failed' }));
    return Object.assign({ success: !!(res && res.success) }, res || {});
  } catch (e) {
    return { success: false, reason: String(e) };
  }
}
export const tools: Record<string, any> = {
  'dom-capture': domCaptureTool,
  'extract-elements': extractElementsTool,
  'extract-jobs': extractJobsTool,
  'goal-decision': goalDecisionTool,
  'interaction-grounding': interactionGroundingTool,
  'semantic-interaction': semanticInteractionTool,
  'vision-omni': visionOmniTool,
  'vision-click': visionClickTool,
  'smart-search': smartSearchTool,
};

export type ToolName = keyof typeof tools;
