import { contextBridge, ipcRenderer } from "electron";

// log preload start (best-effort) so main logs show preload lifecycle
(async () => {
  try {
    await ipcRenderer.invoke('logs:append', `preload: initializing`);
  } catch (e) {}
})();

function safeExpose(name: string, api: any) {
  try {
    contextBridge.exposeInMainWorld(name, api);
  } catch (e) {
    // If another script already created this property, don't throw — log and continue.
    try { console.warn(`preload: failed to expose ${name}:`, String(e)); } catch (_e) {}
    try { ipcRenderer.invoke('logs:append', `preload: failed to expose ${name}: ${String(e)}`); } catch (_e) {}
  }
}

safeExpose("conductor", {
  navigate: (url: string) => ipcRenderer.invoke("browser:navigate", url),
  click: (selector: string) => ipcRenderer.invoke("browser:click", selector),
  type: (selector: string, text: string) =>
    ipcRenderer.invoke("browser:type", selector, text),
  scroll: (direction: "up" | "down") =>
    ipcRenderer.invoke("browser:scroll", direction),
  screenshot: () => ipcRenderer.invoke("browser:screenshot"),
  domSummary: () => ipcRenderer.invoke("browser:dom-summary")
});

// readiness hook: main will send 'conductor:ready' when BrowserView & handlers are ready
safeExpose("conductorOnReady", {
  on: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("conductor:ready", listener);
    return () => ipcRenderer.removeListener("conductor:ready", listener);
  }
});

// inset controls for BrowserView margin
safeExpose("conductorInset", {
  get: async () => ipcRenderer.invoke("browser:get-inset"),
  set: async (inset: number) => ipcRenderer.invoke("browser:set-inset", inset),
});

// automation start/stop controls
safeExpose("conductorControl", {
  start: async () => ipcRenderer.invoke("automation:start"),
  stop: async () => ipcRenderer.invoke("automation:stop"),
  getState: async () => ipcRenderer.invoke("automation:get-state"),
});

// automation script runner for embedded BrowserView
safeExpose("automation", {
  runScript: async (script: any[]) => ipcRenderer.invoke("automation:run-script", script),
  stopScript: async () => ipcRenderer.invoke("automation:stop-script"),
  runPlaywright: async (script: any[]) => ipcRenderer.invoke("automation:run-playwright", script),
  stopPlaywright: async () => ipcRenderer.invoke("automation:stop-playwright")
});

// stepped automation controls
safeExpose("automationStepped", {
  begin: async (script: any[]) => ipcRenderer.invoke("automation:begin-stepped", script),
  stepNext: async () => ipcRenderer.invoke("automation:step-next"),
  getQueued: async () => ipcRenderer.invoke("automation:get-queued")
});

// automation event listeners (paused, log, finished)
safeExpose("automationEvents", {
  onPaused: (cb: (data: any) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on("automation:paused", listener);
    return () => ipcRenderer.removeListener("automation:paused", listener);
  },
  onLog: (cb: (data: any) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on("automation:log", listener);
    return () => ipcRenderer.removeListener("automation:log", listener);
  },
  onFinished: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("automation:finished", listener);
    return () => ipcRenderer.removeListener("automation:finished", listener);
  }
});

// logs persistence API
safeExpose("logs", {
  append: async (line: string) => ipcRenderer.invoke("logs:append", line),
  list: async () => ipcRenderer.invoke("logs:list"),
  export: async () => ipcRenderer.invoke("logs:export"),
  clear: async () => ipcRenderer.invoke("logs:clear"),
});

// developer tools: DOM capture + screenshot
// developer tools: DOM capture + screenshot and DOM/context extractor
// expose both functions under a single `tools` object to avoid collisions
safeExpose("tools", Object.assign({}, (globalThis as any).tools || {}, {
  domCapture: async () => ipcRenderer.invoke("tools:dom-capture"),
  extractElements: async () => ipcRenderer.invoke("tools:extract-elements")
}));

// LLM planner (main process will call the OpenAI API)
safeExpose("llm", {
  plan: async (prompt: string) => ipcRenderer.invoke("llm:plan", prompt)
});

// Agent APIs (plan, plan-and-run)
safeExpose('agent', {
  plan: async (prompt: string) => ipcRenderer.invoke('agent:plan', prompt),
  planAndRun: async (prompt: string) => ipcRenderer.invoke('agent:plan-and-run', prompt),
});

