const fs = require('fs');
const path = require('path');
const home = process.env.HOME || process.env.USERPROFILE || '.';
const logsDir = path.join(home, 'Library', 'Application Support', 'conductor', 'logs');

function normalizePlan(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    try {
      if (!item) continue;
      if (typeof item === 'string') {
        const s = item.trim();
        const m = s.match(/https?:\/\/[^\n\s)]+/i);
        const url = m ? m[0] : (s.match(/([\w.-]+\.[a-z]{2,6})/) ? ('https://' + s) : s);
        out.push({ action: 'navigate', url });
        continue;
      }
      if (typeof item === 'object') {
        if (typeof item.action === 'string') { out.push(item); continue; }
        if (item.selector && typeof item.selector === 'string' && typeof item.text === 'string') {
          out.push({ action: 'type', selector: item.selector, text: item.text });
          continue;
        }
        if (!item.action && item.selector && (item.click === true || item.click === 'true')) {
          out.push({ action: 'click', selector: item.selector });
          continue;
        }
        if (item.navigate) {
          const url = (typeof item.navigate === 'string') ? item.navigate : (item.navigate.url || String(item.navigate));
          out.push({ action: 'navigate', url });
          continue;
        }
        if (item.url && !item.action) { out.push({ action: 'navigate', url: String(item.url) }); continue; }
        if (item.click) { const sel = typeof item.click === 'string' ? item.click : (item.click.selector || ''); out.push({ action: 'click', selector: sel }); continue; }
        if (item.type) {
          if (typeof item.type === 'string') {
            const t = item.type.trim();
            if (/\[|#|\.|input|textarea|select|\]/i.test(t) && typeof item.text === 'string') {
              out.push({ action: 'type', selector: item.type, text: item.text });
              continue;
            }
            out.push({ action: 'type', selector: item.selector || '', text: item.type });
            continue;
          }
          if (typeof item.type === 'object') {
            out.push({ action: 'type', selector: item.type.selector || item.selector || '', text: item.type.text || item.text || '' });
            continue;
          }
        }
        if (!item.type && item.selector && item.text) { out.push({ action: 'type', selector: String(item.selector), text: String(item.text) }); continue; }
        if (item.wait) { out.push({ action: 'wait', ms: Number(item.wait) || Number(item.ms) || 500 }); continue; }
        if (item.tool) { out.push({ action: 'tool', name: String(item.tool) }); continue; }
        const keys = Object.keys(item);
        if (keys.length === 1) {
          const k = keys[0]; const v = item[k];
          if (k === 'navigate' || k === 'goto' || k === 'open') { out.push({ action: 'navigate', url: String(v) }); continue; }
          if (k === 'click') { out.push({ action: 'click', selector: String(v) }); continue; }
        }
      }
    } catch (e) { continue; }
  }
  return out;
}

function isJobPrompt(prompt) {
  return /\bjob(s)?\b|\bcareer(s)?\b|\bopening(s)?\b|\bposition(s)?\b/i.test(prompt);
}

function coercionPlanFor(prompt) {
  const cm = prompt.match(/(?:in|at|for)\s+([A-Za-z0-9._&-]+)/i) || prompt.match(/\b([A-Za-z0-9._&-]+)\b\s*(?:website|careers|jobs)/i);
  const company = cm ? String(cm[1]).replace(/[^A-Za-z0-9._&-]/g, '') : null;
  if (company) {
    const host = company.toLowerCase();
    const candidates = [
      `https://www.${host}.com/careers`,`https://www.${host}.com/jobs`,`https://careers.${host}.com`
    ];
    return [{ action: 'navigate', url: candidates[0] }, { action: 'wait', ms: 3000 }, { action: 'tool', name: 'extract-jobs' }];
  }
  const searchUrl = 'https://www.google.com/search?q=' + encodeURIComponent(prompt + ' careers');
  return [{ action: 'navigate', url: searchUrl }, { action: 'wait', ms: 3000 }, { action: 'tool', name: 'extract-jobs' }];
}

function run() {
  if (!fs.existsSync(logsDir)) { console.error('Logs dir not found:', logsDir); process.exit(1); }
  const files = fs.readdirSync(logsDir).filter(f => f.startsWith('agent-run-') && f.endsWith('.json')).sort();
  const results = [];
  for (const f of files) {
    try {
      const content = fs.readFileSync(path.join(logsDir, f), 'utf8');
      const obj = JSON.parse(content);
      const prompt = obj.prompt || '';
      const origPlan = (obj.res && obj.res.plan) || obj.plan || [];
      const norm = normalizePlan(origPlan);
      const job = isJobPrompt(prompt);
      const coercion = (norm.length === 0 && job) ? coercionPlanFor(prompt) : null;
      results.push({ file: f, prompt: prompt, origLen: (Array.isArray(origPlan) ? origPlan.length : 0), normLen: norm.length, job, coercionSuggested: !!coercion });
    } catch (e) {
      results.push({ file: f, error: String(e) });
    }
  }

  let total = results.length, nonEmpty = results.filter(r => r.normLen && r.normLen > 0).length, empty = results.filter(r => !r.normLen).length, coercible = results.filter(r => r.coercionSuggested).length;
  console.log('Processed', total, 'agent-run files');
  console.log('Normalized non-empty:', nonEmpty, 'empty:', empty, 'coercionSuggested:', coercible);
  console.log('Details:');
  for (const r of results) {
    if (r.error) console.log(r.file, 'ERROR', r.error);
    else console.log(r.file, '| prompt:', JSON.stringify(r.prompt).slice(0,80), '| orig:', r.origLen, 'norm:', r.normLen, r.job ? '|job' : '', r.coercionSuggested ? '|coercionSuggested' : '');
  }
}

run();
