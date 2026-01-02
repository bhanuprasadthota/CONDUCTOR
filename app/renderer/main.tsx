import React, { useState } from "react";
import ReactDOM from "react-dom/client";

function PersonalInfoPanel({ addLog }: { addLog: (s: string) => void }) {
  const [personal, setPersonal] = React.useState<Record<string, string>>({});
  const [loading, setLoading] = React.useState(true);
  const [search, setSearch] = React.useState("");

  const defaultKeys = ["Name", "DOB", "Phone", "Email", "Address"];

  React.useEffect(() => {
    (async () => {
      try {
        // @ts-ignore
        if (window.memory && window.memory.get) {
          // @ts-ignore
          const res = await window.memory.get('personal-info');
          if (res?.success && res.record && res.record.data && typeof res.record.data === 'object') {
            setPersonal(res.record.data || {});
          } else {
            setPersonal({});
          }
        }
      } catch (e) {
        setPersonal({});
      } finally {
        setLoading(false);
      }
    })();
    try {
      // @ts-ignore
      if (window.personalInfo && window.personalInfo.onUpdated) {
        // @ts-ignore
        const off = window.personalInfo.onUpdated(({ key, value }: any) => {
          setPersonal((p) => ({ ...p, [key]: value }));
        });
        return () => { try { off && off(); } catch (e) {} };
      }
    } catch (e) {}
  }, []);

  function setField(k: string, v: string) {
    setPersonal((p) => ({ ...p, [k]: v }));
  }

  async function save() {
    try {
      // @ts-ignore
      if (window.memory && window.memory.set) {
        // @ts-ignore
        const res = await window.memory.set({ id: 'personal-info', title: 'Personal Info', text: '', data: personal, tags: ['personal'] });
        if (res?.success) {
          addLog('Saved personal info');
        } else {
          addLog('Failed to save personal info');
        }
      }
    } catch (e) {
      addLog('Failed to save personal info');
    }
  }

  function addField() {
    const k = window.prompt('Field name (e.g. Middle Name)');
    if (!k) return;
    if (personal[k]) return;
    setPersonal((p) => ({ ...p, [k]: '' }));
  }

  const keys = Array.from(new Set([...defaultKeys, ...Object.keys(personal)]));
  const filtered = keys.filter((k) => {
    if (!search) return true;
    const v = (personal[k] || '').toLowerCase();
    return k.toLowerCase().includes(search.toLowerCase()) || v.includes(search.toLowerCase());
  });

  return (
    <div>
      <div style={{ marginBottom: 8, display: 'flex', gap: 8 }}>
        <input placeholder="Search personal info" value={search} onChange={(e) => setSearch(e.target.value)} style={{ flex: 1, padding: 8, borderRadius: 8, border: '1px solid #e6e9ef' }} />
        <button onClick={addField} style={{ padding: '8px 10px', borderRadius: 8 }}>Add Field</button>
        <button onClick={save} style={{ padding: '8px 10px', borderRadius: 8, background: '#0b5cff', color: 'white', border: 'none' }}>Save</button>
      </div>

      {loading ? <div style={{ color: '#666' }}>Loading…</div> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {filtered.map((k) => (
            <div key={k} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <div style={{ width: 110, fontSize: 13, color: '#333' }}>{k}:</div>
              <input value={personal[k] || ''} onChange={(e) => setField(k, e.target.value)} style={{ flex: 1, padding: 8, borderRadius: 8, border: '1px solid #e6e9ef' }} />
            </div>
          ))}
          {filtered.length === 0 && <div style={{ color: '#666' }}>No matching fields</div>}
        </div>
      )}
    </div>
  );
}

