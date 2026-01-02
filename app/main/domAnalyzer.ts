import { planWithOpenAI } from './llm';

// analyzeDomForGoal: given a user goal and a dom snapshot (distilled), ask the LLM
// to return a JSON array of canonical steps: { action: 'navigate'|'click'|'type'|'wait'|'tool'|'awaitHuman', ... }

export async function analyzeDomForGoal(goal: string, domSnapshot: any): Promise<{ plan: any[]; raw: any; distilled: any }> {
  // Build a concise prompt including the distilled snapshot
  const distilled = {
    url: domSnapshot?.url || 'unknown',
    title: domSnapshot?.title || '',
    forms: (domSnapshot?.forms || []).slice(0,10),
    elements: (domSnapshot?.elements || []).slice(0,80).map((e: any) => ({ tag: e.tag, text: (e.text||'').slice(0,200), selector: e.selector, href: e.href, name: e.name, type: e.type }))
  };

  const system = `You are a browser automation planner. Given a user goal and a DOM snapshot (URL, title, list of candidate interactive elements and forms), return a JSON array of steps to make progress toward the goal. Use only the canonical step schema: \n- navigate: { "action": "navigate", "url": "https://..." }\n- click: { "action": "click", "selector": "CSS_SELECTOR" }\n- type: { "action": "type", "selector": "CSS_SELECTOR", "text": "..." }\n- wait: { "action": "wait", "ms": 1000 }\n- tool: { "action": "tool", "name": "tool-name" }\n- awaitHuman: { "action": "awaitHuman", "reason": "..." }\nRespond ONLY with a JSON array. If unsure, prefer to emit an 'awaitHuman' step asking for clarification.`;

  const user = `Goal: ${goal}\n\nDOM Snapshot:\n${JSON.stringify(distilled, null, 2)}\n\nReturn a minimal sequence of steps (0..10) that uses elements from the snapshot when possible. If navigation to another page is required, include a navigate step. Do not include any explanation or prose.`;

  const raw = await planWithOpenAI(system + '\n\n' + user).catch((e) => { console.warn('analyzeDomForGoal planWithOpenAI failed', String(e)); return null; });
  // planWithOpenAI may return a parsed array or raw text; prefer parsed array
  if (Array.isArray(raw) && raw.length > 0) return { plan: raw, raw, distilled };
  // if it's not a parsed array, try to coerce JSON text out of a string
  if (typeof raw === 'string') {
    const m = raw.match(/\[([\s\S]*)\]/m);
    if (m) {
      try {
        const jsonText = raw.slice(raw.indexOf('['), raw.lastIndexOf(']') + 1);
        const parsed = JSON.parse(jsonText);
        if (Array.isArray(parsed)) return { plan: parsed, raw, distilled };
      } catch (e) {
        // fallthrough
      }
    }
  }
  // best-effort: return an awaitHuman step as the plan and include raw response
  return { plan: [{ action: 'awaitHuman', reason: 'Could not determine actions from DOM snapshot. Please guide the agent.' }], raw, distilled };
}
