import express from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import fs from 'fs/promises';
import JSZip from 'jszip';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const blockedPaths = new Set([
  '/server.js',
  '/package.json',
  '/package-lock.json',
  '/metadata.json',
  '/preview.py',
  '/build_extension.py',
]);

const YOUTUBE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Cookie: 'CONSENT=YES+cb',
};

function isAllowedYouTubeUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    const h = u.hostname.toLowerCase();
    if (h === 'youtube.com' || h.endsWith('.youtube.com') || h === 'youtu.be') {
      return u;
    }
    return null;
  } catch {
    return null;
  }
}

function decodeXmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    });
}

function parseAtomFeed(xml) {
  const beforeEntry = xml.split('<entry>')[0] || '';
  const channelTitleRaw = beforeEntry.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
  const channelTitle = decodeXmlEntities(channelTitleRaw).trim();

  const videos = [];
  const seen = new Set();
  for (const match of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const entry = match[1];
    const videoId = entry.match(/<yt:videoId>([a-zA-Z0-9_-]{6,20})<\/yt:videoId>/)?.[1];
    if (!videoId || seen.has(videoId)) continue;
    seen.add(videoId);

    const titleRaw = entry.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
    const descRaw = entry.match(/<media:description>([\s\S]*?)<\/media:description>/)?.[1] || '';
    const published = entry.match(/<published>([^<]+)<\/published>/)?.[1]?.trim() || '';
    const linkHref = entry.match(/<link[^>]+rel=["']alternate["'][^>]+href=["']([^"']+)["']/)?.[1];

    const title = decodeXmlEntities(titleRaw).trim();
    const description = decodeXmlEntities(descRaw).trim().slice(0, 2000);
    const url =
      linkHref && isAllowedYouTubeUrl(linkHref)
        ? linkHref
        : `https://www.youtube.com/watch?v=${videoId}`;

    if (title) {
      videos.push({
        id: videoId,
        title: title.slice(0, 300),
        url,
        description,
        published,
        thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
      });
    }
  }

  return { channelTitle, videos };
}

function extractChannelIdFromHtml(html) {
  const patterns = [
    /"externalId":"(UC[a-zA-Z0-9_-]{20,30})"/,
    /<meta\s+itemprop="channelId"\s+content="(UC[a-zA-Z0-9_-]{20,30})"/i,
    /"channelId":"(UC[a-zA-Z0-9_-]{20,30})"/,
    /https:\/\/www\.youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{20,30})/,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1]) return m[1];
  }
  return null;
}

