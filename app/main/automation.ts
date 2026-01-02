import { WebContents, ipcMain } from "electron";

export type AutomationStep =
  | { action: "navigate"; url: string }
  | { action: "click"; selector: string }
  | { action: "type"; selector: string; text: string }
  | { action: "wait"; ms: number }
  | { action: "awaitHuman"; reason?: string };

export class AutomationManager {
  private wc: WebContents;
  private mainWc: WebContents | null = null;
  private running = false;
  private paused = false;
  private currentScript: AutomationStep[] | null = null;
  private stopRequested = false;
  private onStateChange: ((s: { paused?: boolean }) => void) | null = null;
  private currentIndex = 0;
  private stepMode = false;

  constructor(wc: WebContents, mainWc?: WebContents, onStateChange?: (s: { paused?: boolean }) => void) {
    this.wc = wc;
    this.mainWc = mainWc || null;
    this.onStateChange = onStateChange || null;
    // allow renderer to resume
    ipcMain.handle("automation:resume", async () => {
      this.resume();
      return { success: true };
    });
    // ensure external pause/resume control
    ipcMain.handle("automation:pause-internal", async () => {
      this.pause();
      return { success: true };
    });
    // stepped mode handlers
    ipcMain.handle("automation:begin-stepped", async (_evt, script: AutomationStep[]) => {
      try {
        this.currentScript = script;
        this.currentIndex = 0;
        this.running = true;
        this.stepMode = true;
        this.paused = true;
        // notify renderer that stepped run is ready
        try { if (this.mainWc) this.mainWc.send("automation:step-ready", { stepIndex: this.currentIndex }); } catch {}
        return { success: true };
      } catch (e) { return { success: false, error: String(e) }; }
    });

    ipcMain.handle("automation:step-next", async () => {
      try {
        await this.stepOnce();
        return { success: true };
      } catch (e) { return { success: false, error: String(e) }; }
    });

    ipcMain.handle("automation:get-queued", async () => {
      try {
        return { success: true, queued: this.currentScript ? this.currentScript.slice(this.currentIndex) : [] };
      } catch (e) { return { success: false, error: String(e) }; }
    });
  }

  // Execute a DOM action inside the BrowserView and return verification info.
  private async performAction(action: any): Promise<any> {
    try {
      const payload = JSON.stringify(action || {});
      const script = `(function(){
        try{
          const act = JSON.parse(${JSON.stringify(payload)});
          const sel = act.selector || null;
          function isVisible(el){ try{ if(!el) return false; const r = el.getBoundingClientRect(); const style = window.getComputedStyle(el); return !!(r.width||r.height) && style && style.visibility!=='hidden' && style.display!=='none'; } catch(e){return false;} }
          const result:any = { success: false };
          if(act.type === 'scroll'){
            window.scrollBy(0, act.direction === 'down' ? 800 : -800);
            result.success = true; return result;
          }
          const el = sel ? document.querySelector(sel) : null;
          if(!el && act.type !== 'press') { result.success = false; result.reason = 'not-found'; return result; }
          if(act.type === 'click'){
            try{ if(typeof el.click === 'function') el.click(); }catch(e){}
            try{ el.dispatchEvent(new PointerEvent('pointerdown', { bubbles:true })); }catch(e){}
            try{ el.dispatchEvent(new MouseEvent('mousedown', { bubbles:true })); }catch(e){}
            try{ el.dispatchEvent(new MouseEvent('mouseup', { bubbles:true })); }catch(e){}
            try{ el.dispatchEvent(new MouseEvent('click', { bubbles:true })); }catch(e){}
            try{ const f = el.closest && el.closest('form'); if(f){ try{ f.submit(); }catch(e){ f.dispatchEvent(new Event('submit', { bubbles:true })); } } }catch(e){}
            result.success = true; result.tag = el && el.tagName; result.visible = isVisible(el); result.value = el && (el.value || el.textContent || ''); return result;
          }
          if(act.type === 'type'){
            try{ el.focus && el.focus(); }catch(e){}
            try{ el.value = act.text || ''; el.dispatchEvent(new Event('input', { bubbles:true })); el.dispatchEvent(new Event('change', { bubbles:true })); }catch(e){}
            result.success = true; result.value = el && el.value; result.tag = el && el.tagName; result.visible = isVisible(el); return result;
          }
          if(act.type === 'press'){
            const key = act.key || 'Enter'; const target = el || document.body; try{ target.focus && target.focus(); }catch(e){}
            try{ target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles:true })); target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles:true })); }catch(e){}
            result.success = true; result.key = key; return result;
          }
          if(act.type === 'submit'){
            let form = null;
            try{ if(el) form = el.closest && el.closest('form'); if(!form) form = document.querySelector('form'); if(form){ try{ form.submit(); }catch(e){ form.dispatchEvent(new Event('submit', { bubbles:true })); } result.success = true; return result; } }catch(e){}
            result.success = false; result.reason = 'no-form'; return result;
          }
          return { success: false, reason: 'unknown-action' };
        }catch(e){ return { success: false, error: String(e) }; }
      })()`;
      // @ts-ignore
      const out = await this.wc.executeJavaScript(script, true);
      return out || { success: false };
    } catch (e) {
      return { success: false, error: String(e) };
    }
  }

