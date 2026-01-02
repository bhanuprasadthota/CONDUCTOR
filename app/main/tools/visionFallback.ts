import { extractElementsTool } from './extractElements';

export type ToolContext = { webContents: Electron.WebContents };

export async function visionFallbackTool(ctx: ToolContext, opts?: { intent?: any; selector?: string }) {
  const { webContents } = ctx;
  const intentText = (opts && opts.intent && opts.intent.text) ? String(opts.intent.text).toLowerCase() : (opts && opts.intent && opts.intent.raw) ? String(opts.intent.raw).toLowerCase() : (opts && opts.selector) ? String(opts.selector).toLowerCase() : '';
  const extractRes = await extractElementsTool(ctx).catch(() => ({ success: false, elements: [] }));
  const elements: any[] = extractRes && Array.isArray(extractRes.elements) ? extractRes.elements : [];
  const targets: any[] = [];
  try {
    for (const el of elements) {
      try {
        const text = String(el.text || '').toLowerCase();
        if (!text) continue;
        if (intentText && text.includes(intentText)) {
          const cx = (el.x || 0) + ((el.width || 0) / 2);
          const cy = (el.y || 0) + ((el.height || 0) / 2);
          targets.push({ x: Math.round(cx), y: Math.round(cy), w: el.width || 0, h: el.height || 0, selector: el.selector || null, text: el.text || '' });
        }
      } catch (e) {}
    }
    if (targets.length === 0) {
      const sorted = elements.slice().sort((a,b)=> (b.width||0)*(b.height||0) - (a.width||0)*(a.height||0));
      for (let i = 0; i < Math.min(6, sorted.length); i++) {
        const el = sorted[i];
        const cx = (el.x || 0) + ((el.width || 0) / 2);
        const cy = (el.y || 0) + ((el.height || 0) / 2);
        targets.push({ x: Math.round(cx), y: Math.round(cy), w: el.width || 0, h: el.height || 0, selector: el.selector || null, text: el.text || '' });
      }
    }
  } catch (e) {}

  return { success: true, targets, confidence: targets.length > 0 ? 0.6 : 0.0, sample: elements.slice(0,30) };
}
