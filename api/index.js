export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  // 1. 음성 중계 (GET)
  if (req.method === "GET") {
    const lang = req.query.lang || "ko";
    const q = (req.query.q || "").trim();
    if (!q) return res.status(400).send("Missing text");

    const ttsApiKey = process.env.GOOGLE_TTS_API_KEY || process.env.GEMINI_API_KEY;
    if (lang === "ko" && ttsApiKey) {
      const voiceConfigs = [
        {
          voice: { languageCode: "ko-KR", name: "ko-KR-Chirp3-HD-Aoede" },
          audioConfig: { audioEncoding: "MP3" },
        },
        {
          voice: { languageCode: "ko-KR", name: "ko-KR-Neural2-B" },
          audioConfig: { audioEncoding: "MP3", speakingRate: 0.96, pitch: -1.0 },
        },
      ];

      for (const cfg of voiceConfigs) {
        try {
          const gcpRes = await fetch(
            `https://texttospeech.googleapis.com/v1/text:synthesize?key=${ttsApiKey}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                input: { text: q },
                voice: cfg.voice,
                audioConfig: cfg.audioConfig,
              }),
            }
          );
          if (gcpRes.ok) {
            const gcpData = await gcpRes.json();
            if (gcpData.audioContent) {
              const buf = Buffer.from(gcpData.audioContent, "base64");
              res.setHeader("Content-Type", "audio/mpeg");
              res.setHeader("Cache-Control", "public, max-age=86400");
              return res.status(200).send(buf);
            }
          }
        } catch {}
      }
    }

    const langCandidates = lang === "he" ? ["he", "iw"] : [lang];
    for (const tl of langCandidates) {
      try {
        const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${tl}&q=${encodeURIComponent(q)}`;
        const ttsRes = await fetch(ttsUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Referer": "https://translate.google.com/",
          },
        });
        if (ttsRes.ok) {
          const buf = Buffer.from(await ttsRes.arrayBuffer());
          if (buf.byteLength > 100) {
            res.setHeader("Content-Type", "audio/mpeg");
            res.setHeader("Cache-Control", "public, max-age=86400");
            return res.status(200).send(buf);
          }
        }
      } catch {}
    }
    return res.status(502).send("TTS Fetch Error");
  }

  // 2. Gemini API 중계 (POST · 미국 서버 고정 실행)
  if (req.method !== "POST") {
    return res.status(405).send("Method Not Allowed");
  }

  try {
    const { prompt } = req.body || {};
    if (!prompt) return res.status(400).json({ error: "프롬프트가 비어 있습니다." });
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: "Vercel에 GEMINI_API_KEY가 설정되지 않았습니다." });
    }

    const models = ["gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-2.5-flash"];
    let lastStatus = 500;
    let lastData = "";

    for (const model of models) {
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`;
      const geminiRes = await fetch(geminiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
           responseMimeType: "application/json",
           thinkingConfig: { thinkingBudget: 0 },
          },
        }),
      });
      lastStatus = geminiRes.status;
      lastData = await geminiRes.text();
      if (geminiRes.ok) break;
    }

    res.setHeader("Content-Type", "application/json");
    return res.status(lastStatus).send(lastData);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
