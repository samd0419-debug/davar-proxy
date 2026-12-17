export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "X-Used-Model");

  if (req.method === "OPTIONS") return res.status(200).end();

  // 1. 음성 중계 (GET)
  if (req.method === "GET") {
    const lang = req.query.lang || "ko";
    const q = (req.query.q || "").trim();
    if (!q) return res.status(400).send("Missing text");

    const ttsApiKey = process.env.GOOGLE_TTS_API_KEY || process.env.GEMINI_API_KEY;
    if (lang === "ko" && ttsApiKey) {
      const voices = [
        {
          voice: { languageCode: "ko-KR", name: "ko-KR-Chirp3-HD-Aoede" },
          audioConfig: { audioEncoding: "MP3" },
        },
        {
          voice: { languageCode: "ko-KR", name: "ko-KR-Neural2-B" },
          audioConfig: { audioEncoding: "MP3", speakingRate: 0.96, pitch: -1.0 },
        },
      ];

      for (const cfg of voices) {
        try {
          const r = await fetch(
            `https://texttospeech.googleapis.com/v1/text:synthesize?key=${ttsApiKey}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: AbortSignal.timeout(8000),
              body: JSON.stringify({
                input: { text: q },
                voice: cfg.voice,
                audioConfig: cfg.audioConfig,
              }),
            }
          );
          if (r.ok) {
            const d = await r.json();
            if (d.audioContent) {
              res.setHeader("Content-Type", "audio/mpeg");
              res.setHeader("Cache-Control", "public, max-age=86400");
              return res.status(200).send(Buffer.from(d.audioContent, "base64"));
            }
          }
        } catch {}
      }
    }

    const langs = lang === "he" ? ["he", "iw"] : [lang];
    for (const tl of langs) {
      try {
        const r = await fetch(
          `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${tl}&q=${encodeURIComponent(q)}`,
          {
            headers: {
              "User-Agent": "Mozilla/5.0",
              "Referer": "https://translate.google.com/",
            },
            signal: AbortSignal.timeout(6000),
          }
        );
        if (r.ok) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.byteLength > 100) {
            res.setHeader("Content-Type", "audio/mpeg");
            res.setHeader("Cache-Control", "public, max-age=86400");
            return res.status(200).send(buf);
          }
        }
      } catch {}
    }
    return res.status(502).send("TTS Error");
  }

  // 2. Gemini API 중계 (POST · 미국 서버 고정)
  if (req.method !== "POST") return res.status(405).send("Method Not Allowed");

  try {
    const { prompt } = req.body || {};
    if (!prompt) return res.status(400).json({ error: "프롬프트가 비어 있습니다." });
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: "Vercel에 GEMINI_API_KEY가 설정되지 않았습니다." });
    }

    const models = ["gemini-3.5-flash-lite", "gemini-3.5-flash"];
    let lastStatus = 500;
    let lastData = "";
    let usedModel = "";

    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`;
      try {
        const r = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(25000),
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: "application/json",
              maxOutputTokens: 1200,
              temperature: 0.3,
            },
          }),
        });
        lastStatus = r.status;
        lastData = await r.text();
        usedModel = model;
        if (r.ok) break;
      } catch {
        lastStatus = 504;
        lastData = JSON.stringify({ error: `${model} 응답 시간 초과 (25초)` });
      }
    }

    res.setHeader("Content-Type", "application/json");
    res.setHeader("X-Used-Model", usedModel);
    return res.status(lastStatus).send(lastData);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
GitHub의 davar-proxy 저장소 → api/index.js에 아래 전체 코드를 그대로 덮어쓰고 커밋하시면 됩니다. (thinkingConfig 제거, 타임아웃 25초 확대, JSON 잘림 방지를 위해 maxOutputTokens: 1200 적용)

JavaScript
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "X-Used-Model");

  if (req.method === "OPTIONS") return res.status(200).end();

  // 1. 음성 중계 (GET)
  if (req.method === "GET") {
    const lang = req.query.lang || "ko";
    const q = (req.query.q || "").trim();
    if (!q) return res.status(400).send("Missing text");

    const ttsApiKey = process.env.GOOGLE_TTS_API_KEY || process.env.GEMINI_API_KEY;
    if (lang === "ko" && ttsApiKey) {
      const voices = [
        {
          voice: { languageCode: "ko-KR", name: "ko-KR-Chirp3-HD-Aoede" },
          audioConfig: { audioEncoding: "MP3" },
        },
        {
          voice: { languageCode: "ko-KR", name: "ko-KR-Neural2-B" },
          audioConfig: { audioEncoding: "MP3", speakingRate: 0.96, pitch: -1.0 },
        },
      ];

      for (const cfg of voices) {
        try {
          const r = await fetch(
            `https://texttospeech.googleapis.com/v1/text:synthesize?key=${ttsApiKey}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: AbortSignal.timeout(8000),
              body: JSON.stringify({
                input: { text: q },
                voice: cfg.voice,
                audioConfig: cfg.audioConfig,
              }),
            }
          );
          if (r.ok) {
            const d = await r.json();
            if (d.audioContent) {
              res.setHeader("Content-Type", "audio/mpeg");
              res.setHeader("Cache-Control", "public, max-age=86400");
              return res.status(200).send(Buffer.from(d.audioContent, "base64"));
            }
          }
        } catch {}
      }
    }

    const langs = lang === "he" ? ["he", "iw"] : [lang];
    for (const tl of langs) {
      try {
        const r = await fetch(
          `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${tl}&q=${encodeURIComponent(q)}`,
          {
            headers: {
              "User-Agent": "Mozilla/5.0",
              "Referer": "https://translate.google.com/",
            },
            signal: AbortSignal.timeout(6000),
          }
        );
        if (r.ok) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.byteLength > 100) {
            res.setHeader("Content-Type", "audio/mpeg");
            res.setHeader("Cache-Control", "public, max-age=86400");
            return res.status(200).send(buf);
          }
        }
      } catch {}
    }
    return res.status(502).send("TTS Error");
  }

  // 2. Gemini API 중계 (POST · 미국 서버 고정)
  if (req.method !== "POST") return res.status(405).send("Method Not Allowed");

  try {
    const { prompt } = req.body || {};
    if (!prompt) return res.status(400).json({ error: "프롬프트가 비어 있습니다." });
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: "Vercel에 GEMINI_API_KEY가 설정되지 않았습니다." });
    }

    const models = ["gemini-3.5-flash-lite", "gemini-3.5-flash"];
    let lastStatus = 500;
    let lastData = "";
    let usedModel = "";

    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`;
      try {
        const r = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(25000),
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: "application/json",
              maxOutputTokens: 1200,
              temperature: 0.3,
            },
          }),
        });
        lastStatus = r.status;
        lastData = await r.text();
        usedModel = model;
        if (r.ok) break;
      } catch {
        lastStatus = 504;
        lastData = JSON.stringify({ error: `${model} 응답 시간 초과 (25초)` });
      }
    }

    res.setHeader("Content-Type", "application/json");
    res.setHeader("X-Used-Model", usedModel);
    return res.status(lastStatus).send(lastData);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}