function extractChannelAvatarFromHtml(html) {
  const patterns = [
    /<meta\s+property=["']og:image["']\s+content=["'](https:\/\/yt3\.[^"']+)["']/i,
    /<link\s+rel=["']image_src["']\s+href=["'](https:\/\/yt3\.[^"']+)["']/i,
    /"avatar":\{"thumbnails":\[\{"url":"(https:\/\/yt3\.[^"]+)"/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1]) return decodeXmlEntities(m[1]).trim();
  }
  return '';
}

function extractVideoIdFromUrl(u) {
  const h = u.hostname.toLowerCase();
  if (h === 'youtu.be') {
    const id = u.pathname.split('/').filter(Boolean)[0];
    return id && /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? id : null;
  }
  const v = u.searchParams.get('v');
  if (v && /^[a-zA-Z0-9_-]{6,20}$/.test(v)) return v;
  const shortsMatch = u.pathname.match(/^\/(?:shorts|live|embed)\/([a-zA-Z0-9_-]{6,20})/);
  return shortsMatch?.[1] || null;
}

app.use(express.json({ limit: '1mb' }));

let geminiClient = null;
function getGeminiClient(requestKey) {
  // User-provided keys are scoped to this request and are never retained by the server.
  if (requestKey) return new GoogleGenAI({ apiKey: requestKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
  const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
  if (!apiKey) return null;
  if (!geminiClient) {
    geminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return geminiClient;
}

const SUPPORTED_PLATFORMS = ['Facebook', 'Instagram', 'LinkedIn', 'X'];

const PLATFORM_GUIDANCE = {
  Facebook:
    'Warm, personal conversational hook + 1 short insight weaving in a natural search keyword + friendly question to spark comments & likes + video URL on its own line. Include 2–3 specific, search-friendly topic hashtags (no generic filler).',
  Instagram:
    'Relatable, personal opening line + brief 1–2 sentence takeaway with natural SEO phrasing + engaging question for comments + "Watch the full video via the link in our bio." (do not paste raw URL). Include 4–5 mid-tail and niche ranking hashtags people actually search on Instagram.',
  LinkedIn:
    'Insightful, personable opening + concise takeaway with industry search terms + thoughtful discussion question to earn comments + video URL on a clean line. Include 3–4 niche professional hashtags followed on LinkedIn.',
  X: 'Short, punchy human hook or question + video URL. Keep postText + hashtags cleanly under 280 characters total. Include 1–2 focused search/discovery hashtags.',
};

async function generateWithRetry(ai, params, maxAttempts = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await ai.models.generateContent(params);
    } catch (err) {
      lastErr = err;
      const status = err?.status || err?.statusCode || err?.code;
      const isTransient =
        status === 500 ||
        status === 502 ||
        status === 503 ||
        status === 504 ||
        err?.name === 'FetchError' ||
        /network|timeout|ECONNRESET/i.test(String(err?.message || ''));
      if (!isTransient || attempt === maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, 400 * 2 ** (attempt - 1)));
    }
  }
  throw lastErr;
}

function mapGeminiError(err) {
  const status = Number(err?.status || err?.statusCode || 500);
  const msg = String(err?.message || '');
  if (status === 400 || status === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) {
    return {
      status: status === 400 ? 400 : 403,
      error:
        'Gemini API access was rejected. Please check your API key in Settings.',
    };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(msg)) {
    return {
      status: 429,
      error:
        'Gemini API quota limit reached. Please try again shortly or check your API account quota.',
    };
  }
  if (status === 404 || /NOT_FOUND/i.test(msg)) {
    return {
      status: 404,
      error: 'The requested Gemini model was not found.',
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 502,
    error: 'Could not generate copy with Gemini right now. Please try again.',
  };
}

app.use((req, res, next) => {
  if (blockedPaths.has(req.path) || req.path.startsWith('/.')) {
    return res.status(404).end();
  }
  res.setHeader('Cache-Control', 'no-store');
  next();
});

app.options('/api/social/generate', (req, res) => {
  const origin = req.get('origin') || '';
  if (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Gemini-Api-Key');
  }
  return res.status(204).end();
});

const seoResearchCache = new Map();
const SEO_CACHE_TTL_MS = 30 * 60 * 1000;

async function researchSeoKeywords(ai, videoTitle, videoDescription, brandName) {
  const cacheKey = `${videoTitle.toLowerCase()}|${(videoDescription || '').slice(0, 120).toLowerCase()}`;
  const cached = seoResearchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < SEO_CACHE_TTL_MS) {
    return cached.value;
  }

  const researchPrompt = [
    `Identify high-intent, real-world SEO search terms and specific mid-tail / long-tail social hashtags for a video titled: "${videoTitle}".`,
    videoDescription ? `Context: ${videoDescription.slice(0, 400)}` : '',
    brandName ? `Note: Do NOT suggest "${brandName}" as a hashtag because new/small brand tags do not rank.` : '',
    'Focus on what viewers actually type into Google, YouTube, Instagram, and LinkedIn search—avoid broad ultra-saturated tags like #Marketing, #ContentCreation, #Tips, #Video, #Success, #Viral, or #YouTube.',
    'Return a concise bullet list of 6–10 specific search phrases and niche multi-word hashtags with real discovery potential.',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const searchPromise = generateWithRetry(
      ai,
      {
        model: 'gemini-4-hydrogen',
        contents: researchPrompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          tools: [{ googleSearch: {} }],
        },
      },
      2
    );
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('seo_research_timeout')), 8000)
    );
    const searchRes = await Promise.race([searchPromise, timeoutPromise]);
    const val = (searchRes.text || '').trim().slice(0, 1200);
    if (val) {
      if (seoResearchCache.size >= 100) {
        const oldestKey = seoResearchCache.keys().next().value;
        if (oldestKey) seoResearchCache.delete(oldestKey);
      }
      seoResearchCache.set(cacheKey, { ts: Date.now(), value: val });
    }
    return val;
  } catch {
    return '';
  }
}

app.post('/api/social/generate', async (req, res) => {
  const origin = req.get('origin') || '';
  if (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }

  const requestKey = req.get('X-Gemini-Api-Key') || '';
  if (requestKey && (requestKey.length > 512 || !/^[\x21-\x7e]+$/.test(requestKey))) {
    return res.status(400).json({ error: 'The Gemini API key format is invalid. Check it in Settings.' });
  }
  const ai = getGeminiClient(requestKey);
  if (!ai) {
    return res.status(503).json({
      error: 'Add your Gemini API key in Settings before generating posts.',
    });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const brandName = String(body.brandName || '').trim().slice(0, 100);
  const sourcePlatform = String(body.source || 'YouTube').trim().slice(0, 30);
  const tone = String(body.tone || 'warm, personal, and conversational').trim().slice(0, 120);
  const videoTitle = String(body.video?.title || '').trim().slice(0, 300);
  const videoUrl = String(body.video?.url || '').trim().slice(0, 400);
  const videoDescription = String(body.video?.description || '').trim().slice(0, 1500);
  const requestedPlatforms = Array.isArray(body.platforms)
    ? body.platforms.filter((p) => SUPPORTED_PLATFORMS.includes(p))
    : [];
  const platforms = requestedPlatforms.length ? requestedPlatforms : SUPPORTED_PLATFORMS;

  if (!videoTitle || !videoUrl) {
    return res.status(400).json({ error: 'Video title and URL are required to generate posts.' });
  }

  const seoResearch = await researchSeoKeywords(ai, videoTitle, videoDescription, brandName);

  const platformLines = platforms
    .map((p) => `- ${p}: ${PLATFORM_GUIDANCE[p]}`)
    .join('\n');

  const prompt = [
    `Create SEO-friendly, personal social media copy and HIGH-RANKING niche hashtags for each requested platform to promote this ${sourcePlatform} video and encourage genuine comments and likes.`,
    `Brand voice context (do NOT use the brand name as a hashtag): ${brandName || 'Creator Brand'}`,
    `Voice / tone: ${tone}`,
    `Video title: ${videoTitle}`,
    `Video URL: ${videoUrl}`,
    videoDescription ? `Video notes (summarize naturally—do NOT dump raw links, timestamps, or boilerplate): ${videoDescription}` : '',
    seoResearch ? `Real-world SEO keyword & niche tag research to draw from:\n${seoResearch}` : '',
    '',
    'Platform rules:',
    platformLines,
    '',
    'Strict SEO & formatting rules:',
    '- NEVER use generic saturated filler tags (#Marketing, #ContentCreation, #VideoMarketing, #CreatorEconomy, #Tips, #Success, #Viral, #YouTube, #TikTok, #Inspiration).',
    brandName ? `- NEVER use #${brandName.replace(/\s+/g, '')} as a hashtag—the brand does not rank on search; use topic/problem/solution tags people actually search.` : '',
    '- Choose specific, multi-word, high-intent ranking hashtags (mid-tail and niche discovery tags with strong search intent and realistic ranking competition, e.g. #HomeStudioLighting or #KeyLightSetup instead of #Lighting).',
    '- Weave 1–2 natural search keywords into postText smoothly so social search indexes the post.',
    '- Keep every post concise, uncluttered, and scannable—never fill every line or write walls of text.',
    '- Sound like a real person sharing something helpful, ending with a gentle question or prompt that invites comments and likes.',
    '- Do NOT put hashtags inside postText; put space-separated #hashtags exclusively in the hashtags field.',
    '- Include a short, warm firstComment (1–2 sentences) the creator can post as a pinned comment or reply starter to spark conversation.',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const response = await generateWithRetry(ai, {
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        systemInstruction:
          'You are a senior social SEO strategist and copywriter. You know that small brand names and broad 1-word hashtags never rank. Always choose specific, search-intent, mid-tail and long-tail ranking hashtags paired with warm, uncluttered, conversation-starting copy that attracts comments and likes.',
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            platforms: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  platform: {
                    type: Type.STRING,
                    description: 'Exact platform name: Facebook, Instagram, LinkedIn, or X.',
                  },
                  postText: {
                    type: Type.STRING,
                    description:
                      'Clean, concise, personal SEO post copy without hashtags. Includes the video URL for Facebook, LinkedIn, and X.',
                  },
                  hashtags: {
                    type: Type.STRING,
                    description:
                      'Space-separated, specific high-ranking SEO hashtags (no brand tag, no generic filler), e.g. #HomeStudioLighting #KeyLightSetup.',
                  },
                  seoFocus: {
                    type: Type.STRING,
                    description: '2–3 short target search keywords these tags help rank for.',
                  },
                  firstComment: {
                    type: Type.STRING,
                    description:
                      'A friendly 1-2 sentence pinned comment or conversation starter to attract comments and likes.',
                  },
                },
                required: ['platform', 'postText', 'hashtags', 'seoFocus', 'firstComment'],
              },
            },
          },
          required: ['platforms'],
        },
      },
    });

    const rawText = (response.text ?? '{}').trim();
    const parsed = JSON.parse(rawText);
    const items = Array.isArray(parsed.platforms) ? parsed.platforms : [];
    const results = {};
    for (const item of items) {
      if (!item || !SUPPORTED_PLATFORMS.includes(item.platform)) continue;
      results[item.platform] = {
        postText: String(item.postText || '').trim(),
        hashtags: String(item.hashtags || '').trim(),
        seoFocus: String(item.seoFocus || '').trim(),
        firstComment: String(item.firstComment || '').trim(),
      };
    }

    if (!Object.keys(results).length) {
      return res.status(502).json({ error: 'Gemini returned an empty response. Please try again.' });
    }

    return res.json({ platforms: results });
  } catch (err) {
    const mapped = mapGeminiError(err);
    return res.status(mapped.status).json({ error: mapped.error });
  }
});

