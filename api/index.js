const ALLOWED_ORIGIN = "https://samd0419-debug.github.io";

export default async function handler(req, res) {
  const origin = req.headers.origin || "";
  const referer = req.headers.referer || "";

  // 1. CORS 헤더를 내 GitHub Pages 주소로만 제한
  if (origin === ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  // 2. 음성 낭독 요청 (GET: Google TTS 프록시)
  if (req.method === "GET") {
    if (referer && !referer.startsWith(ALLOWED_ORIGIN)) {
      return res.status(403).send("Forbidden");
    }

    const q = (req.query.q || req.query.text || "").toString().trim();
    const lang = (req.query.lang || "ko").toString().trim();
    if (!q) {
      return res.status(400).send("Missing text");
    }

    try {
      const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(q)}`;
      const ttsRes = await fetch(ttsUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0"
        }
      });

      if (!ttsRes.ok) {
        return res.status(ttsRes.status).send("TTS fetch failed");
      }

      const audioBuffer = Buffer.from(await ttsRes.arrayBuffer());
      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Cache-Control", "public, max-age=86400");
      return res.status(200).send(audioBuffer);
    } catch (err) {
      return res.status(500).send("TTS error");
    }
  }

  // 3. AI 원어·주해·지도 요청 (POST: Gemini API 프록시)
  if (req.method === "POST") {
    if (origin !== ALLOWED_ORIGIN) {
      return res.status(403).json({ error: "Forbidden: 허용되지 않은 출처입니다." });
    }

    const prompt = req.body?.prompt;
    if (!prompt || typeof prompt !== "string") {
      return res.status(400).json({ error: "Missing prompt" });
    }
    if (prompt.length > 15000) {
      return res.status(400).json({ error: "Prompt too long" });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: "Server API key not configured" });
    }

    const model = process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";
    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    try {
      const geminiRes = await fetch(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.2
          }
        })
      });

      const data = await geminiRes.json();
      return res.status(geminiRes.status).json(data);
    } catch (err) {
      return res.status(500).json({ error: "Gemini API request failed" });
    }
  }

  return res.status(405).json({ error: "Method Not Allowed" });
}