// diagnostic: record that agent was exposed
(async () => {
  try {
    await ipcRenderer.invoke('logs:append', `preload: agent exposed`);
  } catch (e) {}
  try {
    // also notify main process immediately for terminal visibility
    // @ts-ignore
    ipcRenderer.send('renderer:diagnostic', { type: 'preload', message: 'agent exposed' });
  } catch (e) {}
})();

// Orchestrator event listeners exposed to renderer
safeExpose('orchestrator', {
  onStepStart: (cb: (data: any) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('orchestrator:step:start', listener);
    return () => ipcRenderer.removeListener('orchestrator:step:start', listener);
  },
  onStepDone: (cb: (data: any) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('orchestrator:step:done', listener);
    return () => ipcRenderer.removeListener('orchestrator:step:done', listener);
  },
  onStepError: (cb: (data: any) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('orchestrator:step:error', listener);
    return () => ipcRenderer.removeListener('orchestrator:step:error', listener);
  },
  onVisionAttempt: (cb: (data: any) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('orchestrator:vision:attempt', listener);
    return () => ipcRenderer.removeListener('orchestrator:vision:attempt', listener);
  },
  onVisionResult: (cb: (data: any) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('orchestrator:vision:result', listener);
    return () => ipcRenderer.removeListener('orchestrator:vision:result', listener);
  },
  onVisionEnabled: (cb: (data: any) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('orchestrator:vision:enabled', listener);
    return () => ipcRenderer.removeListener('orchestrator:vision:enabled', listener);
  },
  onToolResult: (cb: (data: any) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('orchestrator:tool:result', listener);
    return () => ipcRenderer.removeListener('orchestrator:tool:result', listener);
  },
  onFinished: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('orchestrator:finished', listener);
    return () => ipcRenderer.removeListener('orchestrator:finished', listener);
  },
  onPaused: (cb: (data: any) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('orchestrator:paused', listener);
    return () => ipcRenderer.removeListener('orchestrator:paused', listener);
  }
});

// allow renderer to resume orchestrator pauses with an answers payload
safeExpose('orchestratorControl', {
  resume: async (payload?: any) => ipcRenderer.invoke('orchestrator:resume', payload),
  setVisionEnabled: async (v: boolean) => ipcRenderer.invoke('orchestrator:set-vision', v),
  getVisionEnabled: async () => ipcRenderer.invoke('orchestrator:get-vision')
});

// local memory APIs
safeExpose("memory", {
  set: async (record: any) => ipcRenderer.invoke("memory:set", record),
  get: async (id: string) => ipcRenderer.invoke("memory:get", id),
  list: async () => ipcRenderer.invoke("memory:list"),
  delete: async (id: string) => ipcRenderer.invoke("memory:delete", id),
});

// session helpers
safeExpose('session', {
  clearCookies: async () => ipcRenderer.invoke('session:clear-cookies')
});

// notify renderer about personal-info updates captured from BrowserView
safeExpose('personalInfo', {
  onUpdated: (cb: (payload: any) => void) => {
    const listener = (_: any, data: any) => cb(data);
    ipcRenderer.on('personal-info:updated', listener);
    return () => ipcRenderer.removeListener('personal-info:updated', listener);
  }
});

// forward critical renderer errors to main process for debugging (best-effort)
try {
  // capture uncaught errors
  window.addEventListener('error', (ev) => {
    try {
      // @ts-ignore
      ipcRenderer.send('renderer:diagnostic', { type: 'error', message: ev.message, filename: ev.filename, lineno: ev.lineno, colno: ev.colno, error: (ev.error && ev.error.stack) ? String(ev.error.stack) : null });
    } catch (e) {}
  });

  // capture unhandled promise rejections
  window.addEventListener('unhandledrejection', (ev) => {
    try {
      // @ts-ignore
      ipcRenderer.send('renderer:diagnostic', { type: 'unhandledrejection', reason: (ev.reason && ev.reason.stack) ? String(ev.reason.stack) : String(ev.reason) });
    } catch (e) {}
  });

  // wrap console.error to forward messages
  const _consoleError = console.error.bind(console);
  console.error = function (...args: any[]) {
    try {
      // @ts-ignore
      ipcRenderer.send('renderer:diagnostic', { type: 'console.error', args: args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).slice(0,5) });
    } catch (e) {}
    _consoleError(...args);
  };
} catch (e) {
  // noop
}

// signal preload loaded (best-effort)
(async () => {
  try {
    await ipcRenderer.invoke('logs:append', `preload: loaded`);
  } catch (e) {}
})();