app.get('/api/youtube/videos', async (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  const parsed = isAllowedYouTubeUrl(rawUrl);
  if (!parsed) {
    return res.status(400).json({ error: 'Please provide a valid HTTPS YouTube channel URL.' });
  }

  try {
    // 1. Playlist feed if ?list= is present without a single video
    const listId = parsed.searchParams.get('list');
    if (listId && /^[a-zA-Z0-9_-]{10,60}$/.test(listId) && !parsed.searchParams.get('v')) {
      const feedRes = await fetch(
        `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(listId)}`,
        { headers: YOUTUBE_HEADERS, signal: AbortSignal.timeout(10000) }
      );
      if (!feedRes.ok) {
        return res.status(502).json({ error: 'Could not load videos from that YouTube playlist.' });
      }
      const xml = await feedRes.text();
      return res.json(parseAtomFeed(xml));
    }

    // 2. Single video URL fallback
    const singleVideoId = extractVideoIdFromUrl(parsed);
    if (singleVideoId) {
      const watchUrl = `https://www.youtube.com/watch?v=${singleVideoId}`;
      const oembedRes = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`,
        { headers: YOUTUBE_HEADERS, signal: AbortSignal.timeout(10000) }
      );
      if (!oembedRes.ok) {
        return res.status(404).json({ error: 'Could not find that YouTube video.' });
      }
      const info = await oembedRes.json();
      return res.json({
        channelTitle: info.author_name || '',
        videos: [
          {
            id: singleVideoId,
            title: String(info.title || 'YouTube Video').slice(0, 300),
            url: watchUrl,
            description: '',
            published: '',
            thumbnail: `https://i.ytimg.com/vi/${singleVideoId}/mqdefault.jpg`,
          },
        ],
      });
    }

    // 3. Direct /channel/UC... URL
    let channelId = parsed.pathname.match(/\/channel\/(UC[a-zA-Z0-9_-]{20,30})/)?.[1] || null;
    let channelAvatar = '';

    // 4. Resolve @handle, /c/..., /user/... via YouTube page HTML
    if (!channelId) {
      const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
      const targetUrl = `https://www.youtube.com${cleanPath}`;
      const pageRes = await fetch(targetUrl, {
        headers: YOUTUBE_HEADERS,
        signal: AbortSignal.timeout(10000),
      });
      if (!pageRes.ok) {
        return res.status(404).json({
          error: 'Could not open that YouTube channel. Check that the channel URL is public and spelled correctly.',
        });
      }
      const html = await pageRes.text();
      channelId = extractChannelIdFromHtml(html);
      channelAvatar = extractChannelAvatarFromHtml(html);
    }

    if (!channelId || !/^UC[a-zA-Z0-9_-]{20,30}$/.test(channelId)) {
      return res.status(404).json({
        error: 'Could not find a YouTube channel ID for that URL. Try using the full @handle or /channel/UC... URL.',
      });
    }

    const feedRes = await fetch(
      `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
      { headers: YOUTUBE_HEADERS, signal: AbortSignal.timeout(10000) }
    );
    if (!feedRes.ok) {
      return res.status(502).json({ error: 'YouTube did not return a video feed for this channel.' });
    }

    const xml = await feedRes.text();
    const result = parseAtomFeed(xml);
    return res.json({ channelId, channelAvatar, ...result });
  } catch (err) {
    const message =
      err?.name === 'TimeoutError'
        ? 'YouTube took too long to respond. Please try again.'
        : 'Failed to fetch videos from YouTube.';
    return res.status(502).json({ error: message });
  }
});

function isAllowedTikTokUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    const h = u.hostname.toLowerCase();
    if (h === 'tiktok.com' || h.endsWith('.tiktok.com')) return u;
    return null;
  } catch {
    return null;
  }
}

const TIKTOK_BOT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  'Accept-Language': 'en-US,en;q=0.9',
};

function safeTikTokThumb(raw) {
  if (typeof raw !== 'string') return '';
  const val = raw.trim();
  if (!val.startsWith('https://')) return '';
  // tiktok.com/api/img returns 403 on direct hotlink; prefer CDN URLs
  if (/^https:\/\/(?:www\.)?tiktok\.com\/api\/img\//i.test(val)) return '';
  return val;
}

function mapJsonLdVideo(obj, fallbackHandle = '') {
  if (!obj || typeof obj !== 'object') return null;
  const rawUrl = String(obj.url || obj.mainEntityOfPage?.['@id'] || '').trim();
  let m = rawUrl.match(/https?:\/\/(?:www\.)?tiktok\.com\/(@[^/]+)\/(?:video|photo)\/(\d+)/i);
  if (!m) return null;
  const canonical = `https://www.tiktok.com/${m[1]}/video/${m[2]}`;
  const rawTitle = decodeXmlEntities(String(obj.name || obj.description || '')).replace(/\s+/g, ' ').trim();
  const title = (rawTitle || `TikTok video ${m[2]}`).slice(0, 300);
  const description = decodeXmlEntities(String(obj.description || obj.name || '')).trim().slice(0, 2000);
  const published = typeof obj.uploadDate === 'string' ? obj.uploadDate.trim() : '';
  const thumbList = Array.isArray(obj.thumbnailUrl) ? obj.thumbnailUrl : [obj.thumbnailUrl];
  const thumbnail = thumbList.map(safeTikTokThumb).find(Boolean) || '';
  const creatorName = decodeXmlEntities(String(obj.creator?.name || obj.creator?.alternateName || fallbackHandle || '')).trim();
  return {
    video: { id: m[2], title, url: canonical, description, published, thumbnail },
    creatorName,
  };
}

