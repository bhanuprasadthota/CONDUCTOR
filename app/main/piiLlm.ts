import https from "https";

type VerificationResult = {
  tags: string[];
  sensitive: boolean;
  confidence: number;
  note?: string;
};

export async function verifyPIIWithOpenAI(content: string, hints: string[] = []): Promise<VerificationResult | null> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;

  const system = `You are a safety assistant that inspects a text blob for personal identifiable information (PII). Return only JSON with keys: tags (array of short tag strings), sensitive (boolean), confidence (0..1), note (short explanation).`;
  const user = `Text:\n"""${content.replace(/"""/g, '""')}"""\nHints: ${hints.join(', ')}\nRespond with JSON only.`;

  const postData = JSON.stringify({
    model: "gpt-3.5-turbo",
    messages: [
      { role: "system", content: system },
      { role: "user", content: user }
    ],
    temperature: 0.0,
    max_tokens: 200
  });

  const options = {
    hostname: "api.openai.com",
    port: 443,
    path: "/v1/chat/completions",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
      "Content-Length": Buffer.byteLength(postData)
    }
  };

  return new Promise((resolve) => {
    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          const body = JSON.parse(data.toString());
          const content = body?.choices?.[0]?.message?.content || "";
          // extract first JSON object
          const m = content.match(/\{[\s\S]*\}/m);
          if (!m) return resolve(null);
          const parsed = JSON.parse(m[0]);
          const out: VerificationResult = {
            tags: parsed.tags || [],
            sensitive: Boolean(parsed.sensitive),
            confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0,
            note: parsed.note || ''
          };
          resolve(out);
        } catch (e) {
          resolve(null);
        }
      });
    });
    req.on("error", () => resolve(null));
    req.write(postData);
    req.end();
  });
}

export default { verifyPIIWithOpenAI };
