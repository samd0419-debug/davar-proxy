const ALLOWED_ORIGIN = "https://samd0419-debug.github.io";
const PRIMARY_KO_VOICE = "ko-KR-Chirp3-HD-Aoede";

function normalizeQ(q = "") {
  return String(q).replace(/\s+/g, " ").trim();
}

async function makeAudioKey(lang, voiceTag, q) {
  const norm = normalizeQ(q);
  const data = new TextEncoder().encode(`${lang}|${voiceTag}|${norm}`);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const digest = hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  return `tts-cache/${lang}/${voiceTag}/${digest.slice(0, 2)}/${digest}.mp3`;
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const referer = request.headers.get("Referer") || "";

    const corsHeaders = {
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Expose-Headers": "X-Used-Model, X-TTS-Cache",
    };
    if (origin === ALLOWED_ORIGIN) {
      corsHeaders["Access-Control-Allow-Origin"] = ALLOWED_ORIGIN;
    }

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 200, headers: corsHeaders });
    }

    // 1. 음성 중계 (GET · R2 바인딩 캐시 우선 -> Google Cloud TTS Aoede / Neural2 / 폴백)
    if (request.method === "GET") {
      if (referer && !referer.startsWith(ALLOWED_ORIGIN)) {
        return new Response("Forbidden", { status: 403, headers: corsHeaders });
      }

      const lang = (url.searchParams.get("lang") || "ko").trim();
      const q = normalizeQ(url.searchParams.get("q") || "");
      if (!q) {
        return new Response("Missing text", { status: 400, headers: corsHeaders });
      }

      const voiceTag = lang === "ko" ? PRIMARY_KO_VOICE.toLowerCase() : "default";
      const cacheKey = await makeAudioKey(lang, voiceTag, q);

      // 1-1) R2 캐시 조회 (HIT)
      if (env.R2_BUCKET) {
        try {
          const obj = await env.R2_BUCKET.get(cacheKey);
          if (obj) {
            return new Response(obj.body, {
              status: 200,
              headers: {
                ...corsHeaders,
                "Content-Type": "audio/mpeg",
                "Cache-Control": "public, max-age=31536000, immutable",
                "X-TTS-Cache": "HIT",
              },
            });
          }
        } catch (err) {
          console.warn("R2 read failed:", err?.message || err);
        }
      }

      // 1-2) 한국어 Google Cloud TTS 호출 (MISS)
      const ttsApiKey = env.GOOGLE_TTS_API_KEY || env.GEMINI_API_KEY;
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
                const bytes = base64ToUint8Array(d.audioContent);
                if (env.R2_BUCKET) {
                  await env.R2_BUCKET.put(cacheKey, bytes, {
                    httpMetadata: {
                      contentType: "audio/mpeg",
                      cacheControl: "public, max-age=31536000, immutable",
                    },
                  }).catch((e) => console.warn("R2 write failed:", e?.message || e));
                }
                console.log(
                  JSON.stringify({
                    event: "tts_miss",
                    lang,
                    voice: cfg.voice.name,
                    chars: q.length,
                  })
                );
                return new Response(bytes, {
                  status: 200,
                  headers: {
                    ...corsHeaders,
                    "Content-Type": "audio/mpeg",
                    "Cache-Control": "public, max-age=86400",
                    "X-TTS-Cache": "MISS",
                  },
                });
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
            const buf = await r.arrayBuffer();
            if (buf.byteLength > 100) {
              if (env.R2_BUCKET) {
                await env.R2_BUCKET.put(cacheKey, buf, {
                  httpMetadata: {
                    contentType: "audio/mpeg",
                    cacheControl: "public, max-age=31536000, immutable",
                  },
                }).catch(() => {});
              }
              return new Response(buf, {
                status: 200,
                headers: {
                  ...corsHeaders,
                  "Content-Type": "audio/mpeg",
                  "Cache-Control": "public, max-age=86400",
                  "X-TTS-Cache": "MISS-FALLBACK",
                },
              });
            }
          }
        } catch {}
      }

      return new Response("TTS Error", { status: 502, headers: corsHeaders });
    }

    // 2. Groq API 중계 (POST)
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405, headers: corsHeaders });
    }

    if (origin !== ALLOWED_ORIGIN) {
      return new Response(
        JSON.stringify({ error: "Forbidden: 허용되지 않은 출처입니다." }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    try {
      const body = await request.json().catch(() => ({}));
      const prompt = body?.prompt;
      if (!prompt || typeof prompt !== "string") {
        return new Response(JSON.stringify({ error: "프롬프트가 비어 있습니다." }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (prompt.length > 15000) {
        return new Response(JSON.stringify({ error: "요청 텍스트가 너무 깁니다." }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (!env.GROQ_API_KEY) {
        return new Response(
          JSON.stringify({ error: "Cloudflare Worker에 GROQ_API_KEY가 설정되지 않았습니다." }),
          { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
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
              Authorization: `Bearer ${env.GROQ_API_KEY}`,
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
            return new Response(
              JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
              {
                status: 200,
                headers: {
                  ...corsHeaders,
                  "Content-Type": "application/json",
                  "X-Used-Model": usedModel,
                },
              }
            );
          } else {
            lastError = await r.text();
          }
        } catch {
          lastStatus = 504;
          lastError = JSON.stringify({ error: `${model} 응답 시간 초과 (15초)` });
        }
      }

      return new Response(lastError, {
        status: lastStatus,
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
          "X-Used-Model": usedModel,
        },
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: err.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
  },
};