  status() {
    return { running: this.running, paused: this.paused };
  }

  async runScript(script: AutomationStep[]) {
    if (this.running) throw new Error("Automation already running");
    this.running = true;
    this.stopRequested = false;
    this.currentScript = script;

    for (let i = 0; i < script.length; i++) {
      if (this.stopRequested) break;
      const step = script[i];
      if (this.paused) {
        // wait until resumed or stopped
        await this.waitWhilePaused();
        if (this.stopRequested) break;
      }

      try {
        if (step.action === "navigate") {
          await this.wc.loadURL(step.url);
          this.notifyRenderer(`navigated to ${step.url}`);
          // after navigation, check for sensitive inputs and pause if found
          try {
            const found = await this.checkForSensitiveInputs();
            if (found) {
              this.paused = true;
              try { if (this.mainWc) this.mainWc.send("automation:paused", { reason: "sensitive inputs detected", stepIndex: i }); } catch {}
              if (this.onStateChange) this.onStateChange({ paused: true });
              await this.waitWhilePaused();
            }
          } catch (e) {}
        } else if (step.action === "click") {
          try {
            const out = await this.performAction({ type: 'click', selector: step.selector });
            this.notifyRenderer(`clicked ${step.selector} -> ${out?.success ? 'ok' : 'failed'}`);
          } catch (e) { this.notifyRenderer(`clicked ${step.selector} -> error ${String(e)}`); }
        } else if (step.action === "type") {
          try {
            const out = await this.performAction({ type: 'type', selector: step.selector, text: step.text });
            // verify value
            const ok = out && out.success && out.value !== undefined;
            if (!ok) {
              // retry once
              await new Promise((r) => setTimeout(r, 120));
              await this.performAction({ type: 'type', selector: step.selector, text: step.text });
            }
            this.notifyRenderer(`typed into ${step.selector} -> ${ok ? 'ok' : 'retry'}`);
          } catch (e) { this.notifyRenderer(`typed into ${step.selector} -> error ${String(e)}`); }
        } else if (step.action === "wait") {
          await new Promise((r) => setTimeout(r, step.ms));
          this.notifyRenderer(`waited ${step.ms}ms`);
        } else if (step.action === "awaitHuman") {
          // pause automation and notify UI
          this.paused = true;
          // notify main renderer (if available)
          try {
            if (this.mainWc) this.mainWc.send("automation:paused", { reason: step.reason || "awaiting human input", stepIndex: i });
          } catch {}
          // wait until resume
          await this.waitWhilePaused();
        }
      } catch (err) {
        this.notifyRenderer(`step failed: ${String(err)}`);
        // stop on errors
        break;
      }
    }

    this.running = false;
    this.paused = false;
    this.currentScript = null;
    this.stopRequested = false;
    try {
      if (this.mainWc) this.mainWc.send("automation:finished", {});
    } catch {}
    return { success: true };
  }