function App() {
  // in-app debug overlay state
  const [diags, setDiags] = React.useState<Array<{ t: string; type: string; text: string }>>([]);
  React.useEffect(() => {
    function push(type: string, text: string) {
      setDiags((d) => [{ t: new Date().toLocaleTimeString(), type, text }, ...d].slice(0, 60));
    }

    const origConsoleError = console.error.bind(console);
    console.error = (...args: any[]) => {
      try { push('console.error', args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); } catch (e) {}
      origConsoleError(...args);
    };

    const onErr = (ev: ErrorEvent) => {
      try { push('error', `${ev.message} ${ev.filename || ''}:${ev.lineno || ''}`); } catch (e) {}
    };
    const onReject = (ev: PromiseRejectionEvent) => {
      try { push('unhandledrejection', String(ev.reason)); } catch (e) {}
    };
    window.addEventListener('error', onErr);
    window.addEventListener('unhandledrejection', onReject as any);
    return () => {
      console.error = origConsoleError;
      window.removeEventListener('error', onErr);
      window.removeEventListener('unhandledrejection', onReject as any);
    };
  }, []);

  const [url, setUrl] = useState("https://www.google.com");
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [domSummary, setDomSummary] = useState<any[] | null>(null);
  const [ready, setReady] = useState(false);
  const messagesRef = React.useRef<HTMLDivElement | null>(null);
  const runningMessageIdRef = React.useRef<string | null>(null);
  const awaitingHumanRef = React.useRef<boolean>(false);
  const [automationPaused, setAutomationPaused] = useState<boolean>(false);
  const [visionEnabled, setVisionEnabled] = useState<boolean>(true);

  React.useEffect(() => {
    try {
      // @ts-ignore
      if (window.conductorOnReady && window.conductorOnReady.on) {
        // @ts-ignore
        window.conductorOnReady.on(() => setReady(true));
      } else {
        setReady(true);
      }
    } catch (err) {
      setReady(true);
    }
    // query automation state if available
    (async () => {
      try {
        // @ts-ignore
        if (window.conductorControl && window.conductorControl.getState) {
          // @ts-ignore
          const s = await window.conductorControl.getState();
          setAutomationPaused(Boolean(s?.paused));
        }
        // query vision enabled state
        try {
          // @ts-ignore
          if ((window as any).orchestratorControl && (window as any).orchestratorControl.getVisionEnabled) {
            // @ts-ignore
            const v = await (window as any).orchestratorControl.getVisionEnabled();
            if (v && typeof v.enabled === 'boolean') setVisionEnabled(Boolean(v.enabled));
          }
        } catch (e) {}
      } catch (e) {}
    })();
  }, []);

  // focus the prompt textarea when the UI becomes ready
  React.useEffect(() => {
    try {
      if (ready) promptRef.current?.focus();
    } catch (e) {}
  }, [ready]);

  async function navigate() {
    await window.conductor.navigate(url);
    addLog(`Navigate -> ${url}`);
  }

  async function takeScreenshot() {
    const b64 = await window.conductor.screenshot();
    setScreenshot("data:image/png;base64," + b64);
    addLog("Took screenshot");
  }

  async function fetchDomSummary() {
    const summary = await window.conductor.domSummary();
    setDomSummary(summary);
    addLog("Fetched DOM summary");
  }

  // chat messages (local only for now)
  const [messages, setMessages] = useState<Array<{ role: "user" | "assistant"; text: string; t: string; id?: string }>>([]);
  const [prompt, setPrompt] = useState("");
  const promptRef = React.useRef<HTMLTextAreaElement | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<"logs" | "memory">("logs");
  const [memories, setMemories] = useState<any[]>([]);
  const [memoryQuery, setMemoryQuery] = useState<string>("");
  const [selectedMemory, setSelectedMemory] = useState<any | null>(null);
  const [revealMap, setRevealMap] = useState<Record<string, boolean>>({});

  function addLog(line: string) {
    const entry = `${new Date().toLocaleTimeString()} — ${line}`;
    setLogs((l) => [...l, entry]);
    (async () => {
      try {
        // @ts-ignore
        if (window.logs && window.logs.append) {
          // @ts-ignore
          await window.logs.append(entry);
        }
      } catch (e) {
        // ignore
      }
    })();
  }
  const logsRef = React.useRef<HTMLDivElement | null>(null);
  const [awaitingHuman, setAwaitingHuman] = useState<boolean>(false);
  const [runningPlan, setRunningPlan] = useState<boolean>(false);
  const [pausedPayload, setPausedPayload] = useState<any | null>(null);
  const [resumeAnswers, setResumeAnswers] = useState<Record<string, any>>({});

  function sendPrompt() {
    const text = prompt.trim();
    if (!text) return;
    const now = new Date().toLocaleTimeString();
    setMessages((m) => [...m, { role: "user", text, t: now }]);
    setPrompt("");
    try { promptRef.current?.focus(); } catch (e) {}
    addLog(`Sent prompt: ${text}`);
    // prefer agent (LLM) if available
    (async () => {
      // wait a short while for `window.agent` to be exposed by the preload
      async function waitForAgent(timeout = 5000) {
        const start = Date.now();
        while (Date.now() - start < timeout) {
          // @ts-ignore
          if ((window as any).agent && (window as any).agent.planAndRun) return (window as any).agent;
          // eslint-disable-next-line no-await-in-loop
          await new Promise((r) => setTimeout(r, 100));
        }
        return null;
      }
      try {
        // debug: log whether agent API is available in renderer
        try { console.log('DEBUG: window.agent available?', Boolean((window as any).agent), 'planAndRun?', Boolean((window as any).agent?.planAndRun)); } catch (e) {}
        // wait for agent to be available (preload may initialize slightly later)
        // @ts-ignore
        const agentApi = await waitForAgent(2000);
        // @ts-ignore
        if (agentApi && agentApi.planAndRun) {
          // show immediate assistant feedback (single updatable message)
          const statusId = `agent-status-${Date.now()}`;
          runningMessageIdRef.current = statusId;
          setMessages((m) => [...m, { role: "assistant", text: "Please wait — taking you to the browser...", t: new Date().toLocaleTimeString(), id: statusId }]);
          setRunningPlan(true);
          // subscribe to orchestrator finished to clear running state
          let offFinished: any = null;
          let offPaused: any = null;
          let offError: any = null;
          let offTool: any = null;
          try {
            // @ts-ignore
            if (window.orchestrator && window.orchestrator.onFinished) {
              // @ts-ignore
              offFinished = window.orchestrator.onFinished(() => {
                try {
                  // unsubscribe immediately to avoid duplicate firings
                  try { offFinished && offFinished(); } catch (e) {}
                  offFinished = null;
                } catch (e) {}

                // If we're awaiting human input, don't overwrite the paused question bubble
                if (awaitingHumanRef.current) {
                  setRunningPlan(false);
                  addLog('Agent plan finished (paused)');
                  return;
                }

                setRunningPlan(false);
                addLog('Agent plan finished');
                const id = runningMessageIdRef.current;
                if (id) {
                  setMessages((prev) => prev.map((msg) => msg.id === id ? { ...msg, text: 'Finished executing plan.', t: new Date().toLocaleTimeString() } : msg));
                  runningMessageIdRef.current = null;
                } else {
                  setMessages((m) => [...m, { role: 'assistant', text: 'Finished executing plan.', t: new Date().toLocaleTimeString() }]);
                }
              });
            }
            // @ts-ignore
            if (window.orchestrator && window.orchestrator.onPaused) {
              // @ts-ignore
              offPaused = window.orchestrator.onPaused((data: any) => {
                setAwaitingHuman(true);
                setPausedPayload(data || null);
                // initialize answers map for missing fields
                try {
                  const missing = Array.isArray(data?.missing) ? data.missing : [];
                  const map: Record<string, any> = {};
                  missing.forEach((m: any) => {
                    const key = (m && m.name) ? String(m.name) : String(m.selector || 'field');
                    map[key] = '';
                  });
                  setResumeAnswers(map);
                } catch (e) { setResumeAnswers({}); }
                addLog(`Automation paused: ${data?.reason ?? 'awaiting human'}`);
                // update the running assistant message to reflect the pause reason
                const id = runningMessageIdRef.current;
                const reasonText = data?.question || data?.reason || 'Please inspect the page and continue';
                if (id) {
                  setMessages((prev) => prev.map((msg) => msg.id === id ? { ...msg, text: String(reasonText), t: new Date().toLocaleTimeString() } : msg));
                } else {
                  // No running id: replace the most recent assistant message and ensure it has an id
                  setMessages((prev) => {
                    const copy = prev.slice();
                    for (let k = copy.length - 1; k >= 0; k--) {
                      if (copy[k].role === 'assistant') {
                        const newId = copy[k].id || `msg-${Date.now()}`;
                        copy[k] = { ...copy[k], id: newId, text: String(reasonText), t: new Date().toLocaleTimeString() };
                        // track this as the running message so future handlers can update/clear it
                        runningMessageIdRef.current = newId;
                        return copy;
                      }
                    }
                    // fallback: append if no assistant message exists
                    const newId = `msg-${Date.now()}`;
                    runningMessageIdRef.current = newId;
                    return [...prev, { role: 'assistant', id: newId, text: String(reasonText), t: new Date().toLocaleTimeString() }];
                  });
                }
              });
            }
            // @ts-ignore
            if (window.orchestrator && window.orchestrator.onStepError) {
              // @ts-ignore
              offError = window.orchestrator.onStepError((data: any) => {
                try { offError && offError(); } catch (e) {}
                try { offFinished && offFinished(); } catch (e) {}
                try { offPaused && offPaused(); } catch (e) {}
                setRunningPlan(false);
                addLog(`Automation step error: ${data?.error || 'unknown'}`);
                const id = runningMessageIdRef.current;
                const errText = `Error: ${data?.error || 'step failed'}`;
                if (id) {
                  setMessages((prev) => prev.map((msg) => msg.id === id ? { ...msg, text: errText, t: new Date().toLocaleTimeString() } : msg));
                  runningMessageIdRef.current = null;
                } else {
                  setMessages((m) => [...m, { role: 'assistant', text: errText, t: new Date().toLocaleTimeString() }]);
                }
              });
            }
              // @ts-ignore
              if (window.orchestrator && window.orchestrator.onToolResult) {
                // @ts-ignore
                offTool = window.orchestrator.onToolResult((data: any) => {
                  try { offTool && offTool(); } catch (e) {}
                  try { offFinished && offFinished(); } catch (e) {}
                  try { offPaused && offPaused(); } catch (e) {}
                  try { offError && offError(); } catch (e) {}
                  setRunningPlan(false);
                  addLog(`Tool result: ${data?.tool || 'unknown'}`);
                  const id = runningMessageIdRef.current;
                  if (data?.tool === 'extract-jobs') {
                    const jobs: any[] = (data?.out && (data.out.jobs || data.out)) || [];
                    if (!jobs || jobs.length === 0) {
                      const txt = 'No jobs found.';
                      if (id) {
                        setMessages((prev) => prev.map((msg) => msg.id === id ? { ...msg, text: txt, t: new Date().toLocaleTimeString() } : msg));
                        runningMessageIdRef.current = null;
                      } else {
                        setMessages((m) => [...m, { role: 'assistant', text: txt, t: new Date().toLocaleTimeString() }]);
                      }
                      return;
                    }
                    const top = jobs.slice(0, 5).map((j: any, idx: number) => {
                      const title = String(j.title || j.text || `job ${idx+1}`).slice(0, 80);
                      const href = j.href || j.url || '';
                      return href ? `${title} (${href})` : title;
                    }).join(' • ');
                    const txt = `Found ${jobs.length} job(s): ${top}`;
                    if (id) {
                      setMessages((prev) => prev.map((msg) => msg.id === id ? { ...msg, text: txt, t: new Date().toLocaleTimeString() } : msg));
                      runningMessageIdRef.current = null;
                    } else {
                      setMessages((m) => [...m, { role: 'assistant', text: txt, t: new Date().toLocaleTimeString() }]);
                    }
                  } else {
                    const txt = `Tool ${data?.tool || 'unknown'} finished`;
                    if (id) {
                      setMessages((prev) => prev.map((msg) => msg.id === id ? { ...msg, text: txt, t: new Date().toLocaleTimeString() } : msg));
                      runningMessageIdRef.current = null;
                    } else {
                      setMessages((m) => [...m, { role: 'assistant', text: txt, t: new Date().toLocaleTimeString() }]);
                    }
                  }
                });
              }
          } catch (e) {}

          // @ts-ignore
          const res = await agentApi.planAndRun(text);
          // If agent indicated it resumed an active task, surface that in the UI
          try {
            if (res && res.resumed) {
              addLog('Agent resumed active task');
              const idr = runningMessageIdRef.current;
              const resumeTxt = 'Resumed previous task — applying your answer.';
              if (idr) {
                setMessages((prev) => prev.map((msg) => msg.id === idr ? { ...msg, text: resumeTxt, t: new Date().toLocaleTimeString() } : msg));
                runningMessageIdRef.current = null;
              } else {
                setMessages((m) => [...m, { role: 'assistant', text: resumeTxt, t: new Date().toLocaleTimeString() }]);
              }
            }
          } catch (e) {}

          if (!res || !res.success) {
            const errMsg = `Failed to start agent: ${res?.error || 'unknown'}`;
            addLog(`Agent failed to start: ${res?.error || 'unknown'}`);
            setRunningPlan(false);
            const id = runningMessageIdRef.current;
            if (id) {
              setMessages((prev) => prev.map((msg) => msg.id === id ? { ...msg, text: errMsg, t: new Date().toLocaleTimeString() } : msg));
              runningMessageIdRef.current = null;
            } else {
              setMessages((m) => [...m, { role: 'assistant', text: errMsg, t: new Date().toLocaleTimeString() }]);
            }
            try { offFinished && offFinished(); } catch (e) {}
            try { offPaused && offPaused(); } catch (e) {}
          } else {
            addLog('Agent started');
          }
          return;
        }
      } catch (e) {}
      // fallback: do not auto-run automation during debugging to avoid overlapping runs
      try {
        const plan = planFromPrompt(text);
        addLog('Agent not available — generated fallback plan (not auto-running during debug)');
        setMessages((m) => [...m, { role: 'assistant', text: "Agent not available — generated fallback plan (not auto-running during debug).", t: new Date().toLocaleTimeString() }]);
      } catch (e) {
        setMessages((m) => [...m, { role: "assistant", text: "Acknowledged. I'll try to navigate and act on that.", t: new Date().toLocaleTimeString() }]);
        addLog("Assistant acknowledged prompt");
      }
    })();
  }

  // UI: handler to submit resume answers back to main/orchestrator
  async function submitResume(answers: Record<string, any>) {
    try {
      // send resume payload to main process via preload-exposed API
      // @ts-ignore
      if ((window as any).orchestratorControl && (window as any).orchestratorControl.resume) {
        // @ts-ignore
        await (window as any).orchestratorControl.resume(answers || {});
        addLog('Sent resume answers to orchestrator');
      }
    } catch (e) {
      addLog('Failed to send resume answers');
    } finally {
      setAwaitingHuman(false);
      setPausedPayload(null);
      setResumeAnswers({});
    }
  }

  // lightweight rule-based planner: convert prompt -> list of actions
  function planFromPrompt(text: string) {
    const trimmed = text.trim();
    const steps: any[] = [];
    const urlLike = /^(https?:\/\/)/i.test(trimmed) || /\.[a-z]{2,3}(\/|$)/i.test(trimmed);

    // Detect booking-style prompts and prefer clicking the top search result
    const bookingMatch = trimmed.match(/\b(?:book|reserve|find)\b[\s\S]{0,120}?\b(?:room|hotel|suite|inn|resort)\b/i);
    if (bookingMatch) {
      const q = encodeURIComponent(trimmed);
      steps.push({ action: "navigate", url: `https://www.google.com/search?q=${q}` });
      steps.push({ action: "wait", ms: 600 });
      // try to click the top organic result (fallback to human if not found)
      steps.push({ action: "click", selector: "#search a" });
      steps.push({ action: "wait", ms: 800 });
      steps.push({ action: "awaitHuman", reason: `Please verify booking details on the top result for: ${trimmed}` });
      return steps;
    }
    if (urlLike) {
      const target = trimmed.startsWith("http") ? trimmed : `https://${trimmed}`;
      steps.push({ action: "navigate", url: target });
      steps.push({ action: "wait", ms: 500 });
      steps.push({ action: "awaitHuman", reason: `Please interact with ${target} if needed` });
      return steps;
    }

    // direct-price queries: "price of Tesla Model Y in MA" -> Google search
    const priceMatch = trimmed.match(/(?:price of|what(?:'|’)s the price of|what is the price of|how much(?: does)?|cost of)\s+(.+?)\s+(?:in|at|for)\s+([A-Za-z0-9\s\.]+)/i);
    if (priceMatch) {
      const item = priceMatch[1].trim();
      const loc = priceMatch[2].trim();
      const q = encodeURIComponent(`${item} price ${loc}`);
      steps.push({ action: "navigate", url: `https://www.google.com/search?q=${q}` });
      steps.push({ action: "awaitHuman", reason: `Please inspect the prices for ${item} in ${loc}` });
      return steps;
    }

    // simpler pattern: "price of X" without location
    const priceSimple = trimmed.match(/(?:price of|what(?:'|’)s the price of|what is the price of|how much(?: does)?|cost of)\s+(.+)/i);
    if (priceSimple) {
      const item = priceSimple[1].trim();
      const q = encodeURIComponent(`${item} price`);
      steps.push({ action: "navigate", url: `https://www.google.com/search?q=${q}` });
      steps.push({ action: "awaitHuman", reason: `Please inspect prices for ${item}` });
      return steps;
    }

    const m = trimmed.match(/(?:go to|open|navigate to)\s+(.+)/i);
    if (m && m[1]) {
      let target = m[1].trim();
      if (!/^https?:\/\//i.test(target)) target = `https://${target}`;
      steps.push({ action: "navigate", url: target });
      steps.push({ action: "awaitHuman", reason: `Please verify or complete steps on ${target}` });
      return steps;
    }

    const searchMatch = trimmed.match(/search for\s+(.+?)(?:$|\s+on\s+google)/i);
    if (searchMatch && searchMatch[1]) {
      const q = encodeURIComponent(searchMatch[1].trim());
      steps.push({ action: "navigate", url: `https://www.google.com/search?q=${q}` });
      steps.push({ action: "awaitHuman", reason: `Please inspect search results for: ${searchMatch[1].trim()}` });
      return steps;
    }

    // fallback: ask the user to guide the agent
    steps.push({ action: "navigate", url: "https://www.google.com" });
    steps.push({ action: "awaitHuman", reason: `Planned from prompt: ${trimmed}` });
    return steps;
  }

  // auto-scroll to bottom when messages change
  React.useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // keep a ref of awaitingHuman so callbacks see the latest value
  React.useEffect(() => {
    awaitingHumanRef.current = awaitingHuman;
  }, [awaitingHuman]);

  // simple heuristic: if prompt is a URL or contains 'go to' or 'open', attempt navigation
  async function handlePromptAction(text: string) {
    const trimmed = text.trim();
    const urlLike = /^(https?:\/\/)/i.test(trimmed) || /\.[a-z]{2,3}(\/|$)/i.test(trimmed);
    if (urlLike) {
      const target = trimmed.startsWith("http") ? trimmed : `https://${trimmed}`;
      await window.conductor.navigate(target);
      return;
    }

    const m = trimmed.match(/(?:go to|open|navigate to)\s+(.+)/i);
    if (m && m[1]) {
      let target = m[1].trim();
      if (!/^https?:\/\//i.test(target)) target = `https://${target}`;
      await window.conductor.navigate(target);
      return;
    }
  }

  // subscribe to automation events (paused, log, finished)
  React.useEffect(() => {
    try {
      // @ts-ignore
      if (window.automationEvents) {
        // @ts-ignore
        const offPaused = window.automationEvents.onPaused((data: any) => {
          setAwaitingHuman(true);
          addLog(`Automation paused: ${data?.reason ?? "awaiting human"}`);
        });
        // @ts-ignore
        const offLog = window.automationEvents.onLog((data: any) => {
          addLog(data?.text ?? JSON.stringify(data));
        });
        // @ts-ignore
        const offFinished = window.automationEvents.onFinished(() => {
          setAwaitingHuman(false);
          addLog("Automation finished");
        });

        return () => {
          try { offPaused && offPaused(); } catch (e) {}
          try { offLog && offLog(); } catch (e) {}
          try { offFinished && offFinished(); } catch (e) {}
        };
      }
    } catch (e) {}
  }, []);

  // subscribe to vision events for logging and diagnostics
  React.useEffect(() => {
    try {
      // @ts-ignore
      if (window.orchestrator && window.orchestrator.onVisionAttempt) {
        // @ts-ignore
        const off = window.orchestrator.onVisionAttempt((data: any) => {
          try {
            setDiags((d) => [{ t: new Date().toLocaleTimeString(), type: 'vision.attempt', text: JSON.stringify(data).slice(0, 800) }, ...d].slice(0, 60));
            addLog(`Vision attempt: ${String((data && data.target && (data.target.text || data.target.selector)) || 'target')}`);
          } catch (e) {}
        });
        return () => { try { off && off(); } catch (e) {} };
      }
    } catch (e) {}
  }, []);

  // autoscroll logs when new entries arrive
  React.useEffect(() => {
    const el = logsRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [logs]);

  // load memories when switching to memory tab
  React.useEffect(() => {
    (async () => {
      if (activeTab === "memory") {
        try {
          // @ts-ignore
          if (window.memory && window.memory.list) {
            // @ts-ignore
            const res = await window.memory.list();
            if (res?.success && Array.isArray(res.records)) setMemories(res.records);
          }
        } catch (e) {
          addLog("Failed to load memories");
        }
      }
    })();
  }, [activeTab]);

  return (
    <>
      {/* Debug overlay */}
      <div style={{ position: 'fixed', right: 12, top: 12, width: 360, maxHeight: '40vh', overflow: 'auto', zIndex: 9999 }}>
        {diags.length > 0 && (
          <div style={{ background: 'rgba(255,255,255,0.98)', border: '1px solid #eee', borderRadius: 8, boxShadow: '0 6px 24px rgba(0,0,0,0.08)', padding: 8, fontSize: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <div style={{ fontWeight: 700 }}>Renderer Diagnostics</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={() => setDiags([])} style={{ fontSize: 11, padding: '4px 8px' }}>Clear</button>
              </div>
            </div>
            <div style={{ maxHeight: '30vh', overflow: 'auto' }}>
              {diags.map((d, i) => (
                <div key={i} style={{ padding: '6px 0', borderBottom: '1px solid #f6f7fb' }}>
                  <div style={{ fontSize: 11, color: '#666' }}>{d.t} • {d.type}</div>
                  <div style={{ fontSize: 12, color: '#111', marginTop: 4, whiteSpace: 'pre-wrap' }}>{d.text}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    <div style={{ height: "100%", display: "grid", gridTemplateColumns: "1fr 1fr", gridTemplateRows: "1fr 1fr", gap: 8, background: "#f6f7fb" }}>
      {/* Left: Chat (ChatGPT-like) */}
      <div style={{ gridColumn: "1 / 2", gridRow: "1 / 3", padding: 18, boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 12, minHeight: 0 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div style={{ width: 48, height: 48, borderRadius: 12, background: "linear-gradient(135deg,#0b5cff,#7b61ff)", display: "flex", alignItems: "center", justifyContent: "center", color: "white", fontWeight: 700, fontSize: 18, boxShadow: "0 6px 20px rgba(11,92,255,0.12)" }}>C</div>
            <div style={{ display: "flex", flexDirection: "column" }}>
                <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: 1.2, textTransform: "uppercase", fontFamily: "Manrope, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial" }}>CONDUCTOR</div>
                <div style={{ fontSize: 12, color: "#666", fontFamily: "Manrope, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial" }}>Control and observe automated browsers</div>
            </div>
          </div>

            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div style={{ width: 10, height: 10, borderRadius: 5, background: ready ? "#10b981" : "#f59e0b", boxShadow: ready ? "0 0 8px rgba(16,185,129,0.25)" : "0 0 6px rgba(245,158,11,0.12)" }} />
            <div style={{ color: "#666", fontSize: 13 }}>{ready ? "Ready" : "Initializing..."}</div>
            <button
              onClick={async () => {
                try {
                  // @ts-ignore
                  if (automationPaused) {
                    // resume
                    // @ts-ignore
                    if (window.conductorControl && window.conductorControl.start) await window.conductorControl.start();
                    setAutomationPaused(false);
                    addLog("Automation resumed by user");
                  } else {
                    // pause
                    // @ts-ignore
                    if (window.conductorControl && window.conductorControl.stop) await window.conductorControl.stop();
                    setAutomationPaused(true);
                    addLog("Automation paused by user");
                  }
                } catch (e) {}
              }}
              style={{ marginLeft: 8, padding: "6px 10px", borderRadius: 8, border: "none", background: automationPaused ? "#0b5cff" : "#ef4444", color: "white", cursor: "pointer" }}
            >
              {automationPaused ? "Start" : "Stop"}
            </button>
            <button
              onClick={async () => {
                try {
                  // @ts-ignore
                  if ((window as any).orchestratorControl && (window as any).orchestratorControl.setVisionEnabled) {
                    await (window as any).orchestratorControl.setVisionEnabled(!visionEnabled);
                    setVisionEnabled((s) => !s);
                    addLog(`Vision fallback ${!visionEnabled ? 'enabled' : 'disabled'}`);
                  }
                } catch (e) {
                  addLog('Failed to toggle vision fallback');
                }
              }}
              style={{ marginLeft: 8, padding: "6px 10px", borderRadius: 8, border: "none", background: visionEnabled ? '#0b5cff' : '#6b7280', color: "white", cursor: "pointer" }}
            >
              {visionEnabled ? 'Vision: On' : 'Vision: Off'}
            </button>
            
          </div>
        </div>

        {/* simplified header controls — no inset UI */}

        <div ref={messagesRef} style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 12, background: "white", borderRadius: 8, boxShadow: "0 1px 0 rgba(0,0,0,0.04)", display: "flex", flexDirection: "column" }}>
          {messages.map((m, i) => (
            <div key={i} style={{ display: "flex", gap: 8, alignItems: "flex-end", justifyContent: m.role === "user" ? "flex-end" : "flex-start", marginBottom: 12 }}>
              {m.role === "assistant" && (
                <div style={{ width: 36, height: 36, borderRadius: 18, background: "#0b5cff", color: "white", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700 }}>{'AI'}</div>
              )}

              <div style={{ display: "flex", flexDirection: "column", alignItems: m.role === "user" ? "flex-end" : "flex-start" }}>
                <div style={{ maxWidth: "78%", padding: "12px 16px", borderRadius: 12, background: m.role === "user" ? "#0b5cff" : "#f1f3f5", color: m.role === "user" ? "white" : "#111", boxShadow: "0 1px 0 rgba(0,0,0,0.02)" }}>
                  {m.text}
                </div>
                <div style={{ fontSize: 11, color: "#999", marginTop: 6 }}>{m.t}</div>
              </div>

              {m.role === "user" && (
                <div style={{ width: 36, height: 36 }} />
              )}
            </div>
          ))}
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flex: "none" }}>
          <textarea
            value={prompt}
            ref={promptRef}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                sendPrompt();
                handlePromptAction(prompt);
              }
            }}
            placeholder="Type a prompt and press Enter to send. Shift+Enter for newline."
            style={{ flex: 1, height: 84, maxHeight: 120, resize: "none", overflow: "auto", padding: 10, borderRadius: 8, border: "1px solid #e6e9ef" }}
          />
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <button onClick={() => { sendPrompt(); handlePromptAction(prompt); }} style={{ padding: "8px 12px", borderRadius: 8, background: "#0b5cff", color: "white", border: "none" }}>Send</button>
            <button onClick={() => { setMessages([]); setPrompt(""); }} style={{ padding: "6px 10px", borderRadius: 8, background: "#f1f3f5", border: "none" }}>Reset</button>
          </div>
        </div>
      </div>
      {/* Top-right: Embedded Browser placeholder (BrowserView renders into the window) */}
      <div style={{ position: "relative", gridColumn: "2 / 3", gridRow: "1 / 2", padding: 8, boxSizing: "border-box", background: "#ffffff", borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "inset 0 0 0 1px rgba(16,24,40,0.04)", minHeight: 0 }}>
        <div style={{ textAlign: "center", color: "#666" }}>
          <h3 style={{ margin: 0 }}>Embedded Browser</h3>
          <p style={{ marginTop: 8 }}>The live browser renders in the top-right quadrant.</p>
        </div>

        {awaitingHuman && (
          <div style={{ position: "absolute", inset: 8, borderRadius: 8, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", color: "white", zIndex: 10, padding: 16, flexDirection: "column", gap: 12 }}>
            <div style={{ fontSize: 18, fontWeight: 700 }}>Automation Paused</div>
            <div style={{ maxWidth: "68%", textAlign: "center", color: "rgba(255,255,255,0.95)" }}>{pausedPayload?.question || pausedPayload?.reason || 'The automation is waiting for human input on the embedded page.'}</div>

            {pausedPayload && Array.isArray(pausedPayload.missing) && pausedPayload.missing.length > 0 && (
              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8, width: '60%' }}>
                {pausedPayload.missing.map((m: any, idx: number) => {
                  const key = (m && m.name) ? String(m.name) : String(m.selector || `field${idx}`);
                  return (
                    <div key={key} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <div style={{ width: 140, fontSize: 13, color: '#fff' }}>{(m && m.name) ? m.name : m.selector}:</div>
                      <input value={resumeAnswers[key] || ''} onChange={(e) => setResumeAnswers((s) => ({ ...s, [key]: e.target.value }))} style={{ flex: 1, padding: 8, borderRadius: 8, border: '1px solid rgba(255,255,255,0.2)' }} />
                    </div>
                  );
                })}
              </div>
            )}

            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <button
                onClick={async () => {
                  try {
                    await submitResume(resumeAnswers || {});
                    addLog('User provided answers and resumed automation');
                  } catch (e) {
                    addLog('Failed to submit answers');
                  }
                }}
                style={{ padding: "8px 12px", borderRadius: 8, border: "none", background: "#10b981", color: "white" }}
              >
                Submit Answers & Resume
              </button>
              <button
                onClick={async () => {
                  try {
                    // continue without answers
                    await submitResume({});
                    addLog('User resumed automation without answers');
                  } catch (e) {
                    addLog('Failed to resume automation');
                  }
                }}
                style={{ padding: "8px 12px", borderRadius: 8, border: "none", background: "#6b7280", color: "white" }}
              >
                Continue (no answers)
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom-right: Personal Info (user-facing only) */}
      <div style={{ gridColumn: "2 / 3", gridRow: "2 / 3", padding: 12, boxSizing: "border-box", background: "#fff", borderRadius: 8, overflow: "auto" }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <div style={{ fontSize: 18, fontWeight: 700 }}>Your personal info</div>
            <div style={{ fontSize: 12, color: '#666' }}>Editable fields stored locally for you</div>
          </div>
        </div>

        <PersonalInfoPanel addLog={addLog} />
      </div>
      
    </div>
    </>
  );
}

// Ensure we don't call createRoot multiple times during HMR reloads
const rootEl = document.getElementById("root")!;
declare global {
  interface Window { __conductor_root?: any }
}
if (!(window as any).__conductor_root) {
  (window as any).__conductor_root = ReactDOM.createRoot(rootEl);
}
(window as any).__conductor_root.render(<App />);
