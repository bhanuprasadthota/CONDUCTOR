import { extractElementsTool } from './extractElements';
import { domCaptureTool } from './domCapture';

export type ToolContext = { webContents: Electron.WebContents };

export async function formGroundingTool(ctx: ToolContext, opts?: { goal?: string; snapshot?: any; formSelector?: string }) {
  const { webContents } = ctx;
  const goal = (opts && opts.goal) ? String(opts.goal) : '';
  const intent: any = { raw: goal };
  try {
    const now = new Date();
    const mTonight = /\btonight\b/i.test(goal);
    const mTomorrow = /\btomorrow\b/i.test(goal);
    const mToday = /\btoday\b/i.test(goal);
    const dateIsoAll = Array.from(goal.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)).map(m=>m[1]);
    if (mTonight) intent.checkin = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString().slice(0,10);
    if (mTomorrow) intent.checkin = new Date(now.getFullYear(), now.getMonth(), now.getDate()+1).toISOString().slice(0,10);
    if (mToday) intent.checkin = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString().slice(0,10);
    if (dateIsoAll.length >= 1) intent.checkin = dateIsoAll[0];
    if (dateIsoAll.length >= 2) intent.checkout = dateIsoAll[1];
    const nightsMatch = goal.match(/(\d+)\s+night/);
    const forDaysMatch = goal.match(/for\s+(\d+)\s+(?:days|nights)/i);
    if (nightsMatch && intent.checkin) {
      try { const d = new Date(intent.checkin); d.setDate(d.getDate() + Number(nightsMatch[1])); intent.checkout = d.toISOString().slice(0,10); } catch(e) {}
    }
    if (!intent.checkout && forDaysMatch && intent.checkin) {
      try { const d = new Date(intent.checkin); d.setDate(d.getDate() + Number(forDaysMatch[1])); intent.checkout = d.toISOString().slice(0,10); } catch(e) {}
    }
    const roomMatch = goal.match(/\b(king|queen|double|single|suite|studio)\b/i);
    if (roomMatch) intent.room = roomMatch[1];
    const guestsMatch = goal.match(/(\d+)\s*(?:guests|people|adults|kids|children)/i);
    if (guestsMatch) intent.guests = Number(guestsMatch[1]);
  } catch (e) {}

  let elems: any[] = [];
  if (opts && opts.snapshot && Array.isArray(opts.snapshot.forms) && opts.snapshot.forms.length > 0) {
    try {
      const collected: any[] = [];
      const requestedForm = opts.formSelector ? String(opts.formSelector) : null;
      for (const f of opts.snapshot.forms) {
        if (requestedForm) {
          const has = Array.isArray(f.inputs) && f.inputs.some((i:any)=> String(i.selector||'').startsWith(requestedForm));
          if (!has) continue;
        }
        if (Array.isArray(f.inputs)) {
          for (const i of f.inputs) {
            collected.push({ tag: (i.type && String(i.type).toLowerCase && String(i.type).toLowerCase() === 'textarea') ? 'textarea' : 'input', type: i.type || '', name: i.name || i.id || '', placeholder: '', aria: '', text: '', selector: i.selector || '' });
          }
        }
      }
      elems = collected;
    } catch (e) { elems = []; }
  }
  if (!elems || elems.length === 0) {
    const script = `(function(){
    function cssPath(el){ if(!(el instanceof Element)) return ''; const parts=[]; while(el && el.nodeType===1){ let sel=el.nodeName.toLowerCase(); if(el.id){ sel += '#'+el.id; parts.unshift(sel); break; } else { let sib=el, nth=1; while(sib = sib.previousElementSibling){ if(sib.nodeName.toLowerCase()===sel) nth++; } sel += ':nth-of-type('+nth+')'; } parts.unshift(sel); el=el.parentElement; } return parts.join(' > ');} 
    function isVisible(el){ try{ const r=el.getBoundingClientRect(); const s=window.getComputedStyle(el); return !!(r.width||r.height) && s && s.visibility!=='hidden' && s.display!=='none'; }catch(e){return false;} }
    const inputs = Array.from(document.querySelectorAll('input,select,textarea,div[role="combobox"],div[role="menu"]'));
    const results = [];
    for(const el of inputs){ try{ const tag=el.tagName.toLowerCase(); const type=el.getAttribute&&el.getAttribute('type')||''; const name=el.getAttribute&&(el.getAttribute('name')||el.getAttribute('id'))||''; const placeholder=el.getAttribute&&el.getAttribute('placeholder')||''; const aria=el.getAttribute&&el.getAttribute('aria-label')||''; const txt=(el.textContent||'').trim().slice(0,200); const selector=cssPath(el); const visible=isVisible(el); results.push({ tag, type, name, placeholder, aria, text: txt, selector, visible }); }catch(e){} }
    return results.slice(0,300);
  })()`;
    // @ts-ignore
    elems = await webContents.executeJavaScript(script, true).catch(() => []);
  }

  const fields: any[] = [];
  const dateCandidates: any[] = [];
  const loweredGoal = (goal || '').toLowerCase();
  for (const e of (elems || [])) {
    try {
      const ctx = ((e.name||'') + ' ' + (e.placeholder||'') + ' ' + (e.aria||'') + ' ' + (e.text||'')).toLowerCase();
      if (e.type === 'date' || /check-?in|check-?out|arrival|departure|date|dates|night/i.test(ctx)) {
        dateCandidates.push({ selector: e.selector, type: e.type || 'date', ctx });
        continue;
      }
      if (/guest|adult|person|people|occupancy|roomers|traveler/i.test(ctx) || /guests/i.test(loweredGoal)) {
        fields.push({ name: 'guests', selector: e.selector, type: 'number', confidence: 0.7, reason: 'guests-like' });
        continue;
      }
      if (e.tag === 'select' || /room|suite|king|queen|double|single/i.test(ctx)) {
        fields.push({ name: 'room', selector: e.selector, type: 'select', confidence: 0.7, reason: 'room-type-like' });
        continue;
      }
    } catch (err) {}
  }

  for (let i = 0; i < dateCandidates.length; i++) {
    const c = dateCandidates[i];
    let fname = 'date';
    const ctx = c.ctx || '';
    if (/check-?in|arrival/i.test(ctx) || i === 0) fname = 'checkin';
    if (/check-?out|departure/i.test(ctx) || i === 1) fname = 'checkout';
    if (dateCandidates.length === 1) fname = 'checkin';
    if (dateCandidates.length >= 2 && i === 1) fname = 'checkout';
    fields.push({ name: fname, selector: c.selector, type: c.type || 'date', confidence: 0.8, reason: 'date-like' });
  }

  const plan: any[] = [];
  try {
    const checkinField = fields.find(f => f.name === 'checkin');
    const checkoutField = fields.find(f => f.name === 'checkout');
    function nextDayIso(dstr:any){ try{ const d=new Date(dstr); d.setDate(d.getDate()+1); return d.toISOString().slice(0,10); }catch(e){return null;} }
    if (checkinField && intent.checkin) {
      const v = String(intent.checkin);
      if (checkinField.type === 'date' || checkinField.type === 'number') {
        plan.push({ action: 'type', selector: checkinField.selector, text: v, reason: 'fill-checkin' });
      } else {
        plan.push({ action: 'click', selector: checkinField.selector, reason: 'open-date-widget' });
        plan.push({ action: 'wait', ms: 300 });
        plan.push({ action: 'type', selector: checkinField.selector, text: v, reason: 'fill-checkin' });
      }
    }
    let checkoutValue = intent.checkout;
    if (!checkoutValue && intent.checkin) checkoutValue = nextDayIso(intent.checkin);
    if (checkoutField && checkoutValue) {
      const cv = String(checkoutValue);
      if (checkoutField.type === 'date' || checkoutField.type === 'number') {
        plan.push({ action: 'type', selector: checkoutField.selector, text: cv, reason: 'fill-checkout' });
      } else {
        plan.push({ action: 'click', selector: checkoutField.selector, reason: 'open-checkout-widget' });
        plan.push({ action: 'wait', ms: 300 });
        plan.push({ action: 'type', selector: checkoutField.selector, text: cv, reason: 'fill-checkout' });
      }
    }
    const roomField = fields.find(f => f.name === 'room');
    if (roomField && intent.room) {
      if (roomField.type === 'select') {
        plan.push({ action: 'click', selector: roomField.selector, reason: 'open-room-select' });
        plan.push({ action: 'wait', ms: 200 });
        plan.push({ action: 'type', selector: roomField.selector, text: String(intent.room), reason: 'choose-room' });
      } else {
        plan.push({ action: 'type', selector: roomField.selector, text: String(intent.room), reason: 'fill-room' });
      }
    }
    const guestsField = fields.find(f => f.name === 'guests');
    if (guestsField && intent.guests) {
      plan.push({ action: 'type', selector: guestsField.selector, text: String(intent.guests), reason: 'fill-guests' });
    }

    const searchBtnScript = `(function(){ const kws=['search','check availability','book','reserve','find','availability']; function cssPath(el){ if(!(el instanceof Element)) return ''; const parts=[]; while(el&&el.nodeType===1){ let sel=el.nodeName.toLowerCase(); if(el.id){ sel+='#'+el.id; parts.unshift(sel); break;} else { let sib=el,n=1; while(sib = sib.previousElementSibling){ if(sib.nodeName.toLowerCase()===sel) n++; } sel += ':nth-of-type('+n+')'; } parts.unshift(sel); el=el.parentElement;} return parts.join(' > ');} const btns=Array.from(document.querySelectorAll('button,input[type=submit],a')); for(const b of btns){ try{ const t=(b.innerText||b.value||'').toLowerCase().trim(); if(!t) continue; for(const k of kws){ if(t.includes(k)) return cssPath(b); } }catch(e){} } return null; })()`;
    // @ts-ignore
    const btnSel = await webContents.executeJavaScript(searchBtnScript, true).catch(() => null);
    if (btnSel) plan.push({ action: 'click', selector: btnSel, reason: 'submit-search-or-check' });
  } catch (e) {}

  let formSelector: string | null = null;
  try {
    if (opts && opts.snapshot && Array.isArray(opts.snapshot.forms) && opts.snapshot.forms.length > 0) {
      let best: any = null; let bestCount = 0;
      for (const f of opts.snapshot.forms) {
        const inputsArr = Array.isArray(f.inputs) ? f.inputs : [];
        const cnt = inputsArr.filter((i:any)=> fields.find((ff:any)=> String(ff.selector||'') === String(i.selector||''))).length;
        if (cnt > bestCount) { bestCount = cnt; best = f; }
      }
      if (best && bestCount > 0) {
        const firstInput = (best.inputs && best.inputs[0] && best.inputs[0].selector) ? best.inputs[0].selector : null;
        if (firstInput) {
          const parts = String(firstInput).split(' > ');
          for (let p = parts.length - 1; p >= 0; p--) {
            if (parts[p].startsWith('form') || parts[p].includes('#')) { formSelector = parts.slice(0, p+1).join(' > '); break; }
          }
        }
      }
    }
  } catch(e) { formSelector = null; }

  return { success: true, grounded: plan.length > 0 && fields.length > 0, intent, fields, plan, formSelector: formSelector || null, summary: { goal, countFields: fields.length } };
}
