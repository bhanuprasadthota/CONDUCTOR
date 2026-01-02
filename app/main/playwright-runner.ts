import { Browser, BrowserContext, Page, chromium } from 'playwright';
import { ipcMain } from 'electron';

export class PlaywrightRunner {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private running = false;
  private paused = false;

  async runScript(script: any[]) {
    if (this.running) throw new Error('Playwright script already running');
    this.running = true;
    this.paused = false;
    // Run Playwright in headless mode by default to avoid launching a visible Chromium window
    this.browser = await chromium.launch({ headless: true });
    this.context = await this.browser.newContext();
    this.page = await this.context.newPage();

    for (let i = 0; i < script.length; i++) {
      if (!this.running) break;
      const step = script[i];
      if (this.paused) await this.waitWhilePaused();

      try {
        if (step.action === 'navigate') {
          await this.page.goto(step.url);
        } else if (step.action === 'click') {
          await this.page.click(step.selector);
        } else if (step.action === 'type') {
          await this.page.fill(step.selector, step.text);
        } else if (step.action === 'wait') {
          await this.page.waitForTimeout(step.ms);
        } else if (step.action === 'awaitHuman') {
          this.paused = true;
          // wait until resumed
          await this.waitWhilePaused();
        }
      } catch (err) {
        console.error('Playwright step failed', err);
        break;
      }
    }

    await this.stop();
    return { success: true };
  }

  async stop() {
    this.running = false;
    this.paused = false;
    try {
      if (this.page) await this.page.close();
      if (this.context) await this.context.close();
      if (this.browser) await this.browser.close();
    } catch (e) {}
    this.page = null;
    this.context = null;
    this.browser = null;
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
        if (!this.paused) {
          clearInterval(iv);
          resolve();
        }
      }, 200);
    });
  }
}
