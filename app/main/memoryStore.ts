import { app } from "electron";
import path from "path";
import { promises as fsp } from "fs";
import { analyzePII } from "./pii";
import { verifyPIIWithOpenAI } from "./piiLlm";

type MemoryRecord = {
  id: string;
  title?: string;
  text?: string;
  tags?: string[];
  sensitive?: boolean;
  createdAt: string;
  updatedAt: string;
  data?: any;
};

function makeId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

async function dir() {
  const base = path.join(app.getPath("userData"), "memory");
  await fsp.mkdir(base, { recursive: true }).catch(() => {});
  return base;
}

export async function setMemory(record: Partial<MemoryRecord>) {
  const base = await dir();
  const id = record.id || makeId();
  const now = new Date().toISOString();

  // analyze for PII
  const scanTarget = (record.text || '') + ' ' + JSON.stringify(record.data || {});
  const analysis = analyzePII(scanTarget);

  const out: MemoryRecord = {
    id,
    title: record.title || record.text?.slice?.(0, 60) || "",
    text: record.text || "",
    tags: Array.from(new Set([...(record.tags || []), ...(analysis.tags || [])])),
    sensitive: Boolean(analysis.sensitive || (record as any).sensitive),
    createdAt: (record as any).createdAt || now,
    updatedAt: now,
    data: record.data || null,
  };

  // If confidence is low but some tags exist, attempt optional LLM verification
  try {
    // only attempt when an API key is available and moderate confidence
    if ((analysis.sensitive && (analysis as any).confidence && (analysis as any).confidence < 0.6)) {
      const verify = await verifyPIIWithOpenAI(scanTarget, analysis.tags || []);
      if (verify) {
        // merge tags
        out.tags = Array.from(new Set([...(out.tags || []), ...(verify.tags || [])]));
        out.sensitive = verify.sensitive || out.sensitive;
        // attach verifier note and confidence
        out.data = { ...(out.data || {}), pii_verifier: { confidence: verify.confidence, note: verify.note, evidence: verify.tags } };
      }
    }
  } catch (e) {
    // ignore verification failures
  }

  const file = path.join(base, `${id}.json`);
  await fsp.writeFile(file, JSON.stringify(out, null, 2), { encoding: "utf8" });
  return out;
}

export async function getMemory(id: string) {
  try {
    const base = await dir();
    const file = path.join(base, `${id}.json`);
    const raw = await fsp.readFile(file, { encoding: "utf8" });
    return JSON.parse(raw) as MemoryRecord;
  } catch (e) {
    return null;
  }
}

export async function listMemory() {
  const base = await dir();
  const entries = await fsp.readdir(base).catch(() => []);
  const items = await Promise.all(entries.map(async (f) => {
    try {
      const raw = await fsp.readFile(path.join(base, f), { encoding: "utf8" });
      return JSON.parse(raw) as MemoryRecord;
    } catch (e) {
      return null;
    }
  }));
  return items.filter(Boolean).sort((a: any, b: any) => (b.updatedAt || "") > (a.updatedAt || "") ? 1 : -1);
}

export async function deleteMemory(id: string) {
  try {
    const base = await dir();
    const file = path.join(base, `${id}.json`);
    await fsp.unlink(file).catch(() => {});
    return true;
  } catch (e) {
    return false;
  }
}

export type { MemoryRecord };
