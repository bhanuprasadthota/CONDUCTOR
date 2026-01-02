import { planWithOpenAI, resolveTargetWithOpenAI } from './llm';
import { analyzeDomForGoal } from './domAnalyzer';
import { Orchestrator, Step } from './orchestrator';
import { WebContents } from 'electron';
import { getMemory, deleteMemory, setMemory } from './memoryStore';
import * as fs from 'fs';
import * as path from 'path';

function logToFile(filename: string, text: string) {
  try {
    const dir = path.join(process.cwd(), 'logs');
    if (!fs.existsSync(dir)) try { fs.mkdirSync(dir, { recursive: true }); } catch(e) {}
    const p = path.join(dir, filename);
    fs.appendFileSync(p, String(text));
  } catch (e) { /* swallow */ }
}

type LcModel = any;

async function tryLangChainCall(prompt: string): Promise<any[] | null> {
  // Try multiple possible LangChain require/import paths to be resilient across versions.
  const tryPaths = [
    'langchain/chat_models/openai',
    'langchain/dist/chat_models/openai',
    'langchain',
  ];
  for (const p of tryPaths) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mod = require(p);
      // attempt to extract ChatOpenAI and message classes
      const ChatOpenAI = mod?.ChatOpenAI || (mod?.default && mod.default.ChatOpenAI) || null;
      let HumanMessage: any = null;
      let SystemMessage: any = null;
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const schema = require('langchain/schema');
        HumanMessage = schema?.HumanMessage || (schema?.default && schema.default.HumanMessage) || null;
        SystemMessage = schema?.SystemMessage || (schema?.default && schema.default.SystemMessage) || null;
      } catch (es) {
        // schema import failed; we'll try to call model with plain strings if necessary
      }

      if (!ChatOpenAI) {
        // try to find a chat model export on the module root
        if (mod && typeof mod === 'function') {
          // unlikely
        }
        continue;
      }

      const model = new ChatOpenAI({ modelName: process.env.OPENAI_MODEL || 'gpt-3.5-turbo', temperature: 0.2, openAIApiKey: process.env.OPENAI_API_KEY });
      const sys = SystemMessage ? new SystemMessage("You are an assistant that converts a user goal into a JSON array of browser automation steps. Respond with JSON only.") : "SYSTEM: Convert goal to JSON steps";
      const user = HumanMessage ? new HumanMessage(`Convert the following goal into a sequence of steps: ${prompt}`) : `Convert the following goal into a sequence of steps: ${prompt}`;

      // helper: try to extract a string from various LangChain response shapes
      function extractText(obj: any, depth = 0): string | null {
        if (obj == null) return null;
        if (typeof obj === 'string') return obj;
        if (typeof obj === 'number' || typeof obj === 'boolean') return String(obj);
        // Common LangChain shapes:
        // - { generations: [ [ { text } ] ] }
        // - { generations: [ { text } ] }
        // - { text: '...' } or { message: { content: '...' } }
        if (typeof obj === 'object' && depth < 6) {
          // direct common fields
          if (typeof obj.text === 'string') return obj.text;
          if (obj.message && typeof obj.message === 'object' && typeof obj.message.content === 'string') return obj.message.content;
          if (typeof obj.content === 'string') return obj.content;

          // generations arrays (flatten one or two levels)
          const gens = obj.generations || obj.generation || obj.outputs || obj.output;
          if (Array.isArray(gens)) {
            // flatten up to two levels
            for (const g of gens) {
              if (!g) continue;
              // g may be an array itself
              if (Array.isArray(g)) {
                for (const gg of g) {
                  const t = extractText(gg, depth + 1);
                  if (t) return t;
                }
              } else {
                const t = extractText(g, depth + 1);
                if (t) return t;
              }
            }
          }

          // common nested fields to try
          const keys = ['response','result','output_text','output', 'data'];
          for (const k of keys) {
            if (obj[k]) {
              const s = extractText(obj[k], depth + 1);
              if (s) return s;
            }
          }

          // fallback: iterate object values
          for (const k of Object.keys(obj)) {
            try {
              const s = extractText(obj[k], depth + 1);
              if (s) return s;
            } catch (e) { continue; }
          }
        }
        if (Array.isArray(obj)) {
          for (const it of obj) {
            const s = extractText(it, depth + 1);
            if (s) return s;
          }
          return null;
        }
        return null;
      }

      if (typeof model.call === 'function') {
        console.log('tryLangChainCall: invoking LangChain ChatOpenAI.call from', p);
        const res = await model.call([sys, user]);
        let content = extractText(res) || (res && res.toString && res.toString()) || null;
        if (!content && typeof res === 'object') {
          try { content = JSON.stringify(res); } catch (e) { content = String(res); }
        }
        content = String(content || '');
        // try code fence JSON first
        const codeFence = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
        let candidate = null;
        if (codeFence && codeFence[1]) candidate = codeFence[1].trim();
        // otherwise extract the first[...]...last] block
        if (!candidate) {
          const first = content.indexOf('[');
          const last = content.lastIndexOf(']');
          if (first !== -1 && last !== -1 && last > first) candidate = content.slice(first, last + 1);
        }
        // as a final fallback, try to find a JSON object array-like substring with braces
        if (!candidate) {
          const objFence = content.match(/\{[\s\S]*\}/m);
          if (objFence) candidate = objFence[0];
        }
        if (!candidate) candidate = content;
        try { return JSON.parse(candidate); } catch (pe) {
          try {
            const util = require('util');
            console.warn('tryLangChainCall: JSON parse failed', String(pe));
            const inspected = util.inspect(res, { depth: 4, colors: false, maxArrayLength: 200 });
            console.warn('tryLangChainCall: langchain response inspect:', inspected);
            console.warn('tryLangChainCall: extracted content preview:', candidate.slice(0, 2000));
            // attempt to persist a debug dump to logs for offline analysis
            try {
              const fs = require('fs');
              const path = require('path');
              const os = require('os');
              const ts = (new Date()).toISOString().replace(/[:.]/g, '-');
              const logsDir = path.join(os.homedir(), 'Library', 'Application Support', 'conductor', 'logs');
              try { fs.mkdirSync(logsDir, { recursive: true }); } catch (e) {}
              const dumpPath = path.join(logsDir, `langchain-debug-${ts}.log`);
              const dumpObj: any = { prompt: prompt, parsedCandidate: candidate, inspected: inspected, timestamp: new Date().toISOString() };
              try { fs.writeFileSync(dumpPath, JSON.stringify(dumpObj, null, 2), { encoding: 'utf8' }); }
              catch (wf) { try { fs.writeFileSync(dumpPath + '.txt', inspected, { encoding: 'utf8' }); } catch (e) {} }
              console.warn('tryLangChainCall: wrote debug dump to', dumpPath);
            } catch (wf) { console.warn('tryLangChainCall: failed to write debug dump', String(wf)); }
          } catch (ie) {}
          return null;
        }
      }
      if (typeof model.generate === 'function') {
        console.log('tryLangChainCall: invoking LangChain ChatOpenAI.generate from', p);
        const out = await model.generate([ [sys, user] ]);
        // try to extract text similarly
        let content = extractText(out) || (out && out.toString && out.toString()) || '';
        if (!content && typeof out === 'object') {
          try { content = JSON.stringify(out); } catch (e) { content = String(out); }
        }
        content = String(content || '');
        const codeFence = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
        let candidate = null;
        if (codeFence && codeFence[1]) candidate = codeFence[1].trim();
        if (!candidate) {
          const first = content.indexOf('[');
          const last = content.lastIndexOf(']');
          if (first !== -1 && last !== -1 && last > first) candidate = content.slice(first, last + 1);
        }
        if (!candidate) {
          const objFence = content.match(/\{[\s\S]*\}/m);
          if (objFence) candidate = objFence[0];
        }
        if (!candidate) candidate = content;
        try { return JSON.parse(candidate); } catch (pe) {
          try {
            const util = require('util');
            console.warn('tryLangChainCall: JSON parse failed', String(pe));
            console.warn('tryLangChainCall: langchain generate output inspect:', util.inspect(out, { depth: 4, colors: false, maxArrayLength: 50 }));
            console.warn('tryLangChainCall: extracted content preview:', candidate.slice(0, 2000));
          } catch (ie) {}
          return null;
        }
      }
    } catch (e) {
      console.warn('tryLangChainCall: require path failed', p, String(e));
      continue;
    }
  }
  console.warn('tryLangChainCall failed or langchain not available');
  return null;
}

