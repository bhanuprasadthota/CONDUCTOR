import { extractElementsTool } from './extractElements';
import { domCaptureTool } from './domCapture';

export type ToolContext = { webContents: Electron.WebContents };

export async function visionOmniTool(ctx: ToolContext, opts?: { intent?: any; selector?: string }) {
  const { webContents } = ctx;
  const dom = await domCaptureTool(ctx).catch(() => ({ snapshot: null }));
  const ext = await extractElementsTool(ctx).catch(() => ({ success: false, elements: [] }));
  const els = Array.isArray(ext.elements) ? ext.elements : [];
  const targets: any[] = [];
  const intentText = (opts && opts.intent && opts.intent.text) ? String(opts.intent.text).toLowerCase() : (opts && opts.selector) ? String(opts.selector).toLowerCase() : '';
  for (const e of els) {
    try {
      const text = String(e.text || '').toLowerCase();
      let score = 0.5;
      if (intentText && text && text.includes(intentText)) score = 0.95;
      if ((e.width || 0) * (e.height || 0) > 2000) score = Math.max(score, 0.6);
      const cx = (e.x || 0) + ((e.width || 0) / 2);
      const cy = (e.y || 0) + ((e.height || 0) / 2);
      targets.push({ x: cx, y: cy, w: e.width || 0, h: e.height || 0, selector: e.selector || null, text: e.text || '', score });
    } catch (e) {}
  }
  targets.sort((a,b)=> (b.score||0) - (a.score||0));
  return { success: true, targets, elements: els, snapshot: dom.snapshot || null };
}
