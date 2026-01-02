import { tools } from './tools';
import { WebContents } from 'electron';

export async function gatherPageSnapshot(webContents: WebContents | null) {
  const page: any = { url: '', title: '', domSummary: null, visionCandidates: [] };
  try { page.url = webContents ? String((webContents as any).getURL()) : ''; } catch (e) { page.url = ''; }
  try { page.title = await (webContents as any).getTitle?.() || ''; } catch (e) { page.title = ''; }

  const dc = (tools as any)['dom-capture'];
  if (typeof dc === 'function') {
    try { const out = await dc({ webContents: webContents as any }).catch(()=>null); page.domSummary = out || null; } catch(e) { page.domSummary = null; }
  }

  const vo = (tools as any)['vision-omni'];
  if (typeof vo === 'function') {
    try { const v = await vo({ webContents: webContents as any }, { intent: { text: '' } }).catch(()=>null); page.visionCandidates = (v && (v.targets||v.candidates)) || []; } catch(e) { page.visionCandidates = []; }
  }

  return page;
}