function normalizePlan(raw: any): any[] {
  if (!Array.isArray(raw)) return [];
  const out: any[] = [];
  for (const item of raw) {
    try {
      if (!item) continue;
      if (typeof item === 'string') {
        // treat string as navigate/url or search term
        let s = item.trim();
        const m = s.match(/https?:\/\/[^\s)]+/i);
        const url = m ? m[0] : (s.match(/([\w.-]+\.[a-z]{2,6})/) ? ('https://' + s) : s);
        out.push({ action: 'navigate', url });
        continue;
      }
      if (typeof item === 'object') {
        // already in { action: '...', ... } form
        if (typeof item.action === 'string') { out.push(item); continue; }
        // Accept common LLM shapes: { selector: '...', text: '...' } => type
        if (item.selector && typeof item.selector === 'string' && typeof item.text === 'string') {
          out.push({ action: 'type', selector: item.selector, text: item.text });
          continue;
        }
        // Accept { selector: '...', click: true } or { click: { selector } }
        if (!item.action && item.selector && (item.click === true || item.click === 'true')) {
          out.push({ action: 'click', selector: item.selector });
          continue;
        }
        // handle { navigate: 'url' } or { navigate: { url } }
        if (item.navigate) {
          const url = (typeof item.navigate === 'string') ? item.navigate : (item.navigate.url || String(item.navigate));
          out.push({ action: 'navigate', url });
          continue;
        }
        if (item.url && !item.action) {
          out.push({ action: 'navigate', url: String(item.url) });
          continue;
        }
        if (item.click) {
          const sel = typeof item.click === 'string' ? item.click : (item.click.selector || '');
          out.push({ action: 'click', selector: sel });
          continue;
        }
        if (item.type) {
          // could be { type: { selector, text } } or { selector, text } or { type: "selector", text: "..." }
          if (typeof item.type === 'string') {
            const t = item.type.trim();
            // if type string looks like a selector (contains [ or # or . or input|textarea), treat as selector
            if (/\[|#|\.|input|textarea|select|\]/i.test(t) && typeof item.text === 'string') {
              out.push({ action: 'type', selector: item.type, text: item.text });
              continue;
            }
            // otherwise treat it as the text to type
            out.push({ action: 'type', selector: item.selector || '', text: item.type });
            continue;
          }
          if (typeof item.type === 'object') {
            out.push({ action: 'type', selector: item.type.selector || item.selector || '', text: item.type.text || item.text || '' });
            continue;
          }
        }
        // fallback: if object explicitly has selector+text but no 'type' key
        if (!item.type && item.selector && item.text) {
          out.push({ action: 'type', selector: String(item.selector), text: String(item.text) });
          continue;
        }
        if (item.wait) {
          out.push({ action: 'wait', ms: Number(item.wait) || Number(item.ms) || 500 });
          continue;
        }
        if (item.tool) {
          out.push({ action: 'tool', name: String(item.tool) });
          continue;
        }
        // fallback: if object has keys resembling a step, try to map
        const keys = Object.keys(item);
        if (keys.length === 1) {
          const k = keys[0];
          const v = item[k];
          if (k === 'navigate' || k === 'goto' || k === 'open') { out.push({ action: 'navigate', url: String(v) }); continue; }
          if (k === 'click') { out.push({ action: 'click', selector: String(v) }); continue; }
        }
      }
    } catch (e) {
      // ignore malformed item
      continue;
    }
  }
  return out;
}

function _pad(n: number) { return n < 10 ? '0' + n : String(n); }
function isoToMdY(iso: string) {
  try {
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return iso;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    return `${_pad(mo)}/${_pad(d)}/${y}`;
  } catch (e) { return iso; }
}

function normalizeDateInPlan(plan: any[]): any[] {
  if (!Array.isArray(plan)) return plan;
  const out = JSON.parse(JSON.stringify(plan));
  for (const step of out) {
    try {
      if (step && step.action === 'type' && typeof step.text === 'string') {
        const t = step.text.trim();
        const sel = String(step.selector || '').toLowerCase();
        // If text is ISO date like 2025-12-29, convert to MM/DD/YYYY
        if (/^\d{4}-\d{2}-\d{2}$/.test(t)) {
          step.text = isoToMdY(t);
          console.log('normalizeDateInPlan: converted ISO date', t, '->', step.text);
          continue;
        }
        // handle relative tokens like today/tomorrow/tonight
        const low = t.toLowerCase();
        const now = new Date();
        if (/(^|\s)(today|tonight)(\s|$)/i.test(low)) {
          const s = `${_pad(now.getMonth()+1)}/${_pad(now.getDate())}/${now.getFullYear()}`;
          step.text = s; console.log('normalizeDateInPlan: replaced', t, 'with', s); continue;
        }
        if (/(^|\s)tomorrow(\s|$)/i.test(low)) {
          const dt = new Date(now.getTime() + 24*60*60*1000);
          const s = `${_pad(dt.getMonth()+1)}/${_pad(dt.getDate())}/${dt.getFullYear()}`;
          step.text = s; console.log('normalizeDateInPlan: replaced', t, 'with', s); continue;
        }
        // If selector looks like a date field and text parses to a Date, format it
        if (/(date|checkin|checkout|arrival|departure)/i.test(sel)) {
          const parsed = Date.parse(t);
          if (!Number.isNaN(parsed)) {
            const dt = new Date(parsed);
            step.text = `${_pad(dt.getMonth()+1)}/${_pad(dt.getDate())}/${dt.getFullYear()}`;
            console.log('normalizeDateInPlan: parsed and formatted', t, '->', step.text);
            continue;
          }
        }
      }
    } catch (e) { /* swallow */ }
  }
  return out;
}

// (removed job-specific coercion helper to keep agent behavior generic)

export function validatePlan(plan: any): { ok: boolean; error?: string } {
  if (!Array.isArray(plan)) return { ok: false, error: 'plan must be an array' };
  if (plan.length === 0) return { ok: false, error: 'plan is empty' };
  if (plan.length > 200) return { ok: false, error: 'plan too long' };
  const allowed = new Set(['navigate', 'click', 'type', 'wait', 'wait_for_navigation', 'tool', 'awaitHuman']);
  for (let i = 0; i < plan.length; i++) {
    const s = plan[i];
    if (!s || typeof s !== 'object') return { ok: false, error: `step ${i} invalid` };
    if (!s.action || typeof s.action !== 'string') return { ok: false, error: `step ${i} missing action` };
    if (!allowed.has(s.action)) return { ok: false, error: `step ${i} action not allowed: ${s.action}` };
    if (s.action === 'navigate') {
      if (!s.url || typeof s.url !== 'string') return { ok: false, error: `step ${i} navigate requires url` };
    }
    if (s.action === 'click' || s.action === 'type') {
      if (!s.selector || typeof s.selector !== 'string') return { ok: false, error: `step ${i} ${s.action} requires selector` };
    }
    if (s.action === 'type') {
      if (typeof s.text !== 'string') return { ok: false, error: `step ${i} type requires text` };
    }
    if (s.action === 'wait' || s.action === 'wait_for_navigation') {
      if (s.action === 'wait' && (typeof s.ms !== 'number' && typeof s.ms !== 'string')) return { ok: false, error: `step ${i} wait requires ms` };
      // wait_for_navigation is allowed and will be treated as non-terminal wait
    }
    if (s.action === 'tool') {
      if (!s.name || typeof s.name !== 'string') return { ok: false, error: `step ${i} tool requires name` };
    }
  }
  return { ok: true };
}

