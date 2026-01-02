import https from "https";

export async function planWithOpenAI(prompt: string): Promise<any> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY not set in environment");
  // Strongly request machine-readable JSON only with explicit schema and example to reduce parse errors
  const systemMsg = `You are an assistant that converts a user goal into a JSON array of browser automation steps. Respond with JSON only — no prose, no explanation.

Output schema: an array of step objects. Each step object MUST include an \"action\" field with one of: \"navigate\", \"click\", \"type\", \"wait\", \"tool\", \"awaitHuman\".
- navigate: { "action": "navigate", "url": "https://..." }
- click:    { "action": "click", "selector": "CSS_SELECTOR_OR_TEXT" }
- type:     { "action": "type", "selector": "CSS_SELECTOR", "text": "..." }
- wait:     { "action": "wait", "ms": 500 }
- tool:     { "action": "tool", "name": "dom-capture" }
- awaitHuman:{ "action": "awaitHuman", "reason": "..." }

Return only a JSON array. Example:
[
  { "action": "navigate", "url": "https://www.tesla.com" },
  { "action": "click", "selector": ".inventory-button" },
  { "action": "awaitHuman", "reason": "Please inspect the results" }
]
 
 Guidance: If the user mentions a service or brand by name but does NOT provide an explicit URL, prefer producing a search-based plan (navigate to a Google search for the user-provided terms, then awaitHuman) rather than guessing or inventing a specific domain. Only return a direct "navigate" to a domain when the user explicitly provides a URL or the prompt clearly contains an exact domain string.
Important rule: Do NOT invent CSS selectors or make up DOM selectors. If you cannot be sure a selector exists on the live page, do NOT return a "click" or "type" step with a guessed selector. Instead, return a tool step (for example: {"action":"tool","name":"vision-omni","goal":"<brief goal>"}) so the system can perform visual grounding. This rule is mandatory and must be followed for all "click" and "type" steps.
`;

  const postData = JSON.stringify({
    model: "gpt-3.5-turbo",
    messages: [
      { role: "system", content: systemMsg },
      { role: "user", content: `Convert the following goal into a sequence of steps exactly as JSON array (no additional text): ${prompt}` }
    ],
    temperature: 0.0,
    max_tokens: 400
  });

  const options = {
    hostname: "api.openai.com",
    port: 443,
    path: "/v1/chat/completions",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
      "Content-Length": Buffer.byteLength(postData)
    }
  };

  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          const body = JSON.parse(data.toString());
          const content = body?.choices?.[0]?.message?.content;
          if (!content) return resolve([]);
          // try direct parse first
          try {
            const parsedDirect = JSON.parse(content);
            return resolve(parsedDirect);
          } catch (e) {
            // fallback: extract first JSON array substring
            const m = content.match(/\[[\s\S]*\]/m);
            if (m && m[0]) {
              try {
                const parsed = JSON.parse(m[0]);
                return resolve(parsed);
              } catch (pe) {
                // attempt minor fixes: remove trailing commas
                const cleaned = m[0].replace(/,\s*\]/g, ']') // trailing comma before ]
                                       .replace(/,\s*\}/g, '}');
                try {
                  const parsed2 = JSON.parse(cleaned);
                  return resolve(parsed2);
                } catch (pe2) {
                  // give up
                }
              }
            }
          }
          // fallback: return empty array on parse error
          return resolve([]);
        } catch (err) {
          return resolve([]);
        }
      });
    });

    req.on("error", (e) => reject(e));
    req.write(postData);
    req.end();
  });
}

