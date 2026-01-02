// Orchestrator — Single Goal-Aware Decision Loop
// Responsibilities:
// - Gather sensors (dom-capture, vision-omni)
// - Call the single authority `goal-decision` with structured input
// - Execute exactly one returned action (navigate/click/type/tool/awaitHuman)
// - Update a small `taskState` and loop until completion or awaitHuman

import { EventEmitter } from 'events';
import { WebContents } from 'electron';
export type Step = any;
import { gatherPageSnapshot } from './sensors';
import { execAction } from './executor';
import { DecisionInput, DecisionOutput, TaskState } from './types';
import { tools } from './tools';
import * as fs from 'fs';
import * as path from 'path';

export class Orchestrator extends EventEmitter {
  webContents: WebContents | null = null;
  _visionEnabled: boolean = false;
  _interactionLocked: boolean = false;

  constructor(webContents: WebContents | null) {
    super();
    this.webContents = webContents || null;
    try {
      if (this.webContents && typeof (this.webContents as any).on === 'function') {
        // Listen for navigation events and re-emit as navigation:changed
        // @ts-ignore
        this.webContents.on('did-navigate', (_evt: any, url: string) => {
          try { this.emit('navigation:changed', { url }); } catch (e) {}
        });
      }
    } catch (e) {}
  }

  // The strict goal-driven loop: sensors -> goal-decision -> execute -> repeat
  async runGoalLoop(opts: { goal: string, maxIterations?: number } ) {
    if (!opts || !opts.goal) throw new Error('goal required');
    const maxIt = Number(opts.maxIterations || 6);
    const taskState: TaskState = { goal: opts.goal, phase: 'start', lastSuccessfulAction: null, lastFailedAction: null, retries: 0, visitedUrls: [] };

    for (let iter = 0; iter < maxIt; iter++) {
      this.emit('iteration:start', { iter, taskState });
      const page = await gatherPageSnapshot(this.webContents);

      const gd = (global as any).tools && (global as any).tools['goal-decision'] ? (global as any).tools['goal-decision'] : (require('./tools').tools as any)['goal-decision'];
      let decision: DecisionOutput | null = null;
      if (typeof gd === 'function') {
        try {
          const input: DecisionInput = { goal: taskState.goal, page, taskState };
          this.emit('decision:request', { iter, input });
          decision = await gd({ webContents: this.webContents as any }, input).catch(()=>null);
          this.emit('decision:response', { iter, decision });
        } catch (e) { decision = null; }
      }

      if (!decision || !decision.action) {
        decision = { action: 'awaitHuman', reason: 'no-decision', confidence: 0 } as DecisionOutput;
      }

      this.emit('decision:chosen', { iter, decision });

      const res = await execAction(this.webContents, decision).catch(()=>({ success: false }));
      if (res && res.success) {
        taskState.lastSuccessfulAction = decision;
        taskState.phase = 'interaction';
        taskState.retries = 0;
        if (page && page.url) taskState.visitedUrls!.push(page.url);
        this.emit('decision:executed', { iter, decision, res, taskState });
        if ((decision as any).terminal) { this.emit('plan:finished', { reason: 'terminal', decision }); return; }
        continue;
      } else {
        taskState.lastFailedAction = decision;
        taskState.retries = (taskState.retries || 0) + 1;
        this.emit('decision:failed', { iter, decision, res, taskState });
        // If the executor/tool signalled that human input is required, pause
        try {
          if (res && (res.reason === 'awaitHuman' || (res.out && res.out.awaitHuman))) {
            this.emit('paused', { reason: res.out && res.out.reason ? res.out.reason : 'awaitHuman' });
            return;
          }
        } catch(e) {}
        // If the failure indicates a missing selector, escalate to vision-omni instead
        try {
          const reason = res && (res.reason || '') || '';
          if (reason === 'selector-not-found' && res.escalate) {
            // create a vision escalation decision and execute it immediately
            const esc = { action: 'tool', name: 'vision-omni', goal: taskState.goal, reason: res.escalate.reason || 'selector-not-found', failedSelector: res.escalate.selector || decision.selector } as any;
            try {
              this.emit('decision:escalate', { iter, original: decision, escalateTo: esc });
              const ver = await execAction(this.webContents, esc).catch(()=>({ success: false }));
              // emit tool:result for observability
              this.emit('tool:result', { iter, tool: esc.name, result: ver });
            } catch (e) {}
            // continue to next iteration so sensors and goal-decision see vision results
            continue;
          }
        } catch (e) {}
        if (decision.action === 'awaitHuman') { this.emit('paused', { reason: decision.reason || 'awaitHuman' }); return; }
        continue;
      }
    }

    this.emit('plan:incomplete', { reason: 'max-iterations', goal: opts.goal });
  }