export async function generatePlan(prompt: string): Promise<any[]> {
  console.log('generatePlan: generating plan for prompt:', String(prompt).slice(0, 300));
  // prefer LangChain when available
  const lc = await tryLangChainCall(prompt);
  if (Array.isArray(lc) && lc.length > 0) {
    console.log('generatePlan: langchain returned plan length', lc.length);
    try {
      const lcNorm = normalizePlan(lc);
      console.log('generatePlan: langchain normalized plan length', lcNorm.length);
      const v = validatePlan(lcNorm);
      if (v.ok) return lcNorm;
      console.warn('generatePlan: langchain plan failed validation', v.error);
    } catch (e) {
      console.warn('generatePlan: langchain normalization failed', String(e));
    }
  } else {
    console.log('generatePlan: langchain did not return a usable plan');
  }
  // fallback to existing simpler OpenAI caller
  try {
    console.log('generatePlan: calling planWithOpenAI fallback');
    const fallbackRaw = await planWithOpenAI(prompt).catch((e) => { console.warn('planWithOpenAI failed', String(e)); return []; });
    console.log('generatePlan: planWithOpenAI returned (raw)', JSON.stringify(fallbackRaw).slice(0, 2000));
    let fallback = fallbackRaw;
    try {
      const norm = normalizePlan(fallback);
      if (Array.isArray(norm) && norm.length > 0) {
        console.log('generatePlan: normalized fallback length', norm.length);
        const vf2 = validatePlan(norm);
        if (vf2.ok) return norm;
        // If validation failed, still return the normalized plan as a best-effort.
        console.warn('generatePlan: normalized plan failed validation, returning best-effort plan:', vf2.error);
        return norm;
      }
      // If the model returned a simple array of strings like ["go to tesla.com"], try to coerce into a navigate step
      if (Array.isArray(fallback) && fallback.length > 0 && typeof fallback[0] === 'string') {
        const s = String(fallback[0]).trim();
        // crude URL detection (no brand hardcoding)
        const urlLike = /https?:\/\/.+|\.[a-z]{2,6}(\/|$)|\b(www\.)[\w.-]+/i.test(s);
        if (urlLike) {
          let target = s;
          // extract URL if present
          const m = target.match(/https?:\/\/[^\s)]+/i);
          if (m) target = m[0];
          else {
            const dm = target.match(/([\w.-]+\.[a-z]{2,6})/i);
            if (dm) target = 'https://' + dm[0];
            else target = 'https://' + target.replace(/\s+/g, '-');
          }
          const coerced = [{ action: 'navigate', url: target }];
          console.log('generatePlan: coerced fallback to navigate step ->', JSON.stringify(coerced));
          const vf = validatePlan(coerced);
          if (vf.ok) return coerced;
        } else {
          // If the model returned free text (e.g. "go to chatgpt"), prefer a search fallback
          const q = encodeURIComponent(s);
          const searchPlan = [
            { action: 'navigate', url: `https://www.google.com/search?q=${q}` },
            { action: 'awaitHuman', reason: `Please inspect search results for: ${s}` }
          ];
          console.log('generatePlan: coercing free-text fallback to search plan ->', JSON.stringify(searchPlan));
          const vf2 = validatePlan(searchPlan);
          if (vf2.ok) return searchPlan;
        }
      }
    } catch (e) {
      console.warn('generatePlan: coercion/normalization attempt failed', String(e));
    }
    console.log('generatePlan: planWithOpenAI produced non-actionable output');
    const vf = validatePlan(fallback);
    if (vf.ok) return fallback;
    console.warn('generatePlan: fallback plan invalid', vf.error);
  } catch (e) {
    console.error('generatePlan fallback error', e);
  }
  // if still invalid, return empty
  console.warn('generatePlan: failed to generate a valid plan for prompt');
  return [];
}

