import { ipcMain, WebContents } from "electron";

export function registerIpcHandlers(targetWebContents: WebContents) {
  ipcMain.handle("browser:navigate", async (_, url: string) => {
    try {
      const raw = String(url || '').trim();
      // sanitize: if no protocol but looks like domain, prepend https://
      let finalUrl = raw;
      try {
        if (!/^https?:\/\//i.test(finalUrl)) {
          // if contains spaces or clearly not a host, perform a Google search instead
          if (/\s+/.test(finalUrl) || !/\./.test(finalUrl)) {
            finalUrl = `https://www.google.com/search?q=${encodeURIComponent(finalUrl)}`;
          } else {
            finalUrl = `https://${finalUrl}`;
          }
        }
        // validate by constructing URL
        // eslint-disable-next-line no-new
        new URL(finalUrl);
      } catch (e) {
        finalUrl = `https://www.google.com/search?q=${encodeURIComponent(raw)}`;
      }

      await targetWebContents.loadURL(finalUrl);
      return { success: true, url: finalUrl };
    } catch (err) {
      console.error('browser:navigate failed for', url, String(err));
      return { success: false, error: String(err) };
    }
  });

  ipcMain.handle("browser:click", async (_, selector: string) => {
    targetWebContents.send("conductor:action", { type: "click", selector });
    return { success: true };
  });

  ipcMain.handle("browser:type", async (_, selector: string, text: string) => {
    targetWebContents.send("conductor:action", { type: "type", selector, text });
    return { success: true };
  });

  ipcMain.handle("browser:scroll", async (_, direction: "up" | "down") => {
    targetWebContents.send("conductor:action", { type: "scroll", direction });
    return { success: true };
  });

  ipcMain.handle("browser:screenshot", async () => {
    const image = await targetWebContents.capturePage();
    const buffer = image.toPNG();
    return buffer.toString("base64");
  });

  ipcMain.handle("browser:dom-summary", async () => {
    const summary = await targetWebContents.executeJavaScript(
      `Array.from(document.querySelectorAll("a, button, input")).slice(0,30).map(el=>({tag:el.tagName, text:el.innerText||'', id:el.id, name:el.name||''}))`
    );

    return summary;
  });
}