export async function resolveTargetWithOpenAI(prompt: string): Promise<{ url?: string; confidence?: number; reason?: string }> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY not set in environment");
  const systemMsg = `You are an assistant that, given a user's goal, returns a single authoritative target URL to perform that goal on, if one is clearly identifiable.
Respond with JSON only in the exact form: { "url": "https://..." | null, "confidence": 0.0-1.0, "reason": "short justification" }.
If no clear authoritative site can be determined, return {"url": null, "confidence": 0.0, "reason":"no confident target"}.
Do NOT return search URLs. Prefer explicit domains only when confident.`;

  const postData = JSON.stringify({
    model: "gpt-3.5-turbo",
    messages: [
      { role: "system", content: systemMsg },
      { role: "user", content: `Identify authoritative target for: ${prompt}` }
    ],
    temperature: 0.0,
    max_tokens: 200
  });

  const options = {
    hostname: "api.openai.com",
    port: 443,
    path: "/v1/chat/completions",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
      "Content-Length": Buffer.byteLength(postData)
    }
  };

  return new Promise((resolve, reject) => {
    const req = require('https').request(options, (res: any) => {
      let data = "";
      res.on('data', (chunk: any) => (data += chunk));
      res.on('end', () => {
        try {
          const body = JSON.parse(data.toString());
          const content = body?.choices?.[0]?.message?.content || '';
          try {
            const parsed = JSON.parse(content);
            const url = parsed && parsed.url ? String(parsed.url) : null;
            const confidence = parsed && typeof parsed.confidence === 'number' ? Number(parsed.confidence) : 0;
            const reason = parsed && parsed.reason ? String(parsed.reason) : '';
            return resolve({ url: url || undefined, confidence: Number(confidence) || 0, reason: reason || undefined });
          } catch (pe) {
            // try to extract a URL-like substring and a numeric confidence
            const urlMatch = String(content).match(/https?:\/\/[\w\-\.\/:?=&%#]+/i);
            const confMatch = String(content).match(/(confidence|conf):?\s*([0-9]*\.?[0-9]+)/i);
            const url = urlMatch ? urlMatch[0] : null;
            const confidence = confMatch ? Number(confMatch[2]) : 0;
            return resolve({ url: url || undefined, confidence: Number(confidence) || 0, reason: String(content).slice(0, 200) });
          }
        } catch (err) {
          return resolve({ url: undefined, confidence: 0, reason: 'parse error' });
        }
      });
    });
    req.on('error', (e: any) => reject(e));
    req.write(postData);
    req.end();
  });
}

export async function rankVisionCandidatesWithOpenAI(intentText: string, candidates: any[]): Promise<{ index: number | null; confidence: number; reason?: string }> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return { index: null, confidence: 0, reason: 'no-api-key' };
  const systemMsg = `You are an assistant that, given a short user intent and a list of visual candidates (with their visible text), select the single best candidate that most likely corresponds to the user's intent. Respond with JSON only in the form: {"index": <number|null>, "confidence": 0.0-1.0, "reason": "brief justification"}. Index is the zero-based index into the provided candidates array. If none match, return index:null and confidence:0.0.`;

  // build a user content listing candidates succinctly
  let userContent = `Intent: ${String(intentText || '')}\nCandidates:\n`;
  for (let i = 0; i < (candidates || []).length; i++) {
    const c = candidates[i] || {};
    const t = String(c.text || c.label || '').replace(/\s+/g, ' ').slice(0, 300);
    userContent += `${i}: "${t}"` + (c.selector ? ` selector:${String(c.selector)}` : '') + ` score:${Number(c.score||0).toFixed(2)}\n`;
  }

  const postData = JSON.stringify({
    model: 'gpt-3.5-turbo',
    messages: [
      { role: 'system', content: systemMsg },
      { role: 'user', content: userContent }
    ],
    temperature: 0.0,
    max_tokens: 200
  });

  const options = {
    hostname: 'api.openai.com', port: 443, path: '/v1/chat/completions', method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}`, 'Content-Length': Buffer.byteLength(postData) }
  };

  return new Promise((resolve) => {
    const req = require('https').request(options, (res: any) => {
      let data = '';
      res.on('data', (chunk: any) => data += chunk);
      res.on('end', () => {
        try {
          const body = JSON.parse(data.toString());
          const content = body?.choices?.[0]?.message?.content || '';
          try {
            const parsed = JSON.parse(content);
            const idx = (parsed && (typeof parsed.index === 'number')) ? Number(parsed.index) : null;
            const conf = (parsed && typeof parsed.confidence === 'number') ? Number(parsed.confidence) : 0;
            const reason = parsed && parsed.reason ? String(parsed.reason) : '';
            return resolve({ index: idx, confidence: Number(conf) || 0, reason: reason || undefined });
          } catch (pe) {
            // try to extract index and confidence via regex
            const idxm = String(content).match(/index\s*[:=]?\s*(\d+)/i);
            const confm = String(content).match(/(confidence|conf)\s*[:=]?\s*([0-9]*\.?[0-9]+)/i);
            const idx = idxm ? Number(idxm[1]) : null;
            const conf = confm ? Number(confm[2]) : 0;
            return resolve({ index: idx, confidence: Number(conf) || 0, reason: String(content).slice(0, 300) });
          }
        } catch (err) {
          return resolve({ index: null, confidence: 0, reason: 'parse-error' });
        }
      });
    });
    req.on('error', () => resolve({ index: null, confidence: 0, reason: 'request-failed' }));
    req.write(postData);
    req.end();
  });
}