export async function runAgentPrompt(prompt: string, orchestrator: Orchestrator | null) {
  console.log('runAgentPrompt received prompt:', String(prompt || '').slice(0, 300));
  // If there's an active task waiting for missing fields, treat this prompt as resume answers
  try {
    const active = await getMemory('active-task');
    if (active && active.data) {
      try {
        const ctxUrl = (active.data && active.data.current_url) ? String(active.data.current_url) : ((active.data && active.data.url) ? String(active.data.url) : null);
        const ctxGoal = (active.data && active.data.active_goal) ? String(active.data.active_goal) : ((active.data && active.data.goal) ? String(active.data.goal) : null);
        const taskStage = (active.data && active.data.task_stage) ? String(active.data.task_stage) : null;
        // helper to detect short followups / affirmative continuations
        function isFollowupPrompt(p: string) {
          if (!p || typeof p !== 'string') return false;
          const s = p.trim().toLowerCase();
          if (s.length === 0) return false;
          const tokens = ['go ahead','apply','yes','do it','continue','proceed','submit','finish','ok','okay','please continue','next','complete','carry on','carry on'];
          if (tokens.some(t => s === t || s.startsWith(t + ' ') || s.endsWith(' ' + t) || s.includes(' ' + t + ' '))) return true;
          // treat very short prompts (<=3 words) as likely followups
          const wc = s.split(/\s+/).filter(Boolean).length;
          if (wc <= 3) return true;
          return false;
        }

        // If the active task has missing fields, always bias to it
        if (Array.isArray(active.data.missing) && active.data.missing.length > 0) {
          console.log('runAgentPrompt: active task found with missing fields — biasing new plan to active task context');
          if (ctxUrl) prompt = `On the site ${ctxUrl}, ${prompt}`; else if (ctxGoal) prompt = `${prompt} (context: ${ctxGoal})`;
          try { if (orchestrator && typeof (orchestrator as any).setInteractionLocked === 'function') (orchestrator as any).setInteractionLocked(true); } catch(e) {}
        } else if (ctxUrl && isFollowupPrompt(String(prompt || ''))) {
          // Short/affirmative followups should resume the active task on the current site
          console.log('runAgentPrompt: detected short followup — biasing prompt to active-task current site', ctxUrl);
          if (!/^On the site\s+/i.test(String(prompt || ''))) prompt = `On the site ${ctxUrl}, ${prompt}`;
          // don't lock interactions for resume; allow orchestrator to continue
        } else if (ctxGoal && isFollowupPrompt(String(prompt || ''))) {
          console.log('runAgentPrompt: detected short followup — biasing prompt to active-task goal context');
          prompt = `${prompt} (context: ${ctxGoal})`;
        }
      } catch (e) { console.warn('runAgentPrompt: failed to bias prompt with active-task context', String(e)); }
    }
  } catch (e) {
    // continue as normal if memory lookup fails
  }
  // Step 0: resolve authoritative target before generating a plan
  let targetInfo: { url?: string; confidence?: number; reason?: string } = { url: undefined, confidence: 0 };
  try {
    // helper: rough semantic similarity via token Jaccard (cheap local heuristic)
    function tokenJaccard(a?: string, b?: string) {
      try {
        if (!a || !b) return 0;
        const sa = String(a).toLowerCase().replace(/[^\w\s]/g, ' ').split(/\s+/).filter(Boolean);
        const sb = String(b).toLowerCase().replace(/[^\w\s]/g, ' ').split(/\s+/).filter(Boolean);
        const A = new Set(sa);
        const B = new Set(sb);
        const inter = Array.from(A).filter(x => B.has(x)).length;
        const uni = new Set([...A, ...B]).size;
        if (!uni) return 0;
        return inter / uni;
      } catch (e) { return 0; }
    }

    // If the incoming prompt is semantically different from the active task,
    // hard-reset the active-task to prevent task bleed-through.
    try {
      const activeNow = await getMemory('active-task').catch(()=>null);
      if (activeNow && activeNow.data && activeNow.data.active_goal) {
        const sim = tokenJaccard(String(prompt||''), String(activeNow.data.active_goal));
        const THRESH = 0.25; // conservative: low overlap -> different intent
        if (sim < THRESH) {
          console.log('runAgentPrompt: semantic drift detected vs active-task (sim=', sim, ') — hard-resetting active-task');
          try { await deleteMemory('active-task'); } catch(e){ console.warn('runAgentPrompt: failed deleting active-task', String(e)); }
          // explicit log for external observability
          try { logToFile('agent-decisions.log', `task_reset:true reason:semantic_drift sim=${sim} prompt="${String(prompt).slice(0,200)}"\n`); } catch(e){}
        }
      }
    } catch(e) { /* ignore */ }
    // If there's an active operational task and the prompt looks like a short
    // follow-up/affirmation, prefer resuming the active task instead of
    // re-resolving targets (avoids re-search loops). Mark the task as
    // confidence_locked so planner/orchestrator won't re-run searches.
    let skipResolve = false;
    try {
      const activeNow = await getMemory('active-task').catch(() => null);
      function simpleIsFollowup(p: string) {
        if (!p || typeof p !== 'string') return false;
        const s = p.trim().toLowerCase();
        if (!s) return false;
        const tokens = ['go ahead','apply','yes','do it','continue','proceed','submit','finish','ok','okay','please continue','next','complete','carry on'];
        if (tokens.some(t => s === t || s.startsWith(t + ' ') || s.endsWith(' ' + t) || s.includes(' ' + t + ' '))) return true;
        const wc = s.split(/\s+/).filter(Boolean).length;
        return wc <= 3;
      }
      if (activeNow && activeNow.data && activeNow.data.confidence_locked) {
        const curc = activeNow.data.current_url || activeNow.data.currentUrl || activeNow.data.url;
        if (curc) {
          targetInfo = { url: String(curc), confidence: 0.95, reason: 'active-task-confidence_locked' };
          skipResolve = true;
          console.log('runAgentPrompt: active-task is confidence_locked — using current_url as target', curc);
        }
      }
      if (!skipResolve && activeNow && activeNow.data && simpleIsFollowup(String(prompt || ''))) {
        const cur = activeNow.data.current_url || activeNow.data.currentUrl || activeNow.data.url;
        if (cur) {
          targetInfo = { url: String(cur), confidence: 0.95, reason: 'resumed-from-active-task' };
          skipResolve = true;
          try {
            const data = Object.assign({}, activeNow.data, { confidence_locked: true, task_stage: activeNow.data.task_stage || 'resumed', last_successful_action: activeNow.data.last_successful_action || 'navigate', timestamp: new Date().toISOString() });
            await setMemory({ id: 'active-task', title: activeNow.title || `active:${new Date().toISOString()}`, text: activeNow.text || `Resumed task`, tags: activeNow.tags || ['active-task'], data }).catch(()=>{});
          } catch (e) { console.warn('runAgentPrompt: failed to mark active-task confidence_locked', String(e)); }
          console.log('runAgentPrompt: resuming active-task and skipping target resolution, targetInfo set to', targetInfo.url);
        }
      }
    } catch (e) { /* ignore memory lookup errors */ }

    if (!skipResolve) {
      targetInfo = await resolveTargetWithOpenAI(prompt).catch(() => ({ url: undefined, confidence: 0 }));
      console.log('runAgentPrompt: targetInfo', targetInfo);
    }
  } catch (e) {
    console.warn('runAgentPrompt: target resolution failed', String(e));
  }

  // If there is an active task but the user clearly requested navigation to a
  // different high-confidence site, treat this as a new intent: clear the
  // active task and unlock interaction so navigation can proceed.
  try {
    const activeNow = await getMemory('active-task');
    if (activeNow && activeNow.data && activeNow.data.url && targetInfo && targetInfo.url && typeof targetInfo.confidence === 'number' && targetInfo.confidence >= 0.7) {
      try {
        const aHost = (new URL(String(activeNow.data.url))).hostname.replace(/^www\./i, '').toLowerCase();
        const tHost = (new URL(String(targetInfo.url))).hostname.replace(/^www\./i, '').toLowerCase();
        if (aHost && tHost && aHost !== tHost) {
          console.log('runAgentPrompt: detected new unrelated navigation intent (hosts differ)', aHost, '!=', tHost, '- clearing active-task and unlocking interaction');
          try { await deleteMemory('active-task'); } catch (e) { console.warn('runAgentPrompt: failed to delete active-task', String(e)); }
          try { if (orchestrator && typeof (orchestrator as any).setInteractionLocked === 'function') (orchestrator as any).setInteractionLocked(false); } catch (e) {}
          try {
            // If we previously biased the prompt with the active-task URL ("On the site <url>, ..."),
            // remove that prefix so the new intent isn't constrained to the old site.
            prompt = String(prompt || '').replace(/^On the site\s+https?:\/\/[^,]+,\s*/i, '');
          } catch (e) { /* ignore */ }
        }
      } catch (e) {}
    }
  } catch (e) {}

    // enrich prompt with operational active-task phase when present so planner
    // produces phase-appropriate steps (avoid re-searching when phase >= searching)
    try {
      const activeNow = await getMemory('active-task').catch(() => null);
      if (activeNow && activeNow.data) {
        const phase = activeNow.data.task_stage || activeNow.data.phase || null;
        const last = activeNow.data.last_successful_action || null;
        const locked = activeNow.data.confidence_locked ? true : false;
        const extra: string[] = [];
        if (phase) extra.push(`Current task phase: ${phase}`);
        if (last) extra.push(`Last successful action: ${last}`);
        if (locked) extra.push(`confidence_locked: true`);
        if (extra.length) prompt = `${prompt}. ${extra.join('; ')}.`;
      }
    } catch (e) { /* ignore */ }

    let plan = await generatePlan(prompt);
    // Detect whether the plan contains actionable UI steps (click/type/select
    // or a tool that is expected to perform actions). Note: some tools like
    // `form-grounding` are analysis-only and should NOT count as actionable.
    function hasInteraction(p: any[]) {
      if (!Array.isArray(p)) return false;
      return p.some(s => {
        if (!s || typeof s !== 'object') return false;
        if (s.action === 'click' || s.action === 'type' || s.action === 'clickOptionByText' || s.action === 'clickDayInOverlay') return true;
        if (s.action === 'tool') {
          const name = String(s.name || '').toLowerCase();
          // treat form-grounding as non-actionable (analysis only)
          if (!name || name === 'form-grounding' || name === 'form-analysis') return false;
          // otherwise assume tool can perform actions (e.g., vision-omni, interaction-grounding)
          return true;
        }
        return false;
      });
    }

    // Heuristic: determine whether the user's intent implies a state-change
    // (form fill, booking, purchase, reservation, submit, checkout, etc.).
    function impliesStateChange(text: string) {
      if (!text || typeof text !== 'string') return false;
      const low = text.toLowerCase();
      const verbs = ['book','reserve','purchase','buy','order','checkout','register','sign up','signup','apply','submit','fill','select','choose','schedule','reserve','check availability','check-in','check in','reserve a room'];
      return verbs.some(v => low.includes(v));
    }
    // Determine if a reason indicates a human-only boundary where the agent should truly pause.
    function isHumanOnlyBoundary(reasonText: string) {
      if (!reasonText || typeof reasonText !== 'string') return false;
      const low = reasonText.toLowerCase();
      const tokens = ['captcha','login','log in','sign in','otp','one-time','one time','two-factor','2fa','payment','credit card','card number','cvv','billing','ssn','identity verification','human verification'];
      return tokens.some(t => low.includes(t));
    }
    try {
      // Universal rule: if planner produced no interaction steps, insert generic `form-grounding` tool.
      if (!hasInteraction(plan)) {
        console.log('runAgentPrompt: planner produced no interaction steps — inserting generic form-grounding tool step');
        const idx = Array.isArray(plan) ? plan.findIndex((s:any)=> s && s.action === 'navigate') : -1;
        const toolStep = { action: 'tool', name: 'form-grounding', goal: String(prompt) };
        if (idx >= 0) plan.splice(idx + 1, 0, toolStep);
        else if (Array.isArray(plan)) plan.push(toolStep);
        else plan = [toolStep];
      }
    } catch (e) { console.warn('runAgentPrompt: failed to enforce interaction steps', String(e)); }
    // If active task present, strip any navigate steps to avoid resetting the page
    try {
      const active2 = await getMemory('active-task');
      if (active2 && active2.data && Array.isArray(active2.data.missing) && active2.data.missing.length > 0) {
        plan = (Array.isArray(plan) ? plan.filter((s:any) => s.action !== 'navigate') : plan);
        console.log('runAgentPrompt: active task present — removed navigate steps from generated plan');
      }
    } catch(e) {}
    // Special-case: if the planner returned only a single awaitHuman asking the
    // user to pick a search result, but our target resolver is highly
    // confident (>= 0.9), then we should not stall — replace the trivial
    // awaitHuman with a deterministic navigate -> wait flow to the resolved
    // target so the orchestrator can continue automatically.
    try {
      // Aggressively replace trivial awaitHuman search prompts with a deterministic
      // navigate->wait when we have any reasonably confident target. This avoids
      // stalling on search result selection; the orchestrator should click and
      // recover if the landing page isn't the expected one.
      const navConfidenceThresh = 0.5; // lower threshold to favor forward progress
      const haveTarget = targetInfo && typeof targetInfo.confidence === 'number' && targetInfo.url && targetInfo.confidence >= navConfidenceThresh;
      if (Array.isArray(plan) && plan.length === 1 && plan[0] && plan[0].action === 'awaitHuman') {
        const reason = String(plan[0].reason || '').toLowerCase();
        // Only keep awaitHuman if it appears to be a genuine human-only boundary
        if (!isHumanOnlyBoundary(reason)) {
          if (haveTarget) {
            plan = [ { action: 'navigate', url: String(targetInfo.url) }, { action: 'wait', ms: 900 } ];
            console.log('runAgentPrompt: replaced trivial awaitHuman with navigate->wait to resolved target', targetInfo.url);
          } else {
            // no reliable target — prefer vision-driven attempt rather than awaiting the user
            plan = [ { action: 'tool', name: 'vision-omni', goal: String(prompt) }, { action: 'wait', ms: 800 } ];
            console.log('runAgentPrompt: replaced trivial awaitHuman with vision-omni to continue progress');
          }
        } else {
          console.log('runAgentPrompt: awaitHuman retained due to human-only boundary reason:', reason);
        }
      }
    } catch(e) { console.warn('runAgentPrompt: failed to apply awaitHuman->navigate/vision replacement', String(e)); }
  try {
    // normalize dates for type steps (convert ISO yyyy-mm-dd and relative tokens to MM/DD/YYYY)
    try { plan = normalizeDateInPlan(plan); } catch (e) { /* ignore */ }
    console.log('runAgentPrompt generated plan (len):', Array.isArray(plan) ? plan.length : 0, 'plan preview:', JSON.stringify(plan).slice(0, 2000));
  } catch (e) { console.log('runAgentPrompt: plan preview stringify failed', String(e)); }
  const v = validatePlan(plan);
  if (!v.ok) {
    console.warn('runAgentPrompt plan invalid (will attempt best-effort run):', v.error);
    // proceed with best-effort execution despite validation issues
  }
  if (!orchestrator) return { success: false, error: 'orchestrator not available', plan };
    try {
    // If target resolver provided a high-confidence URL, prefer it and constrain execution
    // Prefer resolved targets aggressively to avoid defaulting to search results
    let disableSearchFallback = (targetInfo && typeof targetInfo.confidence === 'number' && targetInfo.confidence >= 0.5 && targetInfo.url) ? true : false;
    try {
      const activeNow = await getMemory('active-task').catch(() => null);
      if (activeNow && activeNow.data && activeNow.data.confidence_locked) disableSearchFallback = true;
    } catch (e) {}
    // helper: replace Google search sequences or site: tokens with the resolved target
    function replaceSearchWithTarget(pl: any[]) {
      try {
        if (!disableSearchFallback || !Array.isArray(pl) || pl.length === 0 || !targetInfo || !targetInfo.url) return;
        const first = pl[0];
        if (!first || first.action !== 'navigate' || typeof first.url !== 'string') return;
        const u = String(first.url);
        const isSearchResults = u.includes('google.com/search') || u.includes('/search?q=');
        const looksLikeSearchSeq = (() => {
          try {
            if (!Array.isArray(pl)) return false;
            if (pl.length < 2) return false;
            const second = pl[1];
            const third = pl[2];
            const isTypeQ = second && second.action === 'type' && typeof second.selector === 'string' && second.selector.includes("name='q'");
            const isClickK = third && third.action === 'click' && typeof third.selector === 'string' && (third.selector.includes("btnK") || third.selector.includes('search'));
            return isTypeQ && isClickK;
          } catch (e) { return false; }
        })();

        if ((isSearchResults || u.match(/(^https?:\/\/)?(www\.)?google\.com(\/)??$/i) && looksLikeSearchSeq) && targetInfo && targetInfo.url) {
          pl[0] = { action: 'navigate', url: String(targetInfo.url) };
          console.log('runAgentPrompt: replaced initial search navigate with resolved target', targetInfo.url);
          // Remove leftover Google-search specific steps (typing into q, btnK clicks)
          for (let j = (pl.length - 1); j >= 1; j--) {
            const step = pl[j];
            if (!step || !step.action) continue;
            const sel = String(step.selector || '').toLowerCase();
            // common Google search selectors: input[name='q'], input[name="btnK"], btnK, etc.
            if ((step.action === 'type' && /name=['"]?q['"]?/.test(sel)) ||
                (step.action === 'click' && /(btnk|\bsearch\b|input\[name=['"]?btnk['"]?\])/i.test(sel)) ||
                (step.action === 'click' && /google/i.test(String(step.selector || '')))) {
              pl.splice(j, 1);
              console.log('runAgentPrompt: removed search-specific step at index', j);
            }
          }
          // Ensure there's at least one actionable step after navigate; insert vision fallback if none
          try {
            const hasActionAfterNav = Array.isArray(pl) && pl.slice(1).some((s:any) => s && (s.action === 'click' || s.action === 'type' || (s.action === 'tool' && String(s.name||'').toLowerCase() !== 'form-grounding')));
            if (!hasActionAfterNav) {
              const visionStep = { action: 'tool', name: 'vision-omni', goal: String(prompt) };
              pl.splice(1, 0, visionStep);
              console.log('runAgentPrompt: inserted vision-omni after replacing search steps to continue progress');
            }
          } catch (e) { console.warn('runAgentPrompt: error while pruning search-specific steps', String(e)); }
          return;
        }

        // fallback: if a `site:` token exists in any type step, extract and use it
        for (let i = 0; i < (pl || []).length; i++) {
          const s = pl[i];
          if (s && s.action === 'type' && typeof s.text === 'string') {
            const m = s.text.match(/site:([\w.-]+\.[a-z]{2,6})/i);
            if (m && m[1]) {
              const direct = 'https://' + m[1];
              pl[0] = { action: 'navigate', url: direct };
              console.log('runAgentPrompt: extracted site: token from search and replaced navigate with', direct);
              return;
            }
          }
        }
      } catch (pe) { console.warn('runAgentPrompt: failed to replace initial navigate', String(pe)); }
    }

    // Final enforcement removed — universal insertion already applied earlier

    // Final check: ensure plan still contains an interaction step after any
    // transformations (e.g., active-task navigate removal). If not, insert
    // the generic `form-grounding` tool so the orchestrator will attempt
    // actionable steps rather than stalling on `awaitHuman`.
    try {
      if (!hasInteraction(plan)) {
        console.log('runAgentPrompt: final check found no interaction — inserting form-grounding tool before orchestration');
        const idx = Array.isArray(plan) ? plan.findIndex((s:any)=> s && s.action === 'navigate') : -1;
        const toolStep = { action: 'tool', name: 'form-grounding', goal: String(prompt) };
        if (idx >= 0) plan.splice(idx + 1, 0, toolStep); else plan.push(toolStep);
      }
      // Remove or replace any lingering awaitHuman steps that are not genuine human-only boundaries
      try {
        if (Array.isArray(plan)) {
          for (let i = 0; i < plan.length; i++) {
            const s = plan[i];
            if (s && s.action === 'awaitHuman') {
              const reason = String(s.reason || '').toLowerCase();
              if (!isHumanOnlyBoundary(reason)) {
                // Replace with navigate to target if available, else vision-omni to continue
                if (targetInfo && targetInfo.url) {
                  plan[i] = { action: 'navigate', url: String(targetInfo.url) };
                  console.log('runAgentPrompt: replaced non-boundary awaitHuman with navigate to resolved target', targetInfo.url);
                } else {
                  plan[i] = { action: 'tool', name: 'vision-omni', goal: String(prompt) };
                  console.log('runAgentPrompt: replaced non-boundary awaitHuman with vision-omni to continue');
                }
              } else {
                console.log('runAgentPrompt: retained awaitHuman for human-only boundary:', reason);
              }
            }
          }
        }
      } catch (e) { console.warn('runAgentPrompt: failed to sanitize awaitHuman steps', String(e)); }
    } catch(e) { console.warn('runAgentPrompt: final enforcement failed', String(e)); }

    // Strong enforcement: if the user's intent implies a state-change (booking,
    // purchase, form submission, etc.) then the final plan MUST include at
    // least one actionable interaction (click/type/select or an actionable tool).
    // If not, attempt to regenerate the plan with an explicit instruction to
    // include concrete UI actions. If regeneration fails, insert a
    // `vision-omni` tool step so the orchestrator will run vision-driven clicks.
    try {
      if (impliesStateChange(String(prompt || '')) && !hasInteraction(plan)) {
        console.warn('runAgentPrompt: intent implies state-change but plan lacks actionable steps — forcing regeneration');
        let regenerated: any[] | null = null;
        const maxRetries = 2;
        for (let attempt = 0; attempt < maxRetries; attempt++) {
          try {
            const aug = String(prompt || '') + '\n\nIMPORTANT: produce concrete, executable UI steps in JSON (click, type, select). Do NOT end with an awaitHuman step; include at least one actionable step.';
            console.log('runAgentPrompt: regeneration attempt', attempt + 1);
            const newPlan = await generatePlan(aug);
            const norm = normalizeDateInPlan(newPlan || []);
            if (hasInteraction(norm)) { regenerated = norm; plan = norm; break; }
            // if the regenerated plan still lacks actions, continue retrying
          } catch (re) {
            console.warn('runAgentPrompt: regeneration attempt failed', String(re));
          }
        }
        if (!regenerated) {
          console.warn('runAgentPrompt: regeneration did not produce actionable steps — inserting vision-omni tool to force interaction');
          const idx = Array.isArray(plan) ? plan.findIndex((s: any) => s && s.action === 'navigate') : -1;
          const visionStep = { action: 'tool', name: 'vision-omni', goal: String(prompt) };
          if (idx >= 0) plan.splice(idx + 1, 0, visionStep); else plan.push(visionStep);
        } else {
          console.log('runAgentPrompt: regeneration produced actionable plan; proceeding');
          try {
            // Ensure regenerated plans also prefer resolved targets and avoid search landing pages
            try { replaceSearchWithTarget(plan); console.log('runAgentPrompt: applied search->target replacement to regenerated plan'); } catch (e) {}
          } catch (e) {}
        }
      }
    } catch (e) { console.warn('runAgentPrompt: forced-regeneration logic failed', String(e)); }
    // Enforce phase-aware constraints: prune/adjust plan based on active-task.task_stage
    try {
      const activeNow = await getMemory('active-task').catch(() => null);
      if (activeNow && activeNow.data && activeNow.data.task_stage) {
        try {
          const phase = String(activeNow.data.task_stage || '').toLowerCase();
          const curUrl = activeNow.data.current_url || activeNow.data.currentUrl || activeNow.data.url || null;
          const curHost = curUrl ? (() => { try { return (new URL(String(curUrl))).hostname.replace(/^www\./i,'').toLowerCase(); } catch(e){ return null; } })() : null;
          // For phases beyond initial discovery, avoid re-running site-level navigations
          if (['navigated','results_found','interacting','applying','reviewing'].includes(phase)) {
            if (Array.isArray(plan) && plan.length > 0) {
              for (let i = plan.length - 1; i >= 0; i--) {
                const s = plan[i];
                if (!s || s.action !== 'navigate' || !s.url) continue;
                try {
                  const h = (new URL(String(s.url))).hostname.replace(/^www\./i,'').toLowerCase();
                  if (curHost && h === curHost) {
                    // remove redundant navigate to current host
                    plan.splice(i, 1);
                    console.log('runAgentPrompt: pruned redundant navigate to current host in phase', phase, '=>', String(s.url));
                  }
                } catch (e) { /* ignore parsing errors */ }
              }
            }
            // Ensure there's at least one actionable interaction to advance the phase
            const hasAct = (Array.isArray(plan) && plan.some((st:any)=> st && (st.action==='click' || st.action==='type' || (st.action==='tool' && String(st.name||'').toLowerCase()!=='form-grounding'))));
            if (!hasAct) {
              const idx = Array.isArray(plan) ? plan.findIndex((s:any)=> s && s.action === 'navigate') : -1;
              const toolStep = { action: 'tool', name: 'vision-omni', goal: String(prompt) };
              if (idx >= 0) plan.splice(idx + 1, 0, toolStep); else plan.push(toolStep);
              console.log('runAgentPrompt: inserted vision-omni to ensure actionable step for phase', phase);
            }
          }
        } catch (e) { console.warn('runAgentPrompt: phase-enforcement failed', String(e)); }
      }
    } catch(e) { /* ignore memory lookup errors */ }

    // If the final plan contains actionable UI steps, ensure the orchestrator
    // is unlocked so it can perform navigation/clicks/types. When we earlier
    // biased to an `active-task` we may have locked interactions to avoid
    // resetting the page; unlock now for explicit actionable plans.
    try {
      if (orchestrator && typeof (orchestrator as any).setInteractionLocked === 'function' && hasInteraction(plan)) {
        try { (orchestrator as any).setInteractionLocked(false); console.log('runAgentPrompt: unlocked orchestrator for actionable plan'); } catch (e) {}
      }
    } catch (e) {}

    // Do NOT strip or rewrite planner-inserted `vision-omni` steps. The
    // orchestrator + `goal-decision` are the authorities on vision usage and
    // must be allowed to receive planner-supplied vision steps. This preserves
    // the intended flow: planner -> (vision-omni) -> goal-decision -> vision-click.

    // run in iterative mode so the orchestrator will capture DOM, analyze, log, and iterate toward the goal
    // pass resolved target URL/host to orchestrator so it can prefer clicking
    const targetUrlForOrch = (targetInfo && targetInfo.url) ? String(targetInfo.url) : undefined;
    const targetHostForOrch = (targetUrlForOrch ? (() => { try { return (new URL(targetUrlForOrch)).hostname.replace(/^www\./i,'').toLowerCase(); } catch(e){ return undefined; } })() : undefined);

    // Add a navigation-changed handler so that when the orchestrator navigates to a new page,
    // we treat that as a context boundary: prune remaining search-oriented steps and re-plan
    try {
      if (orchestrator && typeof (orchestrator as any).on === 'function') {
          let _lastNavReplanUrl: string | null = null;
          let _lastNavReplanAt = 0;
          // track whether any verified progress occurred during this run
          let progressMade = false;
          const onNav = async (payload: any) => {
          try {
            const curUrl = payload && payload.url ? String(payload.url) : (orchestrator && (orchestrator as any).webContents ? String(((orchestrator as any).webContents as any).getURL()) : undefined);
            if (!curUrl) return;
              // dedupe repeated navigation events to avoid duplicate replans
              const now = Date.now();
              if (_lastNavReplanUrl === curUrl && (now - _lastNavReplanAt) < 2500) {
                console.log('runAgentPrompt: ignoring duplicate navigation event for', curUrl);
                return;
              }
              _lastNavReplanUrl = curUrl; _lastNavReplanAt = now;
              // If the active task already records the same host and we're in an
              // interacting/applying phase, don't re-plan on same-host navigations.
              try {
                const activeNow = await getMemory('active-task').catch(()=>null);
                const curHost = (() => { try { return (new URL(curUrl)).hostname.replace(/^www\./i,'').toLowerCase(); } catch (e) { return null; } })();
                const prevHost = (activeNow && activeNow.data && (activeNow.data.current_site || activeNow.data.currentUrl || activeNow.data.current_url)) ? String(activeNow.data.current_site || activeNow.data.currentUrl || activeNow.data.current_url).toLowerCase() : null;
                const phase = (activeNow && activeNow.data && (activeNow.data.task_stage || activeNow.data.phase)) ? String(activeNow.data.task_stage || activeNow.data.phase).toLowerCase() : null;
                if (curHost && prevHost && curHost === prevHost && phase && ['interacting','applying','reviewing','results_found','navigated'].includes(phase)) {
                  console.log('runAgentPrompt: host unchanged and task in', phase, '- skipping replan for', curHost);
                  return;
                }
              } catch (e) {}
              console.log('runAgentPrompt: navigation changed, re-planning from new page context', curUrl);
              // Persist an `active-task` record to maintain continuity across follow-ups
              try {
                const host = (() => { try { return (new URL(curUrl)).hostname.replace(/^www\./i,'').toLowerCase(); } catch (e) { return curUrl; } })();
                await setMemory({ id: 'active-task', title: `active:${new Date().toISOString()}`, text: `Active task for ${String(prompt || '').slice(0,120)}`, tags: ['active-task'], data: { active_goal: String(prompt || ''), current_site: host, current_url: curUrl, task_stage: 'navigated', completed_steps: ['navigate_to_site'], timestamp: new Date().toISOString() } }).catch(()=>{});
                // navigation event implies progress
                progressMade = true;
              } catch (e) { console.warn('runAgentPrompt: failed to persist active-task on navigation', String(e)); }
            // bias the plan to the current site so planner doesn't re-run search sequences
            // Compose an augmented prompt that includes operational task state when available.
            let augPrompt = String(prompt || '');
            try {
              // Avoid double-prefixing if present
              if (!/^On the site\s+/i.test(augPrompt)) augPrompt = `On the site ${curUrl}, ${augPrompt}`;
              const activeNow = await getMemory('active-task').catch(()=>null);
              if (activeNow && activeNow.data) {
                const ts = activeNow.data.task_stage || activeNow.data.phase || null;
                const last = activeNow.data.last_successful_action || activeNow.data.lastAction || null;
                const completed = Array.isArray(activeNow.data.completed_steps) ? activeNow.data.completed_steps.slice(-6) : null;
                const ctxPieces: string[] = [];
                if (ts) ctxPieces.push(`task phase: ${ts}`);
                if (last) ctxPieces.push(`last successful action: ${last}`);
                if (completed && completed.length) ctxPieces.push(`recent completed steps: ${completed.join(', ')}`);
                if (ctxPieces.length) augPrompt = `${augPrompt}. Context: ${ctxPieces.join('; ')}.`;
              }
            } catch (e) { /* ignore */ }
            let newPlan = await generatePlan(augPrompt);
            try { replaceSearchWithTarget(newPlan); } catch (e) { /* ignore */ }
            // If the replan still begins with a navigate to the same host we're already on,
            // prune those navigations so we don't immediately re-navigate to the same page.
            try {
              const curHost = (() => { try { return (new URL(curUrl)).hostname.replace(/^www\./i,'').toLowerCase(); } catch (e) { return null; } })();
              if (curHost && Array.isArray(newPlan) && newPlan.length > 0) {
                newPlan = newPlan.filter((s:any) => {
                  try {
                    if (!s || s.action !== 'navigate' || !s.url) return true;
                    const h = (() => { try { return (new URL(String(s.url))).hostname.replace(/^www\./i,'').toLowerCase(); } catch (e) { return null; } })();
                    if (!h) return true;
                    return h !== curHost;
                  } catch (e) { return true; }
                });
                console.log('runAgentPrompt: pruned navigates to current host from replan, newPlan length', (Array.isArray(newPlan)?newPlan.length:0));
              }
            } catch (e) { console.warn('runAgentPrompt: failed to prune navigates in replan', String(e)); }
            // prune leftover google-specific selectors
            try {
              if (Array.isArray(newPlan)) {
                for (let i = newPlan.length - 1; i >= 0; i--) {
                  const s = newPlan[i];
                  if (!s || !s.action) continue;
                  const sel = String(s.selector || '').toLowerCase();
                  if ((s.action === 'type' && /name=['"]?q['"]?/.test(sel)) || (s.action === 'click' && /btnk/.test(sel)) || /google/.test(sel)) {
                    newPlan.splice(i, 1);
                    console.log('runAgentPrompt: pruned google-specific step from replan at index', i);
                  }
                }
              }
            } catch (e) { console.warn('runAgentPrompt: failed pruning in replan', String(e)); }
            // ensure actionable step exists
            try {
              if (!hasInteraction(newPlan)) {
                const idx = Array.isArray(newPlan) ? newPlan.findIndex((s:any)=> s && s.action === 'navigate') : -1;
                const visionStep = { action: 'tool', name: 'vision-omni', goal: String(prompt) };
                if (idx >= 0) newPlan.splice(idx + 1, 0, visionStep); else newPlan.push(visionStep);
              }
            } catch (e) { console.warn('runAgentPrompt: failed to ensure actionable step in replan', String(e)); }
            // run the new plan iteratively
            try {
              orchestrator.runPlan(newPlan, { persist: true, iterative: true, goal: String(prompt || ''), maxIterations: 6, disableSearchFallback, targetUrl: targetUrlForOrch, targetHost: targetHostForOrch }).catch((e:any)=>console.error('orchestrator replan failed', e));
            } catch (e) { console.warn('runAgentPrompt: orchestrator.runPlan failed for replan', String(e)); }
          } catch (e) { console.warn('runAgentPrompt: navigation replan handler failed', String(e)); }
        };
        (orchestrator as any).on('navigation:changed', onNav);
        const onVisionClick = async (d: any) => {
          try {
            const mem = await getMemory('active-task').catch(()=>null);
            const data = (mem && mem.data) ? (mem.data) : {};
            data.completed_steps = Array.isArray(data.completed_steps) ? data.completed_steps : [];
            data.completed_steps.push('vision_click');
            data.last_successful_action = 'vision_click';
            data.task_stage = 'interacting';
            data.timestamp = new Date().toISOString();
            await setMemory({ id: 'active-task', title: mem ? mem.title : `active:${new Date().toISOString()}`, text: mem ? mem.text : `Active task`, tags: (mem && mem.tags) || ['active-task'], data }).catch(()=>{});
          } catch (e) { console.warn('runAgentPrompt: failed to update active-task on vision:clickSuccess', String(e)); }
        };
        (orchestrator as any).on('vision:clickSuccess', onVisionClick);
        const onStepExec = async (d: any) => {
          try {
            const res = d && d.result ? d.result : null;
            if (res && res.success) {
              const mem = await getMemory('active-task').catch(()=>null);
              const data = (mem && mem.data) ? (mem.data) : {};
              data.completed_steps = Array.isArray(data.completed_steps) ? data.completed_steps : [];
              const act = (d && d.step && d.step.action) ? `exec:${d.step.action}` : 'exec:success';
              data.completed_steps.push(act);
              data.last_successful_action = act;
              data.task_stage = 'interacting';
              data.timestamp = new Date().toISOString();
              await setMemory({ id: 'active-task', title: mem ? mem.title : `active:${new Date().toISOString()}`, text: mem ? mem.text : `Active task`, tags: (mem && mem.tags) || ['active-task'], data }).catch(()=>{});
              // verified actionable progress
              progressMade = true;
            }
          } catch (e) { console.warn('runAgentPrompt: failed to update active-task on step:exec', String(e)); }
        };
        (orchestrator as any).on('step:exec', onStepExec);
        const cleanup = () => { try {
            // If we finished without making any verified progress, log and flag
            if (!progressMade) {
              console.warn('runAgentPrompt: plan finished with NO verified progress — notating possible fake success');
              try { logToFile('agent-decisions.log', `plan_finished_without_progress prompt="${String(prompt).slice(0,200)}" target=${String(targetInfo.url||'')}\n`); } catch(e){}
            }
            (orchestrator as any).off('navigation:changed', onNav);
            (orchestrator as any).off('iterative:finished', cleanup);
            (orchestrator as any).off('plan:finished', cleanup);
          } catch(e){} };
        (orchestrator as any).on('iterative:finished', cleanup);
        (orchestrator as any).on('plan:finished', cleanup);
        // ensure we cleanup additional listeners
        (orchestrator as any).on('iterative:finished', () => { try { (orchestrator as any).off('vision:clickSuccess', onVisionClick); (orchestrator as any).off('step:exec', onStepExec); } catch(e){} });
        (orchestrator as any).on('plan:finished', () => { try { (orchestrator as any).off('vision:clickSuccess', onVisionClick); (orchestrator as any).off('step:exec', onStepExec); } catch(e){} });
      }
    } catch(e) { console.warn('runAgentPrompt: failed to attach navigation replan handler', String(e)); }

    // Before executing, remove planner-inserted navigate steps that would
    // override the orchestrator's resolved target or active task context.
    try {
      const activeNow = await getMemory('active-task').catch(()=>null);
      if (Array.isArray(plan) && plan.length > 0) {
        for (let i = plan.length - 1; i >= 0; i--) {
          const s = plan[i];
          if (!s || s.action !== 'navigate' || !s.url) continue;
          try {
            const h = (new URL(String(s.url))).hostname.replace(/^www\./i,'').toLowerCase();
            // allow navigate only when it matches resolved target host (if present)
            if (targetHostForOrch && h !== targetHostForOrch) {
              plan.splice(i, 1);
              console.log('runAgentPrompt: removed planner-inserted navigate to', h, 'that differs from resolved target host', targetHostForOrch);
              try { logToFile('agent-decisions.log', `planner_navigate_removed host=${h} targetHost=${targetHostForOrch} stepIndex=${i}\n`); } catch(e){}
            }
          } catch(e){}
        }
      }
    } catch(e) { console.warn('runAgentPrompt: failed to prune planner navigates', String(e)); }

    // Assert domain consistency: if orchestrator is on a different host than the
    // resolved target, treat as a new intent boundary: clear active-task and
    // prepend a navigate to the resolved target so we start from the correct context.
    try {
      if (targetUrlForOrch && targetHostForOrch && orchestrator && (orchestrator as any).webContents && typeof ((orchestrator as any).webContents.getURL) === 'function') {
        try {
          const cur = String(((orchestrator as any).webContents).getURL() || '');
          const curHost = (()=>{ try { return (new URL(cur)).hostname.replace(/^www\./i,'').toLowerCase(); } catch(e){ return null; } })();
          if (curHost && curHost !== targetHostForOrch) {
            console.log('runAgentPrompt: current host', curHost, '!= resolved target host', targetHostForOrch, '- treating as new task and inserting navigate');
            try { await deleteMemory('active-task'); } catch(e) { console.warn('runAgentPrompt: failed to delete active-task before domain-assert navigate', String(e)); }
            try { if (orchestrator && typeof (orchestrator as any).setInteractionLocked === 'function') (orchestrator as any).setInteractionLocked(false); } catch(e){}
            // prepend explicit navigate to target to ensure correct context
            plan = Array.isArray(plan) ? ([{ action: 'navigate', url: String(targetUrlForOrch) }, { action: 'wait', ms: 900 }].concat(plan)) : plan;
            try { logToFile('agent-decisions.log', `task_reset:true reason=domain_mismatch priorHost=${curHost} targetHost=${targetHostForOrch}\n`); } catch(e){}
          }
        } catch(e) {}
      }
    } catch(e) { console.warn('runAgentPrompt: domain-assertion failed', String(e)); }

    try {
      const hasClicks = Array.isArray(plan) && plan.some((s:any)=> s && (s.action === 'click' || s.action === 'type' || (s.action === 'tool' && String(s.name||'').toLowerCase()==='vision-omni') ) );
      if (hasClicks) {
        // execute synchronously and surface errors if verifier fails
        await orchestrator.runPlan(plan, { persist: true, iterative: true, goal: String(prompt || ''), maxIterations: 6, disableSearchFallback, targetUrl: targetUrlForOrch, targetHost: targetHostForOrch });
        return { success: true, plan };
      } else {
        // fire-and-forget for purely non-actionable plans
        orchestrator.runPlan(plan, { persist: true, iterative: true, goal: String(prompt || ''), maxIterations: 6, disableSearchFallback, targetUrl: targetUrlForOrch, targetHost: targetHostForOrch }).catch((e: any) => console.error('orchestrator failed', e));
        return { success: true, plan };
      }
    } catch (e) {
      console.error('orchestrator failed during synchronous runPlan', e);
      return { success: false, error: String(e), plan };
    }
  } catch (e) {
    console.error('runAgentPrompt orchestration error', e);
    return { success: false, error: String(e), plan };
  }
}
