export type ToolContext = { webContents: Electron.WebContents };

export async function extractElementsTool(ctx: ToolContext) {
  const { webContents } = ctx;
  const script = `(() => {
    function cssPath(el) {
      if (!(el instanceof Element)) return '';
      const parts = [];
      while (el && el.nodeType === Node.ELEMENT_NODE) {
        let selector = el.nodeName.toLowerCase();
        if (el.id) { selector += '#' + el.id; parts.unshift(selector); break; }
        else {
          let sib = el, nth = 1;
          while (sib = sib.previousElementSibling) { if (sib.nodeName.toLowerCase() === selector) nth++; }
          selector += ':nth-of-type(' + nth + ')';
        }
        parts.unshift(selector);
        el = el.parentElement;
      }
      return parts.join(' > ');
    }
    const candidates = Array.from(document.querySelectorAll('a, button, input[type="button"], input[type="submit"], [role="button"]'));
    return candidates.slice(0,200).map(el => {
      const rect = el.getBoundingClientRect();
      return { tag: el.tagName, text: (el.textContent||'').trim().slice(0,200), selector: cssPath(el), x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    });
  })()`;

  // @ts-ignore
  const res = await webContents.executeJavaScript(script, true);
  return { success: true, elements: res || [] };
}
