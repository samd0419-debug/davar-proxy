const ALLOWED_ORIGIN = "https://samd0419-debug.github.io";

export default async function handler(req, res) {
  const origin = req.headers.origin || "";
  const referer = req.headers.referer || "";

  // 0. CORS 헤더를 내 GitHub Pages 주소로만 제한
  if (origin === ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "X-Used-Model");

  if (req.method === "OPTIONS") return res.status(200).end();

  // 1. 음성 중계 (GET · 기존 Google Cloud TTS Chirp3-HD / Neural2 그대로 유지)
  if (req.method === "GET") {
    if (referer && !referer.startsWith(ALLOWED_ORIGIN)) {
      return res.status(403).send("Forbidden");
    }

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

  // 2. Groq 무료 API 중계 (POST · 초고속 JSON 응답 + 출처·길이 보안 검사)
  if (req.method !== "POST") return res.status(405).send("Method Not Allowed");

  if (origin !== ALLOWED_ORIGIN) {
    return res.status(403).json({ error: "Forbidden: 허용되지 않은 출처입니다." });
  }

  try {
    const { prompt } = req.body || {};
    if (!prompt || typeof prompt !== "string") {
      return res.status(400).json({ error: "프롬프트가 비어 있습니다." });
    }
    if (prompt.length > 15000) {
      return res.status(400).json({ error: "요청 텍스트가 너무 깁니다." });
    }
    if (!process.env.GROQ_API_KEY) {
      return res.status(500).json({ error: "Vercel에 GROQ_API_KEY가 설정되지 않았습니다." });
    }

    const models = ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"];
    let lastStatus = 500;
    let lastError = "분석 실패";
    let usedModel = "";

    for (const model of models) {
      try {
        const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${process.env.GROQ_API_KEY}`,
          },
          signal: AbortSignal.timeout(15000),
          body: JSON.stringify({
            model,
            messages: [
              { role: "system", content: "You are a biblical Hebrew scholar and reformed theologian. Always respond in Korean using valid JSON only." },
              { role: "user", content: prompt },
            ],
            response_format: { type: "json_object" },
            temperature: 0.3,
            max_tokens: 2200,
          }),
        });

        lastStatus = r.status;
        usedModel = model;

        if (r.ok) {
          const d = await r.json();
          const text = d.choices?.[0]?.message?.content || "{}";
          res.setHeader("Content-Type", "application/json");
          res.setHeader("X-Used-Model", usedModel);
          // 기존 index.html이 그대로 읽을 수 있도록 호환 형식으로 반환
          return res.status(200).json({
            candidates: [{ content: { parts: [{ text }] } }],
          });
        } else {
          lastError = await r.text();
        }
      } catch {
        lastStatus = 504;
        lastError = JSON.stringify({ error: `${model} 응답 시간 초과 (15초)` });
      }
    }

    res.setHeader("Content-Type", "application/json");
    res.setHeader("X-Used-Model", usedModel);
    return res.status(lastStatus).send(lastError);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