app.get('/api/tiktok/videos', async (req, res) => {
  const origin = req.get('origin') || '';
  if (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  const parsed = isAllowedTikTokUrl(rawUrl);
  if (!parsed) {
    return res.status(400).json({ error: 'Please provide a valid HTTPS TikTok account or video URL.' });
  }

  try {
    let targetUrl = parsed.toString();
    const h = parsed.hostname.toLowerCase();
    // Resolve short links like vm.tiktok.com or /t/...
    if (h === 'vm.tiktok.com' || h === 'vt.tiktok.com' || /^\/t\//.test(parsed.pathname)) {
      const resolved = await fetch(targetUrl, {
        headers: YOUTUBE_HEADERS,
        redirect: 'follow',
        signal: AbortSignal.timeout(10000),
      }).catch(() => null);
      if (resolved?.url && isAllowedTikTokUrl(resolved.url)) {
        targetUrl = resolved.url;
      }
    }

    const finalUrl = new URL(targetUrl);
    const videoMatch = finalUrl.pathname.match(/^\/@([^/]+)\/(?:video|photo)\/(\d+)/);
    if (videoMatch) {
      const cleanVideoUrl = `https://www.tiktok.com${videoMatch[0]}`;
      const [botRes, oembedRes] = await Promise.allSettled([
        fetch(cleanVideoUrl, { headers: TIKTOK_BOT_HEADERS, signal: AbortSignal.timeout(10000) }),
        fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(cleanVideoUrl)}`, {
          headers: YOUTUBE_HEADERS,
          signal: AbortSignal.timeout(10000),
        }),
      ]);

      if (botRes.status === 'fulfilled' && botRes.value.ok) {
        const html = await botRes.value.text();
        const voMatch = html.match(/<script type="application\/ld\+json" id="VideoObject"[^>]*>([\s\S]*?)<\/script>/);
        if (voMatch) {
          try {
            const parsedVo = mapJsonLdVideo(JSON.parse(voMatch[1]), videoMatch[1]);
            if (parsedVo) {
              if (oembedRes.status === 'fulfilled' && oembedRes.value.ok) {
                const info = await oembedRes.value.json().catch(() => null);
                if (!parsedVo.video.thumbnail && info?.thumbnail_url) {
                  parsedVo.video.thumbnail = safeTikTokThumb(info.thumbnail_url);
                }
              }
              return res.json({
                channelTitle: parsedVo.creatorName || videoMatch[1],
                channelAvatar: '',
                videos: [parsedVo.video],
              });
            }
          } catch {}
        }
      }

      if (oembedRes.status === 'fulfilled' && oembedRes.value.ok) {
        const info = await oembedRes.value.json().catch(() => ({}));
        return res.json({
          channelTitle: info.author_name || videoMatch[1],
          channelAvatar: '',
          videos: [
            {
              id: videoMatch[2],
              title: String(info.title || `TikTok video ${videoMatch[2]}`).slice(0, 300),
              url: cleanVideoUrl,
              description: '',
              published: '',
              thumbnail: safeTikTokThumb(info.thumbnail_url),
            },
          ],
        });
      }

      return res.status(404).json({ error: 'Could not load that TikTok video.' });
    }

    // Account profile page fetch (clean handle path if present)
    const handleMatch = finalUrl.pathname.match(/^\/@([^/]+)/);
    const profileUrl = handleMatch
      ? `https://www.tiktok.com/@${handleMatch[1]}`
      : `${finalUrl.origin}${finalUrl.pathname}`;

    const [botRes, browserRes] = await Promise.allSettled([
      fetch(profileUrl, { headers: TIKTOK_BOT_HEADERS, signal: AbortSignal.timeout(10000) }),
      fetch(profileUrl, { headers: YOUTUBE_HEADERS, signal: AbortSignal.timeout(10000) }),
    ]);

    let channelTitle = '';
    let channelAvatar = '';
    const videos = [];
    const seen = new Set();

    if (browserRes.status === 'fulfilled' && browserRes.value.ok) {
      const html = await browserRes.value.text();
      const uniMatch = html.match(/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/);
      if (uniMatch) {
        try {
          const data = JSON.parse(uniMatch[1]);
          const userDetail = data?.__DEFAULT_SCOPE__?.['webapp.user-detail'];
          const user = userDetail?.userInfo?.user;
          if (user) {
            channelTitle = String(user.nickname || user.uniqueId || '').trim();
            const av = user.avatarMedium || user.avatarLarger || user.avatarThumb || '';
            if (typeof av === 'string' && av.startsWith('https://')) channelAvatar = av;
          }
          const itemList = Array.isArray(userDetail?.itemList) ? userDetail.itemList : [];
          for (const item of itemList) {
            const vid = String(item?.id || '').trim();
            const author = String(item?.author?.uniqueId || user?.uniqueId || '').trim();
            if (!vid || !author) continue;
            const vUrl = `https://www.tiktok.com/@${author}/video/${vid}`;
            if (seen.has(vUrl)) continue;
            seen.add(vUrl);
            videos.push({
              id: vid,
              title: String(item.desc || `TikTok video ${vid}`).slice(0, 300),
              url: vUrl,
              description: String(item.desc || '').slice(0, 2000),
              published: item.createTime ? new Date(Number(item.createTime) * 1000).toISOString() : '',
              thumbnail: safeTikTokThumb(item?.video?.cover),
            });
          }
        } catch {}
      }
    }

    if (botRes.status === 'fulfilled' && botRes.value.ok) {
      const html = await botRes.value.text();
      const listMatch = html.match(/<script type="application\/ld\+json" id="ItemList"[^>]*>([\s\S]*?)<\/script>/);
      if (listMatch) {
        try {
          const parsedList = JSON.parse(listMatch[1]);
          const elements = Array.isArray(parsedList?.itemListElement) ? parsedList.itemListElement : [];
          for (const el of elements) {
            const mapped = mapJsonLdVideo(el, handleMatch?.[1] || '');
            if (!mapped) continue;
            if (!channelTitle && mapped.creatorName) channelTitle = mapped.creatorName;
            if (seen.has(mapped.video.url)) continue;
            seen.add(mapped.video.url);
            videos.push(mapped.video);
          }
        } catch {}
      }

      if (!videos.length) {
        const fallbackMatches = html.matchAll(/https?:\/\/(?:www\.)?tiktok\.com\/(@[^/"'\s<]+)\/(?:video|photo)\/(\d+)/gi);
        for (const m of fallbackMatches) {
          const vUrl = `https://www.tiktok.com/${m[1]}/video/${m[2]}`;
          if (seen.has(vUrl)) continue;
          seen.add(vUrl);
          videos.push({
            id: m[2],
            title: `TikTok video ${m[2]}`,
            url: vUrl,
            description: '',
            published: '',
            thumbnail: '',
          });
        }
      }
    }

    if (!videos.length && botRes.status !== 'fulfilled' && browserRes.status !== 'fulfilled') {
      return res.status(502).json({ error: 'Could not reach TikTok right now. Please try again.' });
    }

    return res.json({
      channelTitle,
      channelAvatar,
      videos,
      requiresBrowser: videos.length === 0,
    });
  } catch (err) {
    const message =
      err?.name === 'TimeoutError'
        ? 'TikTok took too long to respond. Please try again.'
        : 'Failed to inspect that TikTok link.';
    return res.status(502).json({ error: message });
  }
});

const EXTENSION_FILES = ['manifest.json', 'popup.html', 'popup.js', 'index.html', 'app.js', 'styles.css'];

app.get(['/api/extension.zip', '/scenering-marketer-extension.zip'], async (req, res) => {
  try {
    const extDir = path.join(__dirname, 'extension');
    const zip = new JSZip();
    await Promise.all(
      EXTENSION_FILES.map(async (name) => {
        const data = await fs.readFile(path.join(extDir, name));
        zip.file(name, data, {
          dosPermissions: 0x20,
          unixPermissions: 0o644,
        });
      })
    );
    const proto = String(req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
    const host = req.get('host');
    if (host) {
      zip.file(
        'api_origin.json',
        JSON.stringify({ apiOrigin: `${proto}://${host}` }),
        { dosPermissions: 0x20, unixPermissions: 0o644 }
      );
    }
    const zipBuffer = await zip.generateAsync({
      type: 'nodebuffer',
      platform: 'DOS',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });
    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="scenering-marketer-extension.zip"');
    res.setHeader('Content-Length', String(zipBuffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.end(zipBuffer);
  } catch {
    return res.status(500).json({ error: 'Could not package browser extension.' });
  }
});

app.use(express.static(__dirname, { dotfiles: 'ignore' }));

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Scenering Marketer listening on http://0.0.0.0:${PORT}`);
});
