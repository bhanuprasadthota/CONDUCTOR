import { tools, ToolName } from './tools';
import { WebContents } from 'electron';
import { getMemory } from './memoryStore';

export function buildExecutorScript(payload: string) {
  return `(function(){try{const act=JSON.parse(${JSON.stringify(payload)});const sel=act.selector||null; function tryClick(el){ try{ el.click(); return {success:true}; }catch(e){ return {success:false,error:String(e)}; } }
    if(act.action==="click"){if(sel){
        try{ const el=document.querySelector(sel); if(el) return tryClick(el); }catch(e){}
        // fallback: attempt to interpret common attribute-contains selectors like [href*='foo'] (case-insensitive)
        try{
          const hrefMatch = String(sel).match(/href\*=["']([^"']+)["']/i);
          const token = hrefMatch ? hrefMatch[1] : null;
          if (token) {
            const anchors = Array.from(document.querySelectorAll('a'));
            for(const a of anchors){ try{ const h = a.getAttribute && a.getAttribute('href') || a.href || ''; if(h && h.toLowerCase().indexOf(token.toLowerCase()) !== -1) return tryClick(a); }catch(e){} }
          }
        }catch(e){}
        // fallback: search by visible text contains
        try{
          const txt = String(sel).replace(/[^\w\-\/\.]+/g,' ').trim();
          if (txt) {
            const candidates = Array.from(document.querySelectorAll('a,button,[role="button"]'));
            for (const c of candidates) {
              try { const t = (c.textContent||'').toLowerCase(); if (t && t.indexOf(txt.toLowerCase()) !== -1) return tryClick(c); } catch(e){}
            }
          }
        }catch(e){}
      }
      return {success:false,reason:"not-found"}; }
    if(act.action==="type"){ if(sel){
        try{ const el=document.querySelector(sel); if(el){ try{ if('value' in el) el.value=act.text||''; el.dispatchEvent && el.dispatchEvent(new Event("input",{bubbles:true})); }catch(e){} return {success:true}; } }catch(e){}
        // fallback: try to find input by placeholder or label text
        try{
          const token = String(sel).replace(/[^\w\-\/\.]+/g,' ').trim(); if(token){
            const inputs = Array.from(document.querySelectorAll('input,textarea'));
            for(const inp of inputs){ try{ const p = (inp.getAttribute && inp.getAttribute('placeholder')||'')+ ' ' + ((inp.id && (document.querySelector('label[for="'+inp.id+'"]') && document.querySelector('label[for="'+inp.id+'"]').innerText) )||''); if(p && p.toLowerCase().indexOf(token.toLowerCase())!==-1){ try{ if('value' in inp) inp.value=act.text||''; inp.dispatchEvent && inp.dispatchEvent(new Event('input',{bubbles:true})); }catch(e){} return {success:true}; } }catch(e){} }
          }
        }catch(e){}
      }
      return {success:false,reason:"not-found"}; }
    if(act.action==="navigate" && act.url){ try{ location.href=act.url; return {success:true}; }catch(e){} }
    return {success:false,reason:"unknown"};}catch(e){return {success:false,error:String(e)}}})()`;
}

export async function execAction(webContents: WebContents | null, action: any) {
  if (!action || !webContents) return { success: false, reason: 'invalid' };
  try {
    // helper: compute a simple djb2 hash of document.body.innerHTML in the page context
    async function computeBodyHash() {
      try {
        // @ts-ignore
        const h = await (webContents as any).executeJavaScript(`(function(){ try{ const s=document && document.body ? document.body.innerHTML : ''; let hash=5381; for(let i=0;i<s.length;i++){ hash=((hash<<5)+hash)+s.charCodeAt(i); hash = hash & 0xFFFFFFFF; } return String(hash); }catch(e){return null;} })()`, true).catch(()=>null);
        return h || null;
      } catch (e) { return null; }
    }
    if (action.action === 'navigate' && action.url) {
      const pre = await computeBodyHash().catch(()=>null);
      await webContents.loadURL(String(action.url));
      const post = await computeBodyHash().catch(()=>null);
      return { success: true, preHash: pre, postHash: post };
    }

    if ((action.action === 'click' || action.action === 'type') && action.selector) {
      // Verify selector exists before attempting execution to avoid blind failures
      try {
        // @ts-ignore
        const exists = await (webContents as any).executeJavaScript(`(function(){ try{ return !!document.querySelector(${JSON.stringify(action.selector)}); }catch(e){return false;} })()`, true).catch(() => false);
        if (!exists) {
          return { success: false, reason: 'selector-not-found', escalate: { action: 'tool', name: 'vision-omni', reason: 'Selector not found; need visual grounding', selector: action.selector } };
        }
      } catch (e) {
        // if the existence check errors, fall through to execution attempt
      }
      // For typing actions with free-form text, prefer the generic
      // `smart-search` tool rather than typing raw long/free text into the
      // page. This avoids sending unvetted content (including toxic text)
      // to arbitrary sites. Users can override via a runtime memory flag
      // (`allow-raw-typing`) stored in the memory store.
      if (action.action === 'type' && action.text) {
        try {
          const allowRec = await getMemory('allow-raw-typing').catch(()=>null);
          const allowRaw = allowRec && allowRec.data && allowRec.data.allow === true;
          const looksFreeForm = String(action.text).length > 40 || String(action.text).split(/\s+/).length > 6 || /\n/.test(String(action.text));
          if (!allowRaw && looksFreeForm) {
            const ss = (tools as any)['smart-search'];
            if (typeof ss === 'function') {
              const ssOut = await ss({ webContents: webContents as any }, { goalText: action.text }).catch(()=>({ success:false }));
              if (ssOut && ssOut.success) return { success: true, out: ssOut };
              return { success: false, reason: 'awaitHuman', out: { reason: 'smart-search-failed' } };
            }
          }
        } catch (e) {
          // on errors, fall back to direct typing below
        }
      }

      const pre = await computeBodyHash().catch(()=>null);
      const payload = JSON.stringify(action || {});
      const script = buildExecutorScript(payload);
      const out = await (webContents as any).executeJavaScript(script, true).catch(()=>({ success:false }));
      const post = await computeBodyHash().catch(()=>null);
      const result = out || { success: false };
      // attach hashes for verifier
      try { result.preHash = pre; result.postHash = post; } catch(e){}
      return result;
    }

    if (action.action === 'tool' && action.name) {
      const fn = (tools as any)[String(action.name) as ToolName];
      if (typeof fn === 'function') {
        try {
          const out = await fn({ webContents: webContents as any }, action || {});
          // If the tool itself reports success:false, propagate that as a failure
          if (out && typeof out === 'object' && out.success === false) {
            // If tool indicates we should await human (hard failure), return a specific reason
            if (out.awaitHuman || out.reason === 'too-many-failures') {
              return { success: false, reason: 'awaitHuman', out };
            }
            return { success: false, out };
          }
          // If tool explicitly requests awaitHuman
          if (out && typeof out === 'object' && out.awaitHuman) return { success: false, reason: 'awaitHuman', out };
          return { success: true, out };
        } catch(e) { return { success: false, error: String(e) }; }
      }
    }

    if (action.action === 'awaitHuman') {
      return { success: false, reason: 'awaitHuman' };
    }

    return { success: false, reason: 'unsupported' };
  } catch (e) { return { success: false, error: String(e) }; }
}
