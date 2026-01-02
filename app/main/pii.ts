// Enhanced PII detection heuristics for memory records

function luhnValidate(digits: string) {
  const arr = digits.split("").reverse().map((d) => parseInt(d, 10));
  let sum = 0;
  for (let i = 0; i < arr.length; i++) {
    let val = arr[i];
    if (i % 2 === 1) {
      val = val * 2;
      if (val > 9) val -= 9;
    }
    sum += val;
  }
  return sum % 10 === 0;
}

type PiiResult = {
  tags: string[];
  sensitive: boolean;
  confidence: number; // 0..1
  evidence?: string[];
};

export function analyzePII(input: any): PiiResult {
  const s = typeof input === "string" ? input : JSON.stringify(input || "");
  const tags: string[] = [];
  const evidence: string[] = [];

  // email
  const emailRe = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
  if (emailRe.test(s)) {
    tags.push("email");
    evidence.push("email pattern");
  }

  // phone (improved): matches common international formats
  const phoneRe = /(?:\+\d{1,3}[\s-]?)?(?:\(\d{1,5}\)[\s-]?|\d{1,5}[\s-])?\d{3,4}[\s-]?\d{3,4}(?:[\s-]?\d{1,4})?/g;
  const phoneMatches = (s.match(phoneRe) || []).filter(Boolean);
  if (phoneMatches.length > 0) {
    tags.push("phone");
    evidence.push(`phone:${phoneMatches.slice(0,2).join(',')}`);
  }

  // SSN (US)
  const ssnRe = /\b\d{3}-\d{2}-\d{4}\b/;
  if (ssnRe.test(s)) {
    tags.push("ssn");
    evidence.push("ssn pattern");
  }

  // credit card like numbers (13-19 digits) - detect and Luhn check
  const ccCandidates = Array.from(s.matchAll(/(?:\b|[^0-9])([0-9][0-9\-\s]{11,25}[0-9])(?:\b|[^0-9])/g)).map((m) => m[1].replace(/[^0-9]/g, ""));
  for (const c of ccCandidates) {
    if (c.length >= 13 && c.length <= 19 && luhnValidate(c)) {
      tags.push("credit_card");
      evidence.push("luhn matched");
      break;
    }
  }

  // IBAN (very loose)
  const ibanRe = /\b[A-Z]{2}\d{2}[A-Z0-9]{4,30}\b/;
  if (ibanRe.test(s)) {
    tags.push("iban");
    evidence.push("iban pattern");
  }

  // postal address heuristic
  const addrRe = /\d+\s+\w+\s+(street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|court|ct)\b/i;
  if (addrRe.test(s)) {
    tags.push("address");
    evidence.push("street pattern");
  }

  // email/phone/cc give higher confidence; address lower.
  let score = 0;
  if (tags.includes("email")) score += 0.35;
  if (tags.includes("phone")) score += 0.25;
  if (tags.includes("credit_card")) score += 0.4;
  if (tags.includes("ssn")) score += 0.45;
  if (tags.includes("iban")) score += 0.35;
  if (tags.includes("address")) score += 0.15;

  // cap confidence between 0 and 1
  const confidence = Math.min(1, score);
  const sensitive = tags.length > 0 && confidence >= 0.15;

  return { tags, sensitive, confidence, evidence };
}

export default { analyzePII };