  // heuristic: scan the page for password/credit-card or contact input fields
  private async checkForSensitiveInputs(): Promise<boolean> {
    try {
      const script = `(() => {
        try {
          const inputs = Array.from(document.querySelectorAll('input'));
          let sensitive = false;
          for (const el of inputs) {
            const t = (el.getAttribute('type') || '').toLowerCase();
            const name = (el.getAttribute('name') || '').toLowerCase();
            const id = (el.id || '').toLowerCase();
            const placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
            const autocomplete = (el.getAttribute('autocomplete') || '').toLowerCase();
            if (t === 'password' || autocomplete.includes('cc') || name.includes('card') || name.includes('cc') || id.includes('card') || placeholder.includes('card') || name.includes('password') || id.includes('password')) {
              sensitive = true; break;
            }
          }
          // also detect forms that request personal info (name, address, phone, email)
          if (!sensitive) {
            for (const el of inputs) {
              const name = (el.getAttribute('name') || '').toLowerCase();
              const id = (el.id || '').toLowerCase();
              const placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
              if (name.includes('email') || name.includes('first') || name.includes('last') || name.includes('address') || name.includes('phone') || placeholder.includes('email') || placeholder.includes('phone')) {
                sensitive = true; break;
              }
            }
          }
          return { found: sensitive };
        } catch (e) { return { found: false }; }
      })()`;
      // execute in the BrowserView webContents
      const res = await this.wc.executeJavaScript(script, true) as any;
      return Boolean(res?.found);
    } catch (e) {
      return false;
    }
  }

  // execute the next step when in stepped mode
  private async stepOnce() {
    if (!this.currentScript) throw new Error("no script");
    if (this.currentIndex >= this.currentScript.length) {
      // finished
      this.running = false;
      this.stepMode = false;
      this.currentScript = null;
      try { if (this.mainWc) this.mainWc.send("automation:finished", {}); } catch {}
      return;
    }

    const step = this.currentScript[this.currentIndex];
    try {
      if (step.action === "navigate") {
        await this.wc.loadURL(step.url);
        this.notifyRenderer(`navigated to ${step.url}`);
      } else if (step.action === "click") {
        try {
          const out = await this.performAction({ type: 'click', selector: step.selector });
          this.notifyRenderer(`clicked ${step.selector} -> ${out?.success ? 'ok' : 'failed'}`);
        } catch (e) { this.notifyRenderer(`clicked ${step.selector} -> error ${String(e)}`); }
      } else if (step.action === "type") {
        try {
          const out = await this.performAction({ type: 'type', selector: step.selector, text: step.text });
          const ok = out && out.success && out.value !== undefined;
          if (!ok) { await new Promise((r) => setTimeout(r, 120)); await this.performAction({ type: 'type', selector: step.selector, text: step.text }); }
          this.notifyRenderer(`typed into ${step.selector} -> ${ok ? 'ok' : 'retry'}`);
        } catch (e) { this.notifyRenderer(`typed into ${step.selector} -> error ${String(e)}`); }
      } else if (step.action === "wait") {
        await new Promise((r) => setTimeout(r, step.ms));
        this.notifyRenderer(`waited ${step.ms}ms`);
      } else if (step.action === "awaitHuman") {
        this.paused = true;
        try { if (this.mainWc) this.mainWc.send("automation:paused", { reason: step.reason || "awaiting human input", stepIndex: this.currentIndex }); } catch {}
        // do not advance index until user resumes
        return;
      }
      // advance index after successful step
      this.currentIndex++;
      try { if (this.mainWc) this.mainWc.send("automation:step-complete", { stepIndex: this.currentIndex - 1 }); } catch {}
      // if we've finished
      if (this.currentIndex >= this.currentScript.length) {
        this.running = false;
        this.stepMode = false;
        this.currentScript = null;
        try { if (this.mainWc) this.mainWc.send("automation:finished", {}); } catch {}
      }
    } catch (err) {
      this.notifyRenderer(`step failed: ${String(err)}`);
      this.running = false;
      this.stepMode = false;
    }
  }

  requestStop() {
    this.stopRequested = true;
    this.paused = false;
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
  }

  private waitWhilePaused(): Promise<void> {
    return new Promise((resolve) => {
      const iv = setInterval(() => {
        if (!this.paused || this.stopRequested) {
          clearInterval(iv);
          resolve();
        }
      }, 200);
    });
  }

  private notifyRenderer(msg: string) {
    try {
      if (this.mainWc) this.mainWc.send("automation:log", { message: msg });
    } catch {}
  }
}
