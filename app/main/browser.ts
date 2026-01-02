import { chromium, BrowserContext, Page } from "playwright";
import path from "path";
import fs from "fs";
import os from "os";

let context: BrowserContext | null = null;
let page: Page | null = null;

export async function launchBrowser() {
  if (context) return { context, page };

  const userDataDir = path.join(
    os.homedir(),              // ✅ use real user home
    ".conductor",
    "chrome-profile"
  );

  fs.mkdirSync(userDataDir, { recursive: true });

  context = await chromium.launchPersistentContext(userDataDir, {
    channel: "chrome",         // 🔥 THIS IS THE KEY LINE
    headless: false,
    viewport: null,
    args: ["--start-maximized"]
  });

  page = context.pages()[0] || await context.newPage();
  await page.goto("https://www.google.com");

  return { context, page };
}

export function getPage() {
  if (!page) throw new Error("Browser not initialized");
  return page;
}