  // Compatibility wrapper used by index.ts: run a concrete plan (array of actions)
  async runPlan(plan: any[], opts?: any) {
    if (!Array.isArray(plan)) throw new Error('plan must be an array');
    // take an initial snapshot to compare against for verifications
    let prevSnapshot = await gatherPageSnapshot(this.webContents).catch(()=>({ url: '', domSummary: null, visionCandidates: [] }));
    for (let i = 0; i < plan.length; i++) {
      let step = plan[i];
      // Disallow planner-inserted vision-omni steps: vision should only be
      // invoked from the goal-driven loop (escalation). If we encounter one,
      // replace with a navigate to targetUrl when provided or an awaitHuman.
      if (step && step.action === 'tool' && String(step.name || '').toLowerCase() === 'vision-omni') {
        try {
          this.emit('plan:blocked-vision', { index: i, step });
          if (opts && opts.targetUrl) {
            plan[i] = { action: 'navigate', url: String(opts.targetUrl), reason: 'planner-inserted-vision-blocked' };
          } else {
            plan[i] = { action: 'awaitHuman', reason: 'planner-inserted-vision-blocked' };
          }
          step = plan[i];
        } catch (e) {}
      }
      // IMPORTANT: Do NOT execute planner-provided click/type actions directly.
      // Instead, treat any planner 'click' or 'type' as a hint and consult
      // `goal-decision` (the single authority) which may validate against
      // live DOM or vision. This prevents blind execution of hallucinated selectors.
      if (step && (step.action === 'click' || step.action === 'type') && step.selector) {
        try {
          this.emit('plan:blocked-planner-action', { index: i, step });
          const gd = (global as any).tools && (global as any).tools['goal-decision'] ? (global as any).tools['goal-decision'] : (require('./tools').tools as any)['goal-decision'];
          if (typeof gd === 'function') {
            const page = await (require('./sensors').gatherPageSnapshot as any)(this.webContents).catch(()=>null);
            const decision = await gd({ webContents: this.webContents as any }, { goal: opts && opts.goal ? opts.goal : '', snapshot: page, lastFailedAction: step, currentUrl: page && page.url ? page.url : undefined }).catch(()=>null);
            // execute the decision returned by goal-decision
            if (decision) {
              this.emit('plan:delegated-decision', { index: i, original: step, decision });
              const res = await (require('./executor').execAction as any)(this.webContents, decision).catch(()=>({ success: false }));
              this.emit('step:exec', { index: i, step: decision, result: res, delegated: true });
              if (res && res.success) { this.emit('step:done', { index: i, step: decision, res, delegated: true }); continue; }
              else { this.emit('step:error', { index: i, step: decision, res, delegated: true }); continue; }
            }
          }
        } catch (e) {}
        // If delegation failed, mark as error and continue
        this.emit('step:error', { index: i, step, res: { success: false, reason: 'planner-actions-blocked' } });
        continue;
      }
      this.emit('step:start', { index: i, step });
      try {
        const res = await execAction(this.webContents, step).catch((e) => ({ success: false, error: String(e) }));
        try { this.emit('step:exec', { index: i, step, result: res }); } catch (e) {}

        if (res && res.success) {
          // Post-step verification: prefer DOM hash comparison if available
          const preHash = (res && res.preHash) ? String(res.preHash) : null;
          const postHash = (res && res.postHash) ? String(res.postHash) : null;
          // log hashes when present
          try {
            const logsDir = path.join(process.cwd(), 'logs'); if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });
            if (preHash || postHash) fs.appendFileSync(path.join(logsDir,'verifier.log'), `step:${i} pre=${String(preHash)} post=${String(postHash)}\n`);
          } catch(e) {}
          if (preHash && postHash && preHash === postHash) {
            this.emit('step:verifier-failure', { index: i, step, res, preHash, postHash });
            throw new Error('Step executed but no effect (hash unchanged)');
          }
          // fallback checks: URL change or new actionable elements
          const postSnapshot = await gatherPageSnapshot(this.webContents).catch(()=>({ url: '', domSummary: null, visionCandidates: [] }));
          const urlChanged = String(prevSnapshot && prevSnapshot.url || '') !== String(postSnapshot && postSnapshot.url || '');
          let actionableBefore = Array.isArray(prevSnapshot && prevSnapshot.visionCandidates) ? prevSnapshot.visionCandidates.length : 0;
          let actionableAfter = Array.isArray(postSnapshot && postSnapshot.visionCandidates) ? postSnapshot.visionCandidates.length : 0;
          try {
            const ex = (tools as any)['extract-elements'];
            if (typeof ex === 'function') {
              const b = await ex({ webContents: this.webContents as any }).catch(()=>({ elements: [] }));
              actionableAfter = Array.isArray(b && b.elements) ? b.elements.length : actionableAfter;
            }
          } catch(e) {}
          const newActionables = actionableAfter > actionableBefore;
          if (!urlChanged && !newActionables && !(preHash && postHash && preHash !== postHash)) {
            this.emit('step:verifier-failure', { index: i, step, prevSnapshot, postSnapshot, res });
            throw new Error('Step executed but no effect');
          }
          this.emit('step:done', { index: i, step, res });
          prevSnapshot = postSnapshot;
          continue;
        }

        // handle failure cases
        const reason = res && (res.reason || '');
        if (reason === 'selector-not-found' || reason === 'not-found') {
          // run vision-omni
          let voOut: any = null;
          try {
            const vo = (tools as any)['vision-omni'];
            if (typeof vo === 'function') voOut = await vo({ webContents: this.webContents as any }, { intent: { text: (opts && opts.goal) ? String(opts.goal) : '' } }).catch(()=>null);
            this.emit('tool:result', { index: i, tool: 'vision-omni', result: voOut });
          } catch(e) {}
          // force vision-click
          try {
            const vc = (tools as any)['vision-click'];
            if (typeof vc === 'function') {
              const vcOut = await vc({ webContents: this.webContents as any }, { candidates: (voOut && (voOut.targets||voOut.candidates)) || [], goal: (opts && opts.goal) ? opts.goal : undefined }).catch(()=>({ success: false }));
              this.emit('tool:result', { index: i, tool: 'vision-click', result: vcOut });
              if (vcOut && vcOut.success) {
                const postSnapshot = await gatherPageSnapshot(this.webContents).catch(()=>({ url: '', domSummary: null, visionCandidates: [] }));
                const urlChanged = String(prevSnapshot && prevSnapshot.url || '') !== String(postSnapshot && postSnapshot.url || '');
                let actionableAfter = 0;
                try { const a = await ((tools as any)['extract-elements']({ webContents: this.webContents as any }).catch(()=>({ elements: [] }))); actionableAfter = Array.isArray(a && a.elements) ? a.elements.length : 0; } catch(e){}
                if (!urlChanged && actionableAfter === 0) { this.emit('step:verifier-failure', { index: i, step, prevSnapshot, postSnapshot, res: vcOut }); throw new Error('Step executed but no effect after vision-click'); }
                this.emit('step:done', { index: i, step, res: vcOut, visionEscalation: true });
                prevSnapshot = postSnapshot;
                continue;
              }
            }
          } catch(e) {}

          // Generic smart-search fallback (non-site-specific). This tool
          // derives a search query from the goal and attempts common input
          // heuristics. It is intentionally generic (no site-specific
          // hardcoded selectors) and can be overridden by memory-based
          // site config if needed.
          try {
            const ss = (tools as any)['smart-search'];
            if (typeof ss === 'function') {
              const ssOut = await ss({ webContents: this.webContents as any }, { goalText: (opts && opts.goal) ? opts.goal : '' }).catch(()=>({ success: false }));
              this.emit('tool:result', { index: i, tool: 'smart-search', result: ssOut });
              if (ssOut && ssOut.success) {
                const postSnapshot = await gatherPageSnapshot(this.webContents).catch(()=>({ url: '', domSummary: null, visionCandidates: [] }));
                const urlChanged = String(prevSnapshot && prevSnapshot.url || '') !== String(postSnapshot && postSnapshot.url || '');
                let actionableAfter = 0;
                try { const a = await ((tools as any)['extract-elements']({ webContents: this.webContents as any }).catch(()=>({ elements: [] }))); actionableAfter = Array.isArray(a && a.elements) ? a.elements.length : 0; } catch(e){}
                // Accept success if either URL changed or there are now actionables
                if (!urlChanged && actionableAfter === 0) { this.emit('step:verifier-failure', { index: i, step, prevSnapshot, postSnapshot, res: ssOut }); throw new Error('Step executed but no effect after smart-search'); }
                this.emit('step:done', { index: i, step, res: ssOut, smartSearch: true });
                prevSnapshot = postSnapshot;
                continue;
              }
            }
          } catch(e) {}

          this.emit('step:error', { index: i, step, res });
          continue;
        }

        // other failures
        this.emit('step:error', { index: i, step, res });
        continue;
      } catch (e) {
        this.emit('step:error', { index: i, step, error: String(e) });
        if (String(e).toLowerCase().includes('no effect') || String(e).toLowerCase().includes('step executed but no effect')) {
          if (opts && opts.persist) this.emit('plan:failed', { reason: 'verifier-failure', error: String(e), index: i, step });
          throw e;
        }
        continue;
      }
    }
    // Only emit finished when all steps executed and verified
    if (opts && opts.persist) this.emit('plan:finished', { reason: 'runPlan-complete' });
    if (opts && opts.iterative) {
      try { this.emit('iterative:finished', { reason: 'runPlan-iterative-complete' }); } catch (e) {}
    }
  }

  setVisionEnabled(enabled: boolean) {
    this._visionEnabled = Boolean(enabled);
    this.emit('vision:enabled', { enabled: this._visionEnabled });
  }

  setInteractionLocked(lock: boolean) {
    this._interactionLocked = Boolean(lock);
    try { this.emit('interaction:locked', { locked: this._interactionLocked }); } catch (e) {}
  }
}
