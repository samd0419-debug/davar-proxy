import crypto from "crypto";
import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

const ALLOWED_ORIGIN = "https://samd0419-debug.github.io";
const PRIMARY_KO_VOICE = "ko-KR-Chirp3-HD-Despina";

const r2 =
  process.env.R2_ENDPOINT &&
  process.env.R2_ACCESS_KEY_ID &&
  process.env.R2_SECRET_ACCESS_KEY
    ? new S3Client({
        region: "auto",
        endpoint: process.env.R2_ENDPOINT,
        credentials: {
          accessKeyId: process.env.R2_ACCESS_KEY_ID,
          secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
        },
      })
    : null;

const R2_BUCKET = process.env.R2_BUCKET || "";

function normalizeQ(q = "") {
  return String(q).replace(/\s+/g, " ").trim();
}

function makeAudioKey(lang, voiceTag, q) {
  const norm = normalizeQ(q);
  const digest = crypto
    .createHash("sha256")
    .update(`${lang}|${voiceTag}|${norm}`)
    .digest("hex");
  return `tts-cache/${lang}/${voiceTag}/${digest.slice(0, 2)}/${digest}.mp3`;
}

async function streamToBuffer(body) {
  const chunks = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function readR2Cache(key) {
  if (!r2 || !R2_BUCKET) return null;
  try {
    const out = await r2.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: key }));
    return await streamToBuffer(out.Body);
  } catch {
    return null;
  }
}

async function writeR2Cache(key, buf) {
  if (!r2 || !R2_BUCKET || !buf || buf.byteLength === 0) return;
  try {
    await r2.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: key,
        Body: buf,
        ContentType: "audio/mpeg",
        CacheControl: "public, max-age=31536000, immutable",
      })
    );
  } catch (err) {
    console.warn("R2 write failed:", err?.message || err);
  }
}

export default async function handler(req, res) {
  const origin = req.headers.origin || "";
  const referer = req.headers.referer || "";

  // 0. CORS 헤더를 내 GitHub Pages 주소로만 제한
  if (origin === ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "X-Used-Model, X-TTS-Cache");

  if (req.method === "OPTIONS") return res.status(200).end();

  // 1. 음성 중계 (GET · R2 캐시 우선 -> Google Cloud TTS Despina / Neural2 / 폴백)
  if (req.method === "GET") {
    if (referer && !referer.startsWith(ALLOWED_ORIGIN)) {
      return res.status(403).send("Forbidden");
    }

    const lang = String(req.query.lang || "ko").trim();
    const q = normalizeQ(req.query.q || "");
    if (!q) return res.status(400).send("Missing text");

    // 목소리별 캐시 폴더 분리 (기존 Aoede 파일과 섞이지 않게)
    const voiceTag = lang === "ko" ? PRIMARY_KO_VOICE.toLowerCase() : "default";
    const cacheKey = makeAudioKey(lang, voiceTag, q);

    // 1-1) R2 캐시 조회 (HIT)
    const cachedBuf = await readR2Cache(cacheKey);
    if (cachedBuf && cachedBuf.byteLength > 100) {
      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.setHeader("X-TTS-Cache", "HIT");
      return res.status(200).send(cachedBuf);
    }

    // 1-2) 한국어 Google Cloud TTS 호출 (MISS)
    const ttsApiKey = process.env.GOOGLE_TTS_API_KEY || process.env.GEMINI_API_KEY;
    if (lang === "ko" && ttsApiKey) {
      const voices = [
        {
          voice: { languageCode: "ko-KR", name: PRIMARY_KO_VOICE },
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
              const buf = Buffer.from(d.audioContent, "base64");
              await writeR2Cache(cacheKey, buf);
              console.log(
                JSON.stringify({
                  event: "tts_miss",
                  lang,
                  voice: cfg.voice.name,
                  chars: q.length,
                })
              );
              res.setHeader("Content-Type", "audio/mpeg");
              res.setHeader("Cache-Control", "public, max-age=86400");
              res.setHeader("X-TTS-Cache", "MISS");
              return res.status(200).send(buf);
            }
          }
        } catch {}
      }
    }

    // 1-3) 히브리어 또는 폴백 TTS
    const langs = lang === "he" ? ["he", "iw"] : [lang];
    for (const tl of langs) {
      try {
        const r = await fetch(
          `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${tl}&q=${encodeURIComponent(q)}`,
          {
            headers: {
              "User-Agent": "Mozilla/5.0",
              Referer: "https://translate.google.com/",
            },
            signal: AbortSignal.timeout(6000),
          }
        );
        if (r.ok) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.byteLength > 100) {
            await writeR2Cache(cacheKey, buf);
            res.setHeader("Content-Type", "audio/mpeg");
            res.setHeader("Cache-Control", "public, max-age=86400");
            res.setHeader("X-TTS-Cache", "MISS-FALLBACK");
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
            Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
          },
          signal: AbortSignal.timeout(15000),
          body: JSON.stringify({
            model,
            messages: [
              {
                role: "system",
                content:
                  "You are a biblical Hebrew scholar and reformed theologian. Always respond in Korean using valid JSON only.",
              },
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
