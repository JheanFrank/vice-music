// Build trigger: 2026-10-23T22:30:00.0000000Z
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dns from 'dns';
import { spawn } from 'child_process';
import { Readable } from 'stream';
import ffmpegPath from 'ffmpeg-static';
import { Ytdl, Client, createPoTokenProvider } from '@distube/ytdl-core';
import { getUser, createUser, getPlaylist, getPlaylistTombstones, addToPlaylist, removeFromPlaylist, addMultipleToPlaylist, setPlaylist, isUserVipActive, setUserVip } from './db.mjs';

try {
  if (ffmpegPath) fs.chmodSync(ffmpegPath, 0o755);
} catch (_) {}

// Motor de descarga multi-cliente (VisionOS primero: no requiere base.js) con PO Token BotGuard automático
let activePoTokenProvider = null;
let ytdlInstance = new Ytdl({ clients: [Client.VisionOS, Client.Tv, Client.WebEmbedded, Client.Mweb] });
const poTokenInitPromise = createPoTokenProvider()
  .then(po => {
    activePoTokenProvider = po;
    ytdlInstance = new Ytdl({
      getPoToken: po,
      clients: [Client.VisionOS, Client.Mweb, Client.Tv, Client.WebEmbedded]
    });
    console.log('🛡️ [YTDL] BotGuard PO Token Provider activado con éxito (VisionOS + Mweb).');
    return po;
  })
  .catch(err => {
    console.warn('⚠️ [YTDL] PO Token no pudo iniciar, usando clientes estándar:', err.message);
    return null;
  });
console.log('⚡ [YTDL] Motor multi-cliente nativo (VisionOS/Tv/WebEmbedded/Mweb) iniciado.');

const audioUrlCache = new Map();
const motionArtworkCache = new Map();

const INVIDIOUS_INSTANCES = [
  'https://yt.chocolatemoo53.com'
];

function normalizeStr(str) {
  return (str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[øØ]/g, 'o')
    .replace(/[łŁ]/g, 'l')
    .replace(/[đĐðÐ]/g, 'd')
    .replace(/ß/g, 'ss')
    .replace(/[æÆ]/g, 'ae')
    .replace(/[œŒ]/g, 'oe')
    .replace(/[þÞ]/g, 'th')
    .toLowerCase()
    .trim();
}

function collapseDoubles(str) {
  return (str || '').replace(/(.)\1+/g, '$1');
}

function matchesArtistToken(haystackNorm, tokenNorm) {
  if (!tokenNorm) return false;
  const escaped = tokenNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp('\\b' + escaped + '\\b', 'i').test(haystackNorm)) return true;
  if (tokenNorm.length >= 4) {
    const collapsedTok = collapseDoubles(tokenNorm);
    const words = haystackNorm.split(/[^a-z0-9]+/).filter(w => w.length >= 4);
    if (words.some(w => collapseDoubles(w) === collapsedTok)) return true;
  }
  return false;
}

const ARTIST_STOP_WORDS = new Set(['de', 'la', 'el', 'los', 'las', 'del', 'san', 'y', 'e', 'en', 'con', 'por', 'the', 'and', 'of', 'ft', 'feat']);

function cleanArtistName(raw) {
  let name = (raw || '').replace(/^[\(\[\{\s\.,:;\-–—]+|[\)\]\}\s\.,:;\-–—]+$/g, '').trim();
  name = name.replace(/^(?:ft\.?|feat\.?|con|y|and|&|x)\s+/i, '').trim();
  name = name.replace(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)$/i, '').trim();
  return name.replace(/^[\(\[\{\s\.,:;\-–—]+|[\)\]\}\s\.,:;\-–—]+$/g, '').trim();
}

function getFullArtistCredits(artist, title) {
  let fullArtist = (artist || '').trim();
  if (!title) return fullArtist;

  const featMatch = title.match(/[\(\[]\s*(?:feat\.?|ft\.?|con)\s+([^\)\]]+)[\)\]]/i);
  if (featMatch && featMatch[1]) {
    const existingTokens = fullArtist
      .split(/\s*(?:&|&amp;|,|\/|\\|[xX]|ft\.?|feat\.?|con)\s*/i)
      .map(t => normalizeStr(cleanArtistName(t)))
      .filter(Boolean);

    const featTokens = featMatch[1]
      .split(/\s*(?:&|&amp;|,|\/|\\|[xX]|ft\.?|feat\.?|con)\s*/i)
      .map(t => cleanArtistName(t))
      .filter(Boolean);

    const newArtists = featTokens.filter(fa => {
      const normFa = normalizeStr(fa);
      if (!normFa || normFa.length < 2) return false;
      return !existingTokens.some(ex => ex === normFa || ex.includes(normFa) || normFa.includes(ex));
    });

    if (newArtists.length > 0) {
      fullArtist = `${fullArtist} ft. ${newArtists.join(', ')}`;
    }
  }
  return fullArtist;
}

function parseDurationSec(durStr) {
  if (!durStr) return 0;
  const parts = durStr.trim().split(':').map(Number);
  if (parts.some(isNaN)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

const BAD_CHANNELS = [
  'latinhype', 'cantoyo', 'karaoke', 'clean hits', 'reaction', 'tutorial',
  'videos oficiales fm', 'flowkalle', 'gustavo paternina', 'ted sky', 'lover of music',
  'flow trap', 'trap urbano', 'find x', 'maycol estrenos', 'corto goat', 'temazos',
  'temazos de reggaeton', 'pxxr4ever', 'uforia debut'
];

async function fetchYtCandidatesInnerTube(queryTerm, isIsrc = false) {
  try {
    const r = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
      body: JSON.stringify({
        context: { client: { clientName: 'WEB', clientVersion: '2.20241126.01.00', hl: 'es', gl: 'CO' } },
        query: queryTerm
      }),
      signal: AbortSignal.timeout(3000)
    });
    if (!r.ok) return [];
    const data = await r.json();
    const sections = data.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
    const candidates = [];
    for (const s of sections) {
      for (const it of (s.itemSectionRenderer?.contents || [])) {
        const v = it.videoRenderer;
        if (v && v.videoId && v.videoId.length === 11) {
          const title = v.title?.runs?.[0]?.text || '';
          const channel = v.ownerText?.runs?.[0]?.text || '';
          const badges = v.ownerBadges?.map(b => b.metadataBadgeRenderer?.style) || [];
          const hasAudioBadge = v.ownerBadges?.some(b => b.metadataBadgeRenderer?.icon?.iconType === 'AUDIO_BADGE') || false;
          const isVerified = badges.some(b => b && (b.includes('VERIFIED') || b.includes('ARTIST'))) || hasAudioBadge;
          const isTopic = channel.endsWith(' - Topic') || channel.includes('Topic');
          const durStr = v.lengthText?.simpleText || v.thumbnailOverlays?.[0]?.thumbnailOverlayTimeStatusRenderer?.text?.simpleText || '';
          candidates.push({ id: v.videoId, title, channel, isVerified, isTopic, hasAudioBadge, fromIsrc: isIsrc, durStr, durSec: parseDurationSec(durStr) });
        }
      }
    }
    return candidates;
  } catch (_) {
    return [];
  }
}

async function fetchYtCandidates(queryTerm, isIsrc = false) {
  try {
    const ytRes = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(queryTerm)}`, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept-Language': 'es-419,es;q=0.9,en;q=0.8'
      },
      signal: AbortSignal.timeout(3800)
    });
    if (!ytRes.ok) return await fetchYtCandidatesInnerTube(queryTerm, isIsrc);
    const html = await ytRes.text();
    const startIdx = html.indexOf('var ytInitialData = ');
    if (startIdx === -1) return await fetchYtCandidatesInnerTube(queryTerm, isIsrc);
    const endIdx = html.indexOf(';</script>', startIdx);
    const data = JSON.parse(html.substring(startIdx + 20, endIdx));
    const sections = data.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
    const candidates = [];
    for (const s of sections) {
      const items = s.itemSectionRenderer?.contents || [];
      for (const it of items) {
        const v = it.videoRenderer;
        if (v && v.videoId && v.videoId.length === 11) {
          const title = v.title?.runs?.[0]?.text || '';
          const channel = v.ownerText?.runs?.[0]?.text || '';
          const badges = v.ownerBadges?.map(b => b.metadataBadgeRenderer?.style) || [];
          const hasAudioBadge = v.ownerBadges?.some(b => b.metadataBadgeRenderer?.icon?.iconType === 'AUDIO_BADGE') || false;
          const isVerified = badges.some(b => b && (b.includes('VERIFIED') || b.includes('ARTIST'))) || hasAudioBadge;
          const isTopic = channel.endsWith(' - Topic') || channel.includes('Topic');
          const durStr = v.lengthText?.simpleText || v.thumbnailOverlays?.[0]?.thumbnailOverlayTimeStatusRenderer?.text?.simpleText || '';
          const durSec = parseDurationSec(durStr);
          candidates.push({ id: v.videoId, title, channel, isVerified, isTopic, hasAudioBadge, fromIsrc: isIsrc, durStr, durSec });
        }
      }
    }
    if (candidates.length === 0) {
      return await fetchYtCandidatesInnerTube(queryTerm, isIsrc);
    }
    return candidates;
  } catch (_) {
    return await fetchYtCandidatesInnerTube(queryTerm, isIsrc);
  }
}

const YT_IOS_STREAM_CACHE = new Map();
const YT_IOS_UA = 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)';
let ytIosEnvHealth = { ok: null, checkedAt: 0 }; // evita timeouts repetidos en hosting datacenter bloqueado

async function fetchYtIosAudioUrl(videoId) {
  if (!videoId || videoId.length !== 11) return null;
  const cached = YT_IOS_STREAM_CACHE.get(videoId);
  if (cached && (Date.now() - cached.ts < 75 * 60 * 1000)) {
    return cached.data;
  }
  const endpoints = [
    'https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false',
    'https://www.youtube.com/youtubei/v1/player?prettyPrint=false'
  ];
  let lastErrPayload = null;
  for (const ep of endpoints) {
    try {
      const res = await fetch(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': YT_IOS_UA },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'IOS',
              clientVersion: '20.10.4',
              deviceMake: 'Apple',
              deviceModel: 'iPhone16,2',
              osName: 'iPhone',
              osVersion: '18.3.2.22D82',
              hl: 'es',
              gl: 'CO'
            }
          },
          videoId
        }),
        signal: AbortSignal.timeout(2500)
      });
      if (!res.ok) {
        lastErrPayload = { ok: false, status: `HTTP_${res.status}`, reason: ep };
        continue;
      }
      const j = await res.json();
      const status = j?.playabilityStatus?.status;
      if (status !== 'OK') {
        lastErrPayload = { ok: false, status: status || 'ERR', reason: j?.playabilityStatus?.reason || '' };
        continue;
      }
      const adaptive = j?.streamingData?.adaptiveFormats || [];
      const audioFmts = adaptive.filter(f => (f.mimeType || '').includes('audio/') && f.url);
      const mp4Audio = audioFmts
        .filter(f => (f.mimeType || '').includes('audio/mp4'))
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      const chosen = mp4Audio[0] || audioFmts.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
      if (!chosen || !chosen.url) {
        lastErrPayload = { ok: false, status: 'NO_FORMATS', reason: '' };
        continue;
      }
      const payload = {
        ok: true,
        url: chosen.url,
        mimeType: (chosen.mimeType || 'audio/mp4').split(';')[0],
        itag: chosen.itag,
        bitrate: chosen.bitrate || 128000,
        contentLength: Number(chosen.contentLength || 0)
      };
      ytIosEnvHealth = { ok: true, checkedAt: Date.now() };
      YT_IOS_STREAM_CACHE.set(videoId, { data: payload, ts: Date.now() });
      return payload;
    } catch (err) {
      lastErrPayload = { ok: false, status: 'FETCH_ERR', reason: err.message };
    }
  }
  if (lastErrPayload && (lastErrPayload.status === 'FETCH_ERR' || lastErrPayload.status === 'LOGIN_REQUIRED')) {
    ytIosEnvHealth = { ok: false, checkedAt: Date.now() };
  }
  return lastErrPayload;
}

const RESOLVED_AUDIO_CACHE = new Map();
const EMBED_CHECK_CACHE = new Map();
const ALBUM_META_CACHE = new Map();
const SC_AUDIO_CACHE = new Map(); // cacheKey -> { data, ts }
const INFLIGHT_SC_MAP = new Map();
const INFLIGHT_FULLAUDIO_MAP = new Map();
const INFLIGHT_MOTION_MAP = new Map();
let scClientIdCache = { id: null, ts: 0 };

function setBoundedCache(map, key, val, maxSize = 450) {
  if (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, val);
}

async function getScClientId(forceRefresh = false) {
  if (!forceRefresh && scClientIdCache.id && (Date.now() - scClientIdCache.ts < 30 * 60 * 1000)) {
    return scClientIdCache.id;
  }
  try {
    const html = await fetch('https://soundcloud.com', {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(4000)
    }).then(r => r.text());
    const scriptUrls = [...html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js/g)].map(m => m[0]);
    for (const url of scriptUrls.slice(-5)) {
      const js = await fetch(url, { signal: AbortSignal.timeout(3000) }).then(r => r.text()).catch(() => '');
      const m = js.match(/client_id\s*[:=]\s*["']([a-zA-Z0-9]{20,40})["']/);
      if (m) {
        scClientIdCache = { id: m[1], ts: Date.now() };
        return m[1];
      }
    }
  } catch (_) {}
  return scClientIdCache.id;
}

// Pre-calentar clientId de SoundCloud al arrancar para respuesta <50ms desde el primer clic
setTimeout(() => { getScClientId().catch(() => {}); }, 800);

/**
 * Busca en SoundCloud ÚNICAMENTE un stream de estudio exacto (misma duración real, cero remixes/pitched/ediciones).
 * Permite reproducción nativa HTML5 <audio> (background móvil, pantalla apagada, auto-next y crossfade 10s reales).
 */
async function resolveOfficialSoundCloud(artist, title, durationParam = 0) {
  const cleanTitle = (title || '').replace(/\s*\(with .*?\)/gi, '').replace(/\s*\[.*?\]/g, '').trim();
  const mainArtist = (artist || '').split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i)[0].trim();
  if (!cleanTitle || !mainArtist) return null;

  let targetDur = Math.round(Number(durationParam) || 0);
  const cacheKey = `${normalizeStr(mainArtist)}:::${normalizeStr(cleanTitle)}:::${targetDur}`;
  const cached = SC_AUDIO_CACHE.get(cacheKey);
  if (cached && (Date.now() - cached.ts < 25 * 60 * 1000)) {
    return cached.data;
  }
  if (INFLIGHT_SC_MAP.has(cacheKey)) {
    return INFLIGHT_SC_MAP.get(cacheKey);
  }

  const work = (async () => {
  try {
    // Si no tenemos duración real (>30 s), consultar Deezer brevemente para exigir match al segundo
    if (!targetDur || targetDur <= 30) {
      const dzQ = encodeURIComponent(`track:"${cleanTitle.replace(/\([^)]*\)/g, '').trim()}" artist:"${mainArtist}"`);
      const dzRes = await fetch(`https://api.deezer.com/search?q=${dzQ}&limit=3`, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(2000)
      }).then(r => r.json()).catch(() => null);
      if (dzRes?.data?.[0]?.duration > 30) {
        targetDur = dzRes.data[0].duration;
      }
    }
    if (!targetDur || targetDur <= 30) {
      return null; // Jamás arriesgar audios sin duración oficial contrastada
    }

    let clientId = await getScClientId();
    if (!clientId) return null;

    const strippedParenTitle = cleanTitle.replace(/\([^)]*\)/g, '').trim();
    const rawSearchTokens = `${strippedParenTitle} ${mainArtist}`.split(/\s+/).filter(Boolean);
    const dedupTokens = [];
    const seenTok = new Set();
    for (const tok of rawSearchTokens) {
      const nt = normalizeStr(tok);
      if (!seenTok.has(nt)) { seenTok.add(nt); dedupTokens.push(tok); }
    }
    const searchQ = dedupTokens.join(' ');
    let scRes = await fetch(`https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(searchQ)}&client_id=${clientId}&limit=50`, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(3000)
    });
    if (scRes.status === 401 || scRes.status === 403) {
      clientId = await getScClientId(true);
      if (!clientId) return null;
      scRes = await fetch(`https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(searchQ)}&client_id=${clientId}&limit=50`, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(3000)
      });
    }
    if (!scRes.ok) return null;
    const scData = await scRes.json();

    const expLow = normalizeStr(cleanTitle);
    const expWords = expLow.replace(/\([^)]*\)/g, '').trim().split(/\s+/).filter(w => w.length >= 2 && !['ft', 'feat', 'el', 'la', 'de'].includes(w));
    const artistList = (artist || '').split(/\s*[x&,]\s*/i).map(normalizeStr).filter(Boolean);
    const priWords = (artistList[0] || normalizeStr(mainArtist)).split(/\s+/).filter(w => w.length >= 3);
      const badWords = ['slowed', 'reverb', 'mashup', 'megamix', 'mix', 'dj', 'drums', 'drum', 'cover', 'karaoke', 'instrumental', 'pista', 'acapella', 'acappella', 'sin voz', 'sin voces', 'no vocal', 'no vocals', 'vocal only', 'backing', 'base', 'demo', 'maqueta', '8d', 'sped', 'nightcore', 'remake', 'beat', 'beats', 'producer', 'bootleg', 'flip', 'edit', 'extended', 'intro', 'outro', 'acustico', 'acoustic', 'snippet', 'preview', 'teaser', 'tutorial', 'parodia', 'parody', 'tribute', 'pitch', 'pitched', 'live', 'en vivo', 'mp3_128k', 'free download', 'bass boosted', 'ai', 'type beat', 'estilo'];
    const strictMetaBadRe = /\b(instrumental|pista|karaoke|sin voz|sin voces|no vocals?|vocal only|acapella|acappella|type beat|backing track|bass boosted|slowed|reverb|mashup|nightcore|remake|parodia|parody|tribute|maqueta|cover)\b/i;

    let bestCandidate = null;
    let bestScore = -1;

    for (const c of (scData.collection || [])) {
      if (!c || c.policy === 'SNIP' || c.snipped) continue;
      const dur = Math.round((c.duration || 0) / 1000);
      if (Math.abs(dur - targetDur) > 6) continue;

      const tLow = normalizeStr(c.title || '');
      const descLow = normalizeStr(c.description || '');
      const tagsLow = normalizeStr(c.tag_list || '');
      const permaLow = normalizeStr(c.permalink_url || '');
      // Rechazar etiquetas tipo "(NO KAROL G)" o "(sin Bad Bunny)" salvo cuando esa frase pertenece al título
      let badExclusion = false;
      for (const m of tLow.matchAll(/\b(no|sin|without)\s+([a-z]{3,})/g)) {
        if (!expLow.includes(m[0])) { badExclusion = true; break; }
      }
      if (badExclusion) continue;

      if (badWords.some(bw => new RegExp(`\\b${bw}\\b`).test(tLow) && !expLow.includes(bw))) continue;
      if (strictMetaBadRe.test(`${descLow} ${tagsLow} ${permaLow}`) && !strictMetaBadRe.test(expLow)) continue;
      if (!expLow.includes('remix') && /\bremix\b/.test(tLow)) continue;
      if (!expWords.length || !expWords.every(w => tLow.includes(w))) continue;

      const userLow = normalizeStr(c.user?.username || '');
      const metaArtist = normalizeStr(c.publisher_metadata?.artist || '');
      const combined = `${tLow} ${userLow} ${metaArtist}`;
      if (priWords.length && !priWords.every(w => combined.includes(w))) continue;

      // Rechazar pistas cuyo publisher_metadata.artist no coincida con ningún artista real o sea un productor/beatmaker (ej: "Quintana The Producer")
      if (metaArtist && /\b(producer|beat|beats|karaoke|instrumental|type beat|dj|remix|cover|remake)\b/i.test(metaArtist) && !expLow.includes('remix')) continue;
      if (metaArtist) {
        const metaMatchesRealArtist = artistList.some(a => {
          const aw = a.split(/\s+/).filter(w => w.length >= 3);
          return aw.length > 0 && aw.every(w => metaArtist.includes(w));
        });
        if (!metaMatchesRealArtist) continue;
      }

      // Si la canción tiene varios artistas (ej: "Bryant Myers x Darell x Almighty x De La Ghetto"), exigir que estén presentes para no colar demos/pistas incompletas
      if (artistList.length >= 2) {
        const requiredArtists = artistList.slice(0, 4);
        const allArtistsPresent = requiredArtists.every(a => {
          const aw = a.split(/\s+/).filter(w => w.length >= 3);
          return !aw.length || aw.every(w => combined.includes(w));
        });
        if (!allArtistsPresent) continue;
      }

      // Rechazar subidas con número de pista al inicio (ej: "4 bby wow - karol g") salvo si el título oficial empieza por ese dígito
      const leadNumMatch = (c.title || '').trim().match(/^(\d{1,2})[\s.\-_]+/);
      if (leadNumMatch && !cleanTitle.trim().startsWith(leadNumMatch[1])) continue;

      const allowed = new Set([
        ...expLow.replace(/[^\w\s]/g, ' ').split(/\s+/),
        ...normalizeStr(artist || '').replace(/[^\w\s]/g, ' ').split(/\s+/),
        ...userLow.replace(/[^\w\s]/g, ' ').split(/\s+/),
        'ft', 'feat', 'x', 'y', 'con', 'the', 'la', 'el', 'de', 'del', 'official', 'audio', 'oficial', 'hd', 'hq', 'topic', 'remix'
      ]);
      const extraWords = tLow.replace(/[^\w\s]/g, ' ').split(/\s+/).filter(w => w.length >= 2 && !allowed.has(w) && !/^\d+$/.test(w));
      if (extraWords.length > 0) continue;

      const artistOnMeta = artistList.some(a => {
        const aw = a.split(/\s+/).filter(w => w.length >= 3);
        return aw.length > 0 && (aw.every(w => userLow.includes(w)) || aw.every(w => metaArtist.includes(w)));
      });
      const userCompact = userLow.replace(/[^a-z0-9]/g, '');
      const priCompact = normalizeStr(artistList[0] || mainArtist).replace(/[^a-z0-9]/g, '');
      const isOfficialUnverified = artistOnMeta && priCompact.length >= 3 && userCompact.includes(priCompact) && (c.playback_count || 0) >= 50000;
      if (!c.user?.verified && !isOfficialUnverified) continue;

      const transcodings = c.media?.transcodings || [];
      const hlsTc = transcodings.find(t => t.format?.protocol === 'hls' && (t.preset === 'aac_160k' || (t.format?.mime_type || '').includes('mp4'))) ||
                    transcodings.find(t => t.format?.protocol === 'hls');
      const progTc = transcodings.find(t => t.format?.protocol === 'progressive');
      if (!hlsTc && !progTc) continue;

      let scScore = 100 - Math.abs(dur - targetDur) * 20;
      if (hlsTc?.preset === 'aac_160k') scScore += 80;
      if (c.user?.verified) scScore += 100;
      if (artistOnMeta) scScore += 60;
      scScore += Math.min(50, Math.log10((c.playback_count || 1) + 1) * 7);

      if (scScore > bestScore) {
        bestScore = scScore;
        bestCandidate = { c, hlsTc, progTc, dur };
      }
    }

    if (!bestCandidate) {
      setBoundedCache(SC_AUDIO_CACHE, cacheKey, { data: null, ts: Date.now() }, 450);
      return null;
    }

    const [hlsJson, progJson] = await Promise.all([
      bestCandidate.hlsTc ? fetch(`${bestCandidate.hlsTc.url}?client_id=${clientId}`, { signal: AbortSignal.timeout(2500) }).then(r => r.json()).catch(() => null) : Promise.resolve(null),
      bestCandidate.progTc ? fetch(`${bestCandidate.progTc.url}?client_id=${clientId}`, { signal: AbortSignal.timeout(2500) }).then(r => r.json()).catch(() => null) : Promise.resolve(null)
    ]);

    const result = (hlsJson?.url || progJson?.url) ? {
      hlsUrl: hlsJson?.url || null,
      progUrl: progJson?.url || null,
      duration: bestCandidate.dur,
      uploader: bestCandidate.c.user?.username || mainArtist,
      title: bestCandidate.c.title || cleanTitle,
      verified: !!bestCandidate.c.user?.verified
    } : null;

    setBoundedCache(SC_AUDIO_CACHE, cacheKey, { data: result, ts: Date.now() }, 450);
    return result;
  } catch (_) {
    return null;
  }
  })();

  INFLIGHT_SC_MAP.set(cacheKey, work);
  try {
    return await work;
  } finally {
    INFLIGHT_SC_MAP.delete(cacheKey);
  }
}

async function isVideoEmbeddable(videoId) {
  if (!videoId) return false;
  if (EMBED_CHECK_CACHE.has(videoId)) return EMBED_CHECK_CACHE.get(videoId);
  try {
    const html = await fetch(`https://www.youtube.com/embed/${videoId}`, {
      headers: {
        'User-Agent': USER_AGENT,
        'Referer': 'https://vice-music.onrender.com/'
      },
      signal: AbortSignal.timeout(2500)
    }).then(r => r.text());
    const idx = html.indexOf('previewPlayabilityStatus');
    if (idx === -1) return null; // Página sin bloque de estado (consent/bloqueo temporal): no cachear como false
    const snip = html.slice(idx, idx + 280);
    const playable = /\\?"playableInEmbed\\?":\s*true/.test(snip);
    const badStatus = /\\?"status\\?":\s*\\?"(?:UNPLAYABLE|ERROR|LOGIN_REQUIRED)\\?"/.test(snip);
    const ok = playable && !badStatus;
    setBoundedCache(EMBED_CHECK_CACHE, videoId, ok, 600);
    return ok;
  } catch (_) {
    return null; // Error de red temporal: no asumir playable=true sobre videos ya confirmados
  }
}

async function resolveFullAudio(artist, title, durationParam = 0, isrcParam = '') {
  const cleanArtist = (artist || '').replace(/\s*[\(\[].*?[\)\]]/gi, '').trim();
  const cleanTitle = (title || '').replace(/\s*[\(\[].*?[\)\]]/gi, '').trim();
  const durNum = Math.round(Number(durationParam) || 0);
  const cacheKey = `${normalizeStr(cleanArtist)}:::${normalizeStr(cleanTitle)}:::${durNum}`;

  const resolutionResultCacheEntry = RESOLVED_AUDIO_CACHE.get(cacheKey);
  if (resolutionResultCacheEntry) {
    return resolutionResultCacheEntry;
  }
  if (INFLIGHT_FULLAUDIO_MAP.has(cacheKey)) {
    return INFLIGHT_FULLAUDIO_MAP.get(cacheKey);
  }
  const ytWork = (async () => {
  const userWantsLofi = /lofi|lo-fi|lo fi/i.test(`${title} ${artist}`);
  const userWantsEditionRemix = /\b(2k\d{2}|20th|anniversary|latin house|hard techno|techno|house mix|tech house|afro house|guaracha|dembow remix|extended mix|club mix|dj mix|bootleg|flip|mashup|sped up|speed up|nightcore|8d|bass boosted|reverb|rework|re-?recorded)\b/i.test(`${title} ${artist}`);
  const isRemixRequest = /remix|rmx/i.test(`${title} ${artist}`);
  const userWantsFemale = /female|mujer|femenin/i.test(`${title} ${artist}`);
  const userWantsLive = /en vivo|live|concierto|en directo/i.test(`${title} ${artist}`);

  // Extraer lista completa de artistas tanto del campo artist como de cualquier (feat. ...) en el título
  let allArtistNames = [];
  const fullRawArtist = getFullArtistCredits(artist, title);

  const extractedFromFeat = [];
  const featMatch = (title || '').match(/[\(\[]\s*(?:feat\.?|ft\.?|con)\s+([^\)\]]+)[\)\]]/i);
  if (featMatch && featMatch[1]) {
    const featTokens = featMatch[1].split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i);
    featTokens.forEach(t => {
      const name = t.trim();
      if (name.length >= 2) extractedFromFeat.push(name);
    });
  }

  const artistTokens = fullRawArtist.split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i);
  artistTokens.forEach(t => {
    const name = t.trim();
    if (name.length >= 2) allArtistNames.push(name);
  });
  extractedFromFeat.forEach(f => {
    if (!allArtistNames.some(a => a.toLowerCase() === f.toLowerCase())) {
      allArtistNames.push(f);
    }
  });

  // Guardar copia inmutable de los artistas originalmente solicitados
  const originalRequestedArtists = [...allArtistNames];

  const primaryArtist = allArtistNames[0] || cleanArtist;

  // Palabras clave obligatorias del título (normalizadas sin tildes ni acentos)
  const normCleanTitle = normalizeStr(cleanTitle);
  const rawTitleWords = normCleanTitle
    .replace(/[^\w\s]/gi, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 2);

  const stopWords = new Set(['con', 'del', 'las', 'los', 'por', 'que', 'una', 'uno', 'the', 'and', 'for', 'feat', 'ft']);
  const titleKeywords = rawTitleWords.filter(w => !stopWords.has(w));
  const effectiveTitleWords = titleKeywords.length > 0 ? titleKeywords : rawTitleWords;

  // Buscar ISRC/Colaboradores en Deezer EN PARALELO con las consultas base de YouTube (elimina 2-3.5s de espera secuencial en frío)
  let isrc = isrcParam;
  let resolvedArtist = cleanArtist;
  const hasRealDur = durationParam > 30;

  const baseYtQueries = [];
  const usedQueryNorms = new Set();
  const pushQuery = (targetArr, q, isIsrc = false) => {
    const cleaned = (q || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return;
    const key = normalizeStr(cleaned);
    if (usedQueryNorms.has(key)) return;
    usedQueryNorms.add(key);
    targetArr.push({ q: cleaned, isIsrc });
  };

  if (extractedFromFeat.length > 0) {
    pushQuery(baseYtQueries, `${cleanTitle} ${extractedFromFeat.slice(0, 3).join(' ')} audio`, false);
  } else if (allArtistNames.length > 1) {
    pushQuery(baseYtQueries, `${cleanTitle} ${allArtistNames.slice(0, 3).join(' ')} audio`, false);
  }
  if (userWantsLive) {
    pushQuery(baseYtQueries, `${primaryArtist} ${cleanTitle} Live`, false);
    pushQuery(baseYtQueries, `${primaryArtist} ${cleanTitle} en vivo`, false);
  }
  pushQuery(baseYtQueries, `${primaryArtist} ${cleanTitle} ${isRemixRequest ? 'Remix' : ''} Topic`, false);
  pushQuery(baseYtQueries, `${primaryArtist} ${cleanTitle} ${isRemixRequest ? 'Remix' : ''} audio oficial`, false);
  pushQuery(baseYtQueries, `${primaryArtist} ${cleanTitle} ${isRemixRequest ? 'Remix' : ''}`, false);

  const baseYtPromise = Promise.all(baseYtQueries.map(sq => fetchYtCandidates(sq.q, sq.isIsrc)));

  const metaPromise = (async () => {
    if (!isrc) {
      try {
        const dzQueries = [];
        if (extractedFromFeat.length > 0) {
          dzQueries.push(`${cleanTitle} ${extractedFromFeat.slice(0, 2).join(' ')}`);
        }
        dzQueries.push(`${primaryArtist} ${cleanTitle} ${isRemixRequest ? 'remix' : ''}`);
        if (!hasRealDur && cleanArtist !== primaryArtist) {
          dzQueries.push(`${cleanArtist} ${cleanTitle}`);
        }

        const dzResponses = await Promise.all(
          dzQueries.map(q =>
            fetch(`https://api.deezer.com/search?q=${encodeURIComponent(q.trim())}&limit=5`, {
              headers: { 'User-Agent': USER_AGENT },
              signal: AbortSignal.timeout(hasRealDur ? 1400 : 1800)
            }).then(r => r.json()).catch(() => null)
          )
        );

        for (const dzData of dzResponses) {
          if (!dzData || !dzData.data || !Array.isArray(dzData.data) || dzData.data.length === 0) continue;
          const priNorm = normalizeStr(primaryArtist);
          const bestDz = dzData.data.find(d => {
            const dTitle = normalizeStr(d.title || '');
            const dArtist = normalizeStr(d.artist?.name || '');

            if (effectiveTitleWords.length > 0) {
              const dWords = dTitle.replace(/[^\w\s]/gi, ' ').split(/\s+/).filter(w => w.length >= 2);
              const titleMatch = effectiveTitleWords.every(w => dWords.includes(w));
              if (!titleMatch) return false;
              const extraWords = dWords.filter(w => !effectiveTitleWords.includes(w) && !stopWords.has(w) && !/remix|rmx|versi|version|official|oficial/i.test(w));
              if (extraWords.length >= 2) return false;
            }

            if (originalRequestedArtists.length > 0) {
              const allReqMatch = originalRequestedArtists.every(reqArt => {
                const tokens = normalizeStr(reqArt).split(/\s+/).filter(w => w.length >= 3 && !ARTIST_STOP_WORDS.has(w));
                return tokens.length === 0 || tokens.some(t => matchesArtistToken(dArtist, t) || matchesArtistToken(dTitle, t));
              });
              if (!allReqMatch) return false;
            }

            const priTokensDz = priNorm.split(/\s+/).filter(w => w.length >= 3 && !ARTIST_STOP_WORDS.has(w));
            if (!dArtist.includes(priNorm) && !priNorm.includes(dArtist) && !(priTokensDz.length > 0 && priTokensDz.some(t => matchesArtistToken(dArtist, t)))) return false;
            if (!userWantsFemale && /female version|version femenina|versión femenina/i.test(dTitle)) return false;
            if (!userWantsEditionRemix && /\b(2k\d{2}|20th|anniversary|latin house|hard techno|techno mix|house mix|tech house|afro house|guaracha|extended mix|club mix|dj mix|bootleg|flip|mashup|sped up|speed up|nightcore|8d|bass boosted|reverb|rework|re-?recorded)\b/i.test(dTitle)) return false;
            if (isRemixRequest && !/remix|rmx/i.test(dTitle)) return false;
            return true;
          });

          if (bestDz && bestDz.id) {
            if ((!durationParam || durationParam <= 30) && bestDz.duration > 30) {
              durationParam = bestDz.duration;
            }
            try {
              const trkRes = await fetch(`https://api.deezer.com/track/${bestDz.id}`, {
                headers: { 'User-Agent': USER_AGENT },
                signal: AbortSignal.timeout(1500)
              });
              const trkData = await trkRes.json();
              if (trkData.contributors && Array.isArray(trkData.contributors) && trkData.contributors.length > 1) {
                const performingContributors = trkData.contributors.filter(c =>
                  !c.role || c.role.toLowerCase() === 'main' || c.role.toLowerCase() === 'featured'
                );
                const cNames = performingContributors.map(c => c.name).filter(Boolean);
                const allReqInContribs = originalRequestedArtists.every(reqArt => {
                  const tokens = normalizeStr(reqArt).split(/\s+/).filter(w => w.length >= 3 && !ARTIST_STOP_WORDS.has(w));
                  return tokens.length === 0 || cNames.some(cn => {
                    const cnNorm = normalizeStr(cn);
                    return tokens.some(t => cnNorm.includes(t));
                  });
                });

                if (allReqInContribs && cNames.length > 1) {
                  resolvedArtist = cNames.join(' x ');
                }
              }
              if (trkData.isrc) {
                isrc = trkData.isrc;
                break;
              }
            } catch (_) {}
            break;
          }
        }
      } catch (_) {}
    }

    // Si aún no detectamos colaboradores y no tenemos duración real, consultar iTunes brevemente
    if ((!durationParam || durationParam <= 30) && !resolvedArtist.includes('&') && !resolvedArtist.includes('x') && !resolvedArtist.includes('X') && !resolvedArtist.includes('feat') && !resolvedArtist.includes(',')) {
      try {
        const itRes = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(cleanArtist + ' ' + cleanTitle)}&entity=song&limit=5`, {
          headers: { 'User-Agent': USER_AGENT },
          signal: AbortSignal.timeout(1500)
        });
        const itData = await itRes.json();
        if (itData.results && Array.isArray(itData.results)) {
          const cleanPriNorm = normalizeStr(primaryArtist);
          const match = itData.results.find(r => {
            const rTitle = normalizeStr(r.trackName || '');
            if (!userWantsFemale && /female|femenin/i.test(rTitle)) return false;
            const rArtist = normalizeStr(r.artistName || '');
            const rPrimary = rArtist.split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i)[0].trim();
            return rArtist.includes(cleanPriNorm) || cleanPriNorm.includes(rPrimary);
          });
          if (match && match.artistName) {
            const itArtist = match.artistName;
            if (itArtist.includes('&') || itArtist.includes(',') || itArtist.includes('feat') || itArtist.includes('ft') || itArtist.includes('x') || itArtist.includes('X')) {
              resolvedArtist = itArtist;
            }
          }
        }
      } catch (_) {}
    }
  })();

  const [baseQueryResults] = await Promise.all([baseYtPromise, metaPromise]);
  resolvedArtist = getFullArtistCredits(resolvedArtist, title);

  // Actualizar allArtistNames con resolvedArtist para maximizar coincidencia en YouTube
  const resolvedTokens = resolvedArtist.split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i);
  resolvedTokens.forEach(t => {
    const name = t.trim();
    if (name.length >= 2 && !allArtistNames.some(a => a.toLowerCase() === name.toLowerCase())) {
      allArtistNames.push(name);
    }
  });
  const hasNewCollabs = allArtistNames.length > originalRequestedArtists.length;

  // Deduplicar candidatos base por videoId
  const seen = new Set();
  const uniqueCandidates = [];
  const addCandidates = (list) => {
    for (const c of list) {
      if (c && c.id && !seen.has(c.id)) {
        seen.add(c.id);
        uniqueCandidates.push(c);
      }
    }
  };
  addCandidates(baseQueryResults.flat());

  function score(c) {
    let s = 0;
    const t = normalizeStr(c.title);
    const ch = normalizeStr(c.channel);
    const combined = `${t} ${ch}`;
    
    // 1. DESCARTE ESTRICTO DE VERSIONES NO DESEADAS
    if (!userWantsFemale && /female version|version femenina|versión femenina|version mujer|versión mujer|cover femenino/i.test(t)) {
      return -9999;
    }
    if (t.includes('parodia') || t.includes('karaoke') || t.includes('instrumental') || t.includes('pista') || t.includes('sin voz') || t.includes('type beat') || t.includes('reaccion') || t.includes('reaction') || t.includes('tutorial') || t.includes('1 hour') || t.includes('1 hora') || t.includes('slowed') || t.includes('loop')) {
      return -9999;
    }
    if (!userWantsEditionRemix && /\b(2k\d{2}|20th|anniversary|latin house|hard techno|techno mix|house mix|tech house|afro house|guaracha|dembow remix|extended mix|club mix|dj mix|bootleg|flip|mashup|sped up|speed up|nightcore|8d|bass boosted|reverb|rework|re-?recorded)\b/i.test(t)) {
      return -9999;
    }
    if (BAD_CHANNELS.some(b => ch.includes(normalizeStr(b)))) return -9999;

    // Descartar versiones "En Vivo" / "Live" / "Concierto" si la pista original NO es en vivo
    if (!userWantsLive) {
      if (/en vivo|live at|concierto|en directo|live session|show en vivo|acustico|acústico|los carlos julios/i.test(t) || 
          /los carlos julios/i.test(ch) || 
          /\(live\)|\blive\b|\[live\]/i.test(c.title)) {
        return -9999; // DISQUALIFIED! Jamás poner concierto en vivo si la pista original de estudio no es en vivo
      }
    } else {
      if (/en vivo|live|concierto|en directo/i.test(t) || /\(live\)|\blive\b|\[live\]/i.test(c.title)) {
        s += 260; // Si la canción oficial ES en vivo, bonificación para capturar la interpretación oficial
      }
    }

    // Descartar versiones "Solo" o "Versión Original" sin invitados si la pista original es una colaboración o remix
    if ((allArtistNames.length > 1 || isRemixRequest) && 
        (t.includes('(solo)') || t.includes('version solo') || t.includes('versión solo') || 
         t.includes('original version/solo') || t.includes('original version / solo') || 
         t.includes('version original') || t.includes('versión original') || t.includes('(original)'))) {
      return -9999;
    }

    // 2. REQUISITO OBLIGATORIO DE TÍTULO (INQUEBRANTABLE)
    // El video DEBE coincidir con las palabras clave reales del título (impide que "Si No Te Veo" entre por "No Te Hagas")
    const coreTitleWords = effectiveTitleWords.filter(w => w.length >= 3);
    if (coreTitleWords.length > 0 && coreTitleWords.length <= 2) {
      if (!coreTitleWords.every(w => t.includes(w))) {
        return -9999;
      }
    }
    if (effectiveTitleWords.length <= 3) {
      if (!effectiveTitleWords.every(w => t.includes(w))) {
        return -9999;
      }
      s += 160;
    } else {
      const matchedWords = effectiveTitleWords.filter(w => t.includes(w));
      if (matchedWords.length < Math.ceil(effectiveTitleWords.length * 0.75)) {
        return -9999;
      }
      s += Math.round((matchedWords.length / effectiveTitleWords.length) * 160);
    }

    // Penalización severa por palabras ajenas importantes en el título que no formaban parte de la canción
    const candidateTitleWords = t.replace(/[^\w\s]/gi, ' ').split(/\s+/).filter(w => w.length >= 3);
    const extraForeignWords = candidateTitleWords.filter(w => 
      !effectiveTitleWords.includes(w) && 
      !stopWords.has(w) && 
      !ARTIST_STOP_WORDS.has(w) &&
      !allArtistNames.some(a => normalizeStr(a).includes(w)) &&
      !/remix|rmx|official|oficial|video|audio|lyrics|letra|videoclip|music|tema|hd|4k|track|topic/i.test(w)
    );
    if (extraForeignWords.length >= 2) {
      s -= 400; // Por ejemplo, "la loca" cuando la canción es sólo "no te hagas"
    }

    // 3. REQUISITO OBLIGATORIO DE ARTISTAS SOLICITADOS (INQUEBRANTABLE)
    // Todos los artistas que fueron originalmente solicitados DEBEN coincidir en el video (permite Køddy/Koddy/Kody con letras dobles y ø->o)
    if (originalRequestedArtists.length > 0) {
      for (const reqArt of originalRequestedArtists) {
        const reqTokens = normalizeStr(reqArt).split(/\s+/).filter(w => w.length >= 3 && !ARTIST_STOP_WORDS.has(w));
        if (reqTokens.length > 0) {
          const reqMatched = reqTokens.some(w => matchesArtistToken(combined, w));
          if (!reqMatched) {
            return -9999; // DISQUALIFIED! Falta un artista solicitado obligatoriamente (ej: Bad Bunny)
          }
        }
      }
    }

    // El video DEBE incluir al artista principal (con límite de palabra, descartando preposiciones como "de", "la")
    const primaryTokens = normalizeStr(primaryArtist)
      .split(/\s+/)
      .filter(w => w.length >= 3 && !ARTIST_STOP_WORDS.has(w));
    if (primaryTokens.length > 0) {
      const primaryMatched = primaryTokens.some(w => matchesArtistToken(combined, w));
      if (!primaryMatched) {
        return -9999; // DISQUALIFIED! Falta el artista principal (ej: Ryan Castro en lugar de Bryant Myers)
      }
    }

    if (allArtistNames.length > 0) {
      let matchedArtistsCount = 0;
      for (const aName of allArtistNames) {
        const aWords = normalizeStr(aName).split(/\s+/).filter(w => w.length >= 3 && !ARTIST_STOP_WORDS.has(w));
        if (aWords.length > 0 && aWords.some(w => matchesArtistToken(combined, w))) {
          matchedArtistsCount++;
        }
      }

      if (matchedArtistsCount === 0) {
        return -9999; // DISQUALIFIED! Ni los artistas coinciden -> JAMÁS se reproduce
      }

      // Si la canción original tiene 2 o más artistas (colaboración), descalificar si solo coincide 1 artista
      if (allArtistNames.length >= 2 && matchedArtistsCount < 2) {
        return -9999; // DISQUALIFIED! Falta la colaboración (ej: versión solista de Bryant Myers sin Darell/Almighty)
      }

      s += matchedArtistsCount * 130;
      if (matchedArtistsCount === allArtistNames.length) {
        s += 280; // Bonificación máxima si figuran TODOS los artistas
      }
    }
    
    // 4. Requisito Estricto de Remix vs Versión Original
    const isCandidateRemix = /remix|rmx/i.test(t);
    const isOfficialArtistChannel = allArtistNames.some(aName => ch.includes(normalizeStr(aName)));

    if (isRemixRequest) {
      if (isCandidateRemix || combined.includes('remix') || combined.includes('rmx') || isOfficialArtistChannel) {
        s += 200;
      } else {
        s -= 450; // Penalización severa si el usuario pidió Remix pero el video es la versión sin invitados
      }
    } else {
      if (isCandidateRemix && !cleanTitle.includes('remix')) {
        s -= 250; // Si no era remix, evitar versiones remix
      }
    }
    
    // 5. Comparación Exacta de Duración con el Preview Oficial de Deezer/iTunes (180s = 3:00 real!)
    if (durationParam > 30 && c.durSec > 0) {
      const diff = Math.abs(c.durSec - durationParam);
      if (diff > 22) {
        return -9999; // DISQUALIFIED! Más de 22s de diferencia con el preview oficial no es la misma versión
      }
      if (diff <= 3) s += 450;
      else if (diff <= 7) s += 250;
      else if (diff <= 12) s += 60;
      else if (diff <= 16) s -= 150;
      else s -= 450;
    } else if (c.durSec >= 290 && c.durSec <= 325 && durationParam <= 30) {
      s += 350; // Gran bonificación si dura alrededor de 5 minutos (duración estándar de Ojalá 5:05)
    }
    
    // Descarte absoluto de covers, homenajes, lofi o imitadores
    if (/cover|homenaje|karaoke|imitador|instrumental|\bpista\b|sin voz|no vocal|type beat|acapella/i.test(t) || (!userWantsLofi && /\blofi\b|\blo-fi\b|\blo fi\b/i.test(t))) {
      return -9999;
    }

    // 6. Jerarquía Estricta: 1° Audio Oficial / Topic > 2° Letra/Lyrics > 3° Video Oficial con diálogos/skits
    const isPureAudio = /cancion oficial|official audio|audio oficial|\(audio\)|\[audio\]|visualizer/i.test(t);
    const isLyric = /lyric|letra|lyrics/i.test(t);
    const isMusicVideo = /video oficial|official video|music video|\(oficial\)/i.test(t) && !/audio/i.test(t);

    if (isPureAudio) {
      s += 650; // Bonificación prioritaria para pistas de puro audio de estudio comercial
    } else if (isLyric) {
      s += 500; // Letras y lyric videos contienen el master de estudio limpio sin skits
    } else if (isMusicVideo) {
      s -= 250; // Penalización severa a video oficial con skits de diálogo, disparos y compresión
    }
    
    // Bonificación MASIVA solo para Topic / VEVO / Artista REAL (evita Topics impostores como "Matheo Alba - Topic" subiendo "La Plena (W Sound 05)")
    const isAnyTopic = c.isTopic || ch.endsWith(' - topic') || ch.includes('topic');
    const topicArtistPart = ch.replace(/\s*-\s*topic$/i, '').replace(/\btopic\b/gi, '').trim();
    const isMatchingTopic = isAnyTopic && (
      !topicArtistPart ||
      topicArtistPart.includes('various artists') ||
      allArtistNames.some(aName => {
        const an = normalizeStr(aName);
        return an.length >= 2 && (topicArtistPart.includes(an) || an.includes(topicArtistPart));
      })
    );
    if (isMatchingTopic) {
      s += 850; // Topic del artista real: master de estudio idéntico al preview
    } else if (isAnyTopic) {
      s -= 900; // Topic ajeno/cover (no coincide con ninguno de los artistas)
    } else if (ch.includes('vevo')) {
      s += 320; // Canal oficial VEVO discográfico con audio nítido garantizado
    } else if (isOfficialArtistChannel) {
      s += 240; // Canal oficial del artista
    }

    if (c.fromIsrc) {
      s += 550; // Coincidencia exacta por código ISRC discográfico del preview oficial
    }
    if (c.hasAudioBadge || /provided to youtube/i.test(combined)) {
      s += 200;
    }
    if (c.isVerified) s += 80;
    
    return s;
  }

  const rankCandidates = (list) => list
    .filter(c => c.durSec === 0 || (c.durSec >= 60 && c.durSec <= 700))
    .map(c => ({ ...c, score: score(c) }))
    .filter(c => c.score > -1000)
    .sort((a, b) => b.score - a.score);

  let scored = rankCandidates(uniqueCandidates);

  // Segunda oleada dirigida SOLO si wave 1 no entregó ya un master oficial/artista con todos los colaboradores y duración exacta
  const top1 = scored[0] || null;
  const top1Ch = top1 ? normalizeStr(top1.channel) : '';
  const top1AllArtists = top1 ? allArtistNames.every(aName => {
    const aWords = normalizeStr(aName).split(/\s+/).filter(w => w.length >= 3 && !ARTIST_STOP_WORDS.has(w));
    return aWords.length === 0 || aWords.some(w => new RegExp('\\b' + w + '\\b', 'i').test(normalizeStr(`${top1.title} ${top1.channel}`)));
  }) : false;
  const top1DurExact = top1 && (durationParam <= 30 || (top1.durSec > 0 && Math.abs(top1.durSec - durationParam) <= 4));
  const top1Official = top1 && (top1Ch.includes('vevo') || (top1.isTopic && top1.score >= 1500) || allArtistNames.some(aName => top1Ch.includes(normalizeStr(aName))));
  const hasWave1Lock = Boolean(top1 && top1AllArtists && top1DurExact && top1Official && top1.score >= 1400);

  const extraYtQueries = [];
  if (!hasWave1Lock) {
    if (hasNewCollabs) {
      const cleanCollabs = allArtistNames.slice(1).filter(a => !ARTIST_STOP_WORDS.has(normalizeStr(a))).join(' ');
      if (cleanCollabs) {
        pushQuery(extraYtQueries, `${primaryArtist} ${cleanCollabs} ${cleanTitle} audio oficial`, false);
      }
      if (extractedFromFeat.length === 0) {
        pushQuery(extraYtQueries, `${cleanTitle} ${allArtistNames.slice(0, 3).join(' ')} audio`, false);
      }
    }
    if (uniqueCandidates.length === 0 || scored.length === 0 || scored[0].score < 1200 || hasNewCollabs) {
      if (isrc) pushQuery(extraYtQueries, isrc, true);
      pushQuery(extraYtQueries, `${cleanArtist} ${cleanTitle} ${isRemixRequest ? 'Remix' : ''} lyric video letra`, false);
    }
  }
  if (extraYtQueries.length > 0) {
    const extraResults = await Promise.all(extraYtQueries.map(sq => fetchYtCandidates(sq.q, sq.isIsrc)));
    addCandidates(extraResults.flat());
    scored = rankCandidates(uniqueCandidates);
  }
  // Rescate anti-404 ante respuesta vacía transitoria de YouTube HTML en cloud IP
  if (uniqueCandidates.length === 0) {
    const rescueCandidates = await fetchYtCandidatesInnerTube(`${primaryArtist} ${cleanTitle}`, false);
    addCandidates(rescueCandidates);
    scored = rankCandidates(uniqueCandidates);
  }

  let selected = scored[0] || null;
  let alternatives = scored.slice(1, 6).map(c => c.id);

  // Rescate inteligente si ningún candidato cumplió el 100% de los colaboradores solicitados (ej: Bad Bunny x Noriel - No Te Hagas)
  let fallbackScored = [];
  if (!selected) {
    fallbackScored = uniqueCandidates
      .filter(c => c.durSec === 0 || (c.durSec >= 60 && c.durSec <= 700))
      .map(c => {
        let s = 0;
        const t = normalizeStr(c.title);
        const ch = normalizeStr(c.channel);
        const combined = `${t} ${ch}`;

        if (BAD_CHANNELS.some(b => ch.includes(normalizeStr(b)))) return { ...c, score: -9999 };
        if (/cover|homenaje|karaoke|instrumental|\bpista\b|sin voz|no vocal|type beat|parodia|slowed|1 hour|1 hora|reaction/i.test(t) || (!userWantsLofi && /\blofi\b|\blo-fi\b|\blo fi\b/i.test(t))) return { ...c, score: -9999 };
        if (!userWantsEditionRemix && /\b(2k\d{2}|20th|anniversary|latin house|hard techno|techno mix|house mix|tech house|afro house|guaracha|dembow remix|extended mix|club mix|dj mix|bootleg|flip|mashup|sped up|speed up|nightcore|8d|bass boosted|reverb|rework|re-?recorded)\b/i.test(t)) return { ...c, score: -9999 };
        if (durationParam > 30 && c.durSec > 0 && Math.abs(c.durSec - durationParam) > 22) {
          return { ...c, score: -9999 };
        }
        
        // El título DEBE coincidir con las palabras clave solicitadas
        if (effectiveTitleWords.length > 0 && !effectiveTitleWords.every(w => t.includes(w))) {
          return { ...c, score: -9999 };
        }

        // Si se solicitó a Bad Bunny, es OBLIGATORIO que el video contenga a Bad Bunny
        const hasBadBunny = originalRequestedArtists.some(a => /bad\s*bunny/i.test(a));
        if (hasBadBunny) {
          if (!combined.includes('bad') || !combined.includes('bunny')) {
            return { ...c, score: -9999 }; // DISQUALIFIED! Falta Bad Bunny
          }
          s += 500;
        } else {
          // Requiere al menos el artista principal (permite letras dobles y ø->o)
          const priTokens = normalizeStr(primaryArtist).split(/\s+/).filter(w => w.length >= 3 && !ARTIST_STOP_WORDS.has(w));
          if (priTokens.length > 0 && !priTokens.some(w => matchesArtistToken(combined, w))) {
            return { ...c, score: -9999 };
          }
          s += 300;
        }

        // Penalizar canciones con títulos extraños que agregan palabras no pedidas (ej: "No Te Hagas La Loca" cuando pidieron "No Te Hagas")
        const candidateTitleWords = t.replace(/[^\w\s]/gi, ' ').split(/\s+/).filter(w => w.length >= 3);
        const extraForeignWords = candidateTitleWords.filter(w => 
          !effectiveTitleWords.includes(w) && 
          !stopWords.has(w) && 
          !ARTIST_STOP_WORDS.has(w) &&
          !allArtistNames.some(a => normalizeStr(a).includes(w)) &&
          !/remix|rmx|official|oficial|video|audio|lyrics|letra|videoclip|music|tema|hd|4k|track|topic/i.test(w)
        );
        if (extraForeignWords.length >= 2) s -= 400;

        if (ch.includes('vevo')) s += 300;
        if (/audio oficial|audio/i.test(t)) s += 200;
        if (/video oficial|official video/i.test(t)) s += 100;
        return { ...c, score: s };
      })
      .filter(c => c.score > 0)
      .sort((a, b) => b.score - a.score);

    if (fallbackScored.length > 0) {
      selected = fallbackScored[0];
      alternatives = fallbackScored.slice(1, 6).map(c => c.id);
      console.log(`[FullAudio Rescue] Rescatada pista auténtica para "${title}": [${selected.id}] "${selected.title}"`);
    }
  }

  // Filtrar en paralelo top 6 primero (0ms extra en canciones normales); expandir 6->16->28 solo si todos los top están bloqueados (ej: LatinAutor)
  const rankedList = (scored.length > 0 ? scored : fallbackScored).slice(0, 28);
  if (selected && !rankedList.some(c => c.id === selected.id)) {
    rankedList.unshift(selected);
  }
  if (rankedList.length > 0) {
    try {
      const slices = [
        rankedList.slice(0, 6),
        rankedList.slice(6, 16),
        rankedList.slice(16, 28)
      ];
      let embedResults = [];
      let confirmedPlayable = [];
      for (const batch of slices) {
        if (batch.length === 0) break;
        const batchRes = await Promise.all(
          batch.map(async (c) => ({ c, ok: await isVideoEmbeddable(c.id) }))
        );
        embedResults = embedResults.concat(batchRes);
        confirmedPlayable = embedResults.filter(r => r.ok === true).map(r => r.c);
        if (confirmedPlayable.length > 0) break;
      }
      if (confirmedPlayable.length > 0) {
        selected = confirmedPlayable[0];
        alternatives = confirmedPlayable.slice(1, 6).map(c => c.id);
      } else {
        const unknownPlayable = embedResults.filter(r => r.ok !== false).map(r => r.c);
        if (unknownPlayable.length > 0) {
          selected = unknownPlayable[0];
          alternatives = unknownPlayable.slice(1, 6).map(c => c.id);
        }
      }
    } catch (_) {}
  }

  const resolutionResult = { selected, alternatives, scored, resolvedArtist };
  if (selected && selected.id) {
    setBoundedCache(RESOLVED_AUDIO_CACHE, cacheKey, resolutionResult, 450);
  }
  return resolutionResult;
  })();
  INFLIGHT_FULLAUDIO_MAP.set(cacheKey, ytWork);
  try {
    return await ytWork;
  } finally {
    INFLIGHT_FULLAUDIO_MAP.delete(cacheKey);
  }
}

async function getAudioStreamForVideo(videoId, altIds = []) {
  const candidateIds = [videoId, ...(altIds || [])].filter((id, idx, arr) => id && id.length === 11 && arr.indexOf(id) === idx);
  const ytRecentlyBlocked = ytIosEnvHealth.ok === false && (Date.now() - ytIosEnvHealth.checkedAt < 10 * 60 * 1000);
  // Si el servidor ya sabe que su IP recibe bloqueo anti-bot, evitar colgar 20s probando 5 alternativas idénticas
  const maxIdsToTry = ytRecentlyBlocked ? candidateIds.slice(0, 1) : candidateIds;
  let lastError = null;

  for (const vId of maxIdsToTry) {
    // 1. Motor Primario: YTDL nativo multi-cliente (funciona en redes no bloqueadas / self-hosted)
    try {
      console.log(`[Audio Engine] Usando motor YTDL nativo multi-cliente para [${vId}]...`);
      const stream = ytdlInstance.download(vId, {
        filter: { hasAudio: true, hasVideo: false },
        quality: 'highestaudio'
      });

      await new Promise((resolve, reject) => {
        let settled = false;
        const onData = () => {
          if (!settled) {
            settled = true;
            stream.removeListener('error', onError);
            resolve();
          }
        };
        const onError = (err) => {
          if (!settled) {
            settled = true;
            stream.removeListener('data', onData);
            stream.removeListener('readable', onData);
            reject(err);
          }
        };
        stream.once('data', onData);
        stream.once('readable', onData);
        stream.once('error', onError);
        setTimeout(() => {
          if (!settled) { settled = true; resolve(); }
        }, 1200);
      });

      ytIosEnvHealth.ok = true;
      ytIosEnvHealth.checkedAt = Date.now();
      console.log(`[Audio Engine] Flujo YTDL nativo validado con éxito para [${vId}]`);
      return stream;
    } catch (yErr) {
      console.warn(`[Audio Engine] YTDL nativo falló para [${vId}]:`, yErr.message);
      if (/confirm you.re not a bot|LOGIN_REQUIRED|Sign in/i.test(String(yErr?.message || ''))) {
        ytIosEnvHealth.ok = false;
        ytIosEnvHealth.checkedAt = Date.now();
        lastError = yErr;
        break;
      }
      lastError = yErr;
    }

    // 2. Fallback a instancias Invidious (solo si están activas y sin bloqueo reciente)
    if (!ytRecentlyBlocked) {
      for (const inst of INVIDIOUS_INSTANCES) {
        try {
          const vRes = await fetch(`${inst}/api/v1/videos/${vId}?local=true`, {
            headers: { 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(2200)
          });
          if (!vRes.ok) continue;
          const vData = await vRes.json();
          const audioFormats = (vData.adaptiveFormats || []).filter(f =>
            (f.type && f.type.includes('audio')) ||
            (f.mimeType && f.mimeType.includes('audio')) ||
            ['251', '140', '250', '249'].includes(String(f.itag))
          );
          audioFormats.sort((a, b) => Number(b.bitrate || b.audioBitrate || 0) - Number(a.bitrate || a.audioBitrate || 0));
          const format = audioFormats[0];
          if (format && format.url) {
            const streamUrl = format.url.startsWith('http') && !format.url.includes(new URL(inst).hostname)
              ? `${inst}${new URL(format.url).pathname}${new URL(format.url).search}`
              : format.url;
            const aRes = await fetch(streamUrl, {
              headers: { 'User-Agent': USER_AGENT },
              signal: AbortSignal.timeout(180000)
            });
            if (aRes.ok && aRes.body) {
              console.log(`[Audio Engine] Flujo obtenido vía ${inst} para [${vId}] (itag ${format.itag})`);
              return Readable.fromWeb(aRes.body);
            }
          }
        } catch (e) {
          console.warn(`[Audio Engine] Intento con ${inst} para [${vId}] falló:`, e.message);
        }
      }
    }

    // 3. Fallback a API savenow.to solo si el usuario configuró SAVENOW_API_KEY en Render
    if (process.env.SAVENOW_API_KEY) {
      try {
        console.log(`[Audio Engine] Probando API savenow configurada para [${vId}]...`);
        const directUrl = await getFullSongMp3Url(vId);
        if (directUrl) {
          const dRes = await fetch(directUrl, {
            headers: { 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(60000)
          });
          if (dRes.ok && dRes.body) {
            console.log(`[Audio Engine] Flujo obtenido vía savenow API para [${vId}]`);
            return Readable.fromWeb(dRes.body);
          }
        }
      } catch (sErr) {
        console.warn(`[Audio Engine] savenow API falló para [${vId}]:`, sErr.message);
      }
    }
  }

  throw lastError || new Error(`No se pudo obtener el audio para ninguno de los videos probados: ${candidateIds.join(', ')}`);
}

async function tryCustomAudioApi({ artist, title, videoId, duration }) {
  const endpoint = (process.env.AUDIO_API_URL || '').trim();
  if (!endpoint) return null;
  try {
    const sep = endpoint.includes('?') ? '&' : '?';
    const url = `${endpoint}${sep}artist=${encodeURIComponent(artist || '')}&title=${encodeURIComponent(title || '')}&videoId=${encodeURIComponent(videoId || '')}&duration=${encodeURIComponent(duration || 0)}`;
    const headers = { 'User-Agent': USER_AGENT };
    if (process.env.AUDIO_API_KEY) headers['Authorization'] = `Bearer ${process.env.AUDIO_API_KEY}`;
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(12000) });
    if (!r.ok || !r.body) return null;
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('audio/') || ct.includes('octet-stream')) {
      return Readable.fromWeb(r.body);
    }
    const data = await r.json().catch(() => null);
    const directUrl = data?.url || data?.downloadUrl || data?.streamUrl || null;
    if (directUrl && /^https?:\/\//i.test(directUrl)) {
      const dr = await fetch(directUrl, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(60000) });
      if (dr.ok && dr.body) return Readable.fromWeb(dr.body);
    }
  } catch (err) {
    console.warn('[Custom AUDIO_API_URL] Falló:', err.message);
  }
  return null;
}

async function getFullSongMp3Url(videoId) {
  if (audioUrlCache.has(videoId)) {
    return audioUrlCache.get(videoId);
  }
  const apiKey = (process.env.SAVENOW_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('SAVENOW_API_KEY no configurada');
  }

  const startRes = await fetch(`https://p.savenow.to/ajax/download.php?format=mp3&apikey=${encodeURIComponent(apiKey)}&url=https://www.youtube.com/watch?v=${videoId}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(12000)
  });
  const startData = await startRes.json();
  if (!startData.success || !startData.progress_url) {
    throw new Error(startData.error || 'Servidor de audio ocupado');
  }

  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 800));
    const progRes = await fetch(startData.progress_url, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(8000)
    });
    const progData = await progRes.json();
    if (progData.download_url && progData.download_url.includes('savenow.to') && !progData.download_url.includes('affadaffa')) {
      let finalUrl = progData.download_url;
      if (finalUrl.startsWith('http://')) finalUrl = finalUrl.replace('http://', 'https://');
      audioUrlCache.set(videoId, finalUrl);
      return finalUrl;
    }
  }
  throw new Error('Tiempo de espera agotado al preparar audio');
}

// Prevenir caídas del servidor ante errores imprevistos
process.on('uncaughtException', (err) => {
  console.error('🛡️ [Uncaught Exception Evitada]:', err.message);
});
process.on('unhandledRejection', (reason) => {
  console.error('🛡️ [Unhandled Rejection Evitada]:', reason);
});

// Forzar resolución IPv4 primero para evitar timeouts con Deezer, Apple Music y YouTube
dns.setDefaultResultOrder('ipv4first');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

// ==========================================
// MOTOR 1: DEEZER API (Catálogo Latino & Urbano Completo)
// ==========================================

async function fetchDeezer(endpoint) {
  try {
    const res = await fetch(`https://api.deezer.com${endpoint}`, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.warn(`[Deezer] Falló ${endpoint}:`, err.message);
    return null;
  }
}

async function searchAlbumsDeezer(q) {
  const data = await fetchDeezer(`/search/album?q=${encodeURIComponent(q)}&limit=15`);
  if (!data || !Array.isArray(data.data)) return [];

  return data.data.map(a => ({
    id: `deezer_${a.id}`,
    deezerId: a.id,
    title: a.title,
    artist: a.artist ? a.artist.name : 'Artista',
    coverXl: a.cover_xl || a.cover_big || a.cover_medium,
    nbTracks: a.nb_tracks || '—',
    releaseDate: 'Oficial',
    link: a.link || `https://www.deezer.com/album/${a.id}`,
    lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(a.link || `https://www.deezer.com/album/${a.id}`)}`,
    source: 'deezer'
  }));
}

async function searchTracksDeezer(q) {
  const data = await fetchDeezer(`/search?q=${encodeURIComponent(q)}&limit=25`);
  if (!data || !Array.isArray(data.data)) return [];

  return data.data.map(t => ({
    id: `deezer_${t.id}`,
    deezerId: t.id,
    title: t.title,
    artist: getFullArtistCredits(t.artist ? t.artist.name : 'Artista', t.title),
    album: t.album ? t.album.title : 'Álbum',
    albumId: t.album ? `deezer_${t.album.id}` : null,
    deezerAlbumId: t.album ? t.album.id : null,
    coverXl: t.album ? (t.album.cover_xl || t.album.cover_big) : (t.artist ? t.artist.picture_xl : ''),
    duration: t.duration || 0,
    preview: t.preview || null,
    link: t.link || `https://www.deezer.com/track/${t.id}`,
    lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(t.link || `https://www.deezer.com/track/${t.id}`)}`,
    source: 'deezer'
  }));
}

const COUNTRY_CHARTS = {
  CO: { code: 'CO', name: 'COLOMBIA', flag: '🇨🇴', playlistId: 1116188451, chartId: 73, itunes: 'co' },
  MX: { code: 'MX', name: 'MÉXICO', flag: '🇲🇽', playlistId: 1111142361, chartId: 49, itunes: 'mx' },
  US: { code: 'US', name: 'ESTADOS UNIDOS', flag: '🇺🇸', playlistId: 1313621735, chartId: 12, itunes: 'us' },
  ES: { code: 'ES', name: 'ESPAÑA', flag: '🇪🇸', playlistId: 1116190041, chartId: 39, itunes: 'es' },
  AR: { code: 'AR', name: 'ARGENTINA', flag: '🇦🇷', playlistId: 1279119721, chartId: 1, itunes: 'ar' },
  PE: { code: 'PE', name: 'PERÚ', flag: '🇵🇪', playlistId: 1362518525, chartId: 152, itunes: 'pe' },
  CL: { code: 'CL', name: 'CHILE', flag: '🇨🇱', playlistId: 1279119121, chartId: 27, itunes: 'cl' },
  BR: { code: 'BR', name: 'BRASIL', flag: '🇧🇷', playlistId: 1111141961, chartId: 16, itunes: 'br' },
  EC: { code: 'EC', name: 'ECUADOR', flag: '🇪🇨', playlistId: 1116188451, chartId: 0, itunes: 'ec' },
  PA: { code: 'PA', name: 'PANAMÁ', flag: '🇵🇦', playlistId: 1116188451, chartId: 0, itunes: 'pa' },
  DO: { code: 'DO', name: 'REPÚBLICA DOMINICANA', flag: '🇩🇴', playlistId: 1116188451, chartId: 0, itunes: 'do' },
  GLOBAL: { code: 'GLOBAL', name: 'TU PAÍS', flag: '🌎', playlistId: 3155776842, chartId: 0, itunes: 'us' }
};

const IP_COUNTRY_CACHE = new Map();
const homeChartCache = new Map(); // countryCode -> { data, ts }

function isBrokenArtistImg(url) {
  if (!url || typeof url !== 'string') return true;
  if (!url.startsWith('http')) return true;
  if (url.includes('/artist//') || url.includes('/cover//')) return true;
  if (url.includes('23fc8c0353fa282b7db5b6a71eec8bce') || url.includes('88eb26f3fc30dfed7059d709876bcff2') || url.includes('d41d8cd98f00b204e9800998ecf8427e')) return true;
  if (url.includes('placeholder.com')) return true;
  return false;
}

const KNOWN_ARTIST_PICTURES = {
  'ryan castro': 'https://cdn-images.dzcdn.net/images/artist/85e4705e8cab0354605581abd89c703d/500x500-000000-80-0-0.jpg',
  'karol g': 'https://cdn-images.dzcdn.net/images/artist/5b0aab23f8d2856951a92f3a9faf70e3/500x500-000000-80-0-0.jpg',
  'feid': 'https://cdn-images.dzcdn.net/images/artist/e629c93e03b3c225d8d52a42bae71537/500x500-000000-80-0-0.jpg',
  'bad bunny': 'https://cdn-images.dzcdn.net/images/artist/044a3f315b041864887a8dd8709e6926/500x500-000000-80-0-0.jpg',
  'diomedes diaz': 'https://cdn-images.dzcdn.net/images/artist/fd9922415127264b9708992d5b0908a4/500x500-000000-80-0-0.jpg',
  'silvestre dangond': 'https://cdn-images.dzcdn.net/images/artist/615aa8dceb24854b2cfdbe6339067242/500x500-000000-80-0-0.jpg',
  'beele': 'https://cdn-images.dzcdn.net/images/artist/517e60ed50f56034769b7e845a71e35c/500x500-000000-80-0-0.jpg',
  'shakira': 'https://cdn-images.dzcdn.net/images/artist/69c569506a8ff6ab0edfecbd1adf94b0/500x500-000000-80-0-0.jpg',
  'j balvin': 'https://cdn-images.dzcdn.net/images/artist/325eaa46bc25052d0e3d549d60cc8225/500x500-000000-80-0-0.jpg',
  'blessd': 'https://cdn-images.dzcdn.net/images/artist/69b88c2b62f4380bce18095beb96527c/500x500-000000-80-0-0.jpg',
  'maluma': 'https://cdn-images.dzcdn.net/images/artist/69defce1be19bb2abf80cb7b1d936cdc/500x500-000000-80-0-0.jpg',
  'don omar': 'https://cdn-images.dzcdn.net/images/artist/3edb52cebe741e547363a093e26d4655/500x500-000000-80-0-0.jpg'
};

async function isBlankDeezerAvatar(url) {
  if (isBrokenArtistImg(url)) return true;
  if (!url.includes('dzcdn.net/images/artist/')) return false;
  try {
    const h = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(1200) });
    if (!h.ok) return true;
    const len = Number(h.headers.get('content-length') || 0);
    if (len > 0 && len <= 10500) return true;
  } catch (_) {}
  return false;
}

async function ensureValidArtistPictures(artistsList) {
  if (!Array.isArray(artistsList)) return [];
  return Promise.all(artistsList.map(async (a) => {
    if (!a || !a.name) return a;
    const normName = normalizeStr(a.name);
    if (normName === 'blessd' && (a.id === 89617302 || isBrokenArtistImg(a.picture))) {
      a.id = 106632;
      a.picture = KNOWN_ARTIST_PICTURES.blessd;
      return a;
    }
    if (normName === 'maluma' && (a.id === 1471894 || isBrokenArtistImg(a.picture))) {
      a.id = 1424602;
      a.picture = KNOWN_ARTIST_PICTURES.maluma;
      return a;
    }
    if (!(await isBlankDeezerAvatar(a.picture))) return a;
    if (KNOWN_ARTIST_PICTURES[normName]) {
      a.picture = KNOWN_ARTIST_PICTURES[normName];
      return a;
    }
    try {
      const sRes = await fetchDeezer(`/search/artist?q=${encodeURIComponent(a.name)}&limit=5`);
      const candidates = (sRes && Array.isArray(sRes.data) ? sRes.data : [])
        .filter(c => normalizeStr(c.name) === normName && !isBrokenArtistImg(c.picture_xl || c.picture_big || c.picture_medium))
        .sort((x, y) => (y.nb_fan || 0) - (x.nb_fan || 0));
      for (const cand of candidates) {
        const candPic = cand.picture_big || cand.picture_xl || cand.picture_medium;
        if (!(await isBlankDeezerAvatar(candPic))) {
          a.id = cand.id;
          a.picture = candPic;
          return a;
        }
      }
      const trRes = await fetchDeezer(`/search?q=${encodeURIComponent(a.name)}&limit=3`);
      const trHit = (trRes && Array.isArray(trRes.data) ? trRes.data : []).find(t => t.album && !isBrokenArtistImg(t.album.cover_xl || t.album.cover_big));
      if (trHit) {
        a.picture = trHit.album.cover_big || trHit.album.cover_xl;
      }
    } catch (_) {}
    return a;
  }));
}

async function detectClientCountry(req, explicitCode = '') {
  const cleanExp = (explicitCode || '').trim().toUpperCase();
  if (cleanExp && COUNTRY_CHARTS[cleanExp]) return cleanExp;

  const headerCountry = (req.headers['cf-ipcountry'] || req.headers['x-country-code'] || req.headers['x-vercel-ip-country'] || '').toString().trim().toUpperCase();
  if (headerCountry && COUNTRY_CHARTS[headerCountry]) return headerCountry;

  const xff = (req.headers['x-forwarded-for'] || '').toString().split(',')[0].trim();
  const rawIp = xff || req.socket?.remoteAddress || '';
  const ip = rawIp.replace(/^::ffff:/, '').trim();
  if (ip && !/^(127\.|10\.|192\.168\.|::1|localhost)/.test(ip)) {
    const cached = IP_COUNTRY_CACHE.get(ip);
    if (cached && (Date.now() - cached.ts < 6 * 3600 * 1000)) {
      return cached.code;
    }
    try {
      const geoRes = await fetch(`https://api.country.is/${encodeURIComponent(ip)}`, { signal: AbortSignal.timeout(950) });
      if (geoRes.ok) {
        const geo = await geoRes.json();
        const cc = (geo?.country || '').toUpperCase();
        if (cc) {
          const mapped = COUNTRY_CHARTS[cc] ? cc : 'CO';
          IP_COUNTRY_CACHE.set(ip, { code: mapped, ts: Date.now() });
          return mapped;
        }
      }
    } catch (_) {}
  }

  const lang = (req.headers['accept-language'] || '').toLowerCase();
  if (lang.includes('es-mx')) return 'MX';
  if (lang.includes('es-es')) return 'ES';
  if (lang.includes('es-ar')) return 'AR';
  if (lang.includes('es-cl')) return 'CL';
  if (lang.includes('es-pe')) return 'PE';
  if (lang.includes('pt-br')) return 'BR';
  if (lang.includes('en-us')) return 'US';
  return 'CO';
}

async function getTopByCountry(countryCode = 'CO') {
  const cfg = COUNTRY_CHARTS[countryCode] || COUNTRY_CHARTS.CO;
  const now = Date.now();
  const cachedEntry = homeChartCache.get(cfg.code);
  if (cachedEntry && cachedEntry.data?.tracks?.length > 0 && (now - cachedEntry.ts < 1000 * 60 * 10)) {
    return cachedEntry.data;
  }

  const isLatamNoise = (title, artist) => {
    const t = normalizeStr(title || '');
    const a = normalizeStr(artist || '');
    if (cfg.code === 'US') return false;
    if (/^(various artists|varios artistas|karaoke|party tyme|los ninos cantores)/i.test(a)) return true;
    if (/\b(villancicos?|diciembre|tutaina|navidad|christmas|winter ahead|mariah carey)\b/i.test(`${t} ${a}`)) return true;
    if (/^(v|mariah carey|noah kahan)$/i.test(a)) return true;
    return false;
  };

  try {
    const cc = (cfg.itunes || cfg.code || 'co').toLowerCase();
    let tracks = [];
    let artists = [];
    let albums = [];
    const seenArtistNorm = new Set();
    const seenAlbNorm = new Set();
    const pushArtist = (artObj) => {
      if (!artObj || !artObj.name) return;
      const nk = normalizeStr(artObj.name);
      if (!nk || nk.length < 2 || seenArtistNorm.has(nk)) return;
      if (cfg.code !== 'US' && /^(v|mariah carey|drake|linkin park|taylor swift|noah kahan|various artists|varios artistas)$/i.test(nk)) return;
      seenArtistNorm.add(nk);
      artists.push({
        ...artObj,
        rank: artists.length + 1,
        type: 'artist'
      });
    };

    // 1. FUENTE PRINCIPAL EN VIVO POR PAÍS: Apple Marketing Tools RSS (Top Canciones & Álbumes reales del país)
    const [rssSongsRes, rssAlbsRes] = await Promise.all([
      fetch(`https://rss.applemarketingtools.com/api/v2/${cc}/music/most-played/25/songs.json`, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(3500)
      }).then(r => r.ok ? r.json() : null).catch(() => null),
      fetch(`https://rss.applemarketingtools.com/api/v2/${cc}/music/most-played/24/albums.json`, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(3500)
      }).then(r => r.ok ? r.json() : null).catch(() => null)
    ]);

    const rawSongs = (rssSongsRes?.feed?.results || []).filter(s => s && s.name && s.artistName && !isLatamNoise(s.name, s.artistName));
    if (rawSongs.length >= 6) {
      const top10 = rawSongs.slice(0, 10);
      tracks = await Promise.all(top10.map(async (s, idx) => {
        const primaryArt = (s.artistName || '').split(/\s*(?:,|&|\/|\bx\b|\bft\.?|\bfeat\.?)\s*/i)[0].trim();
        const coverHd = (s.artworkUrl100 || '').replace(/\/\d+x\d+bb\./, '/1000x1000bb.');
        let dzHit = null;
        try {
          const dzQ = await fetchDeezer(`/search?q=${encodeURIComponent(`${primaryArt} ${s.name}`)}&limit=3`);
          const list = Array.isArray(dzQ?.data) ? dzQ.data : [];
          const nTitle = normalizeStr(s.name);
          const nArt = normalizeStr(primaryArt);
          dzHit = list.find(d => normalizeStr(d.title || '').includes(nTitle.slice(0, 8)) && normalizeStr(d.artist?.name || '').includes(nArt.slice(0, 5))) || list[0] || null;
        } catch (_) {}
        return {
          rank: idx + 1,
          id: dzHit ? `deezer_${dzHit.id}` : `apple_${s.id}`,
          deezerId: dzHit ? dzHit.id : null,
          title: s.name,
          artist: s.artistName,
          album: dzHit?.album?.title || s.name,
          albumId: dzHit?.album?.id ? `deezer_${dzHit.album.id}` : null,
          deezerAlbumId: dzHit?.album?.id || null,
          coverXl: dzHit?.album?.cover_xl || dzHit?.album?.cover_big || coverHd,
          duration: dzHit?.duration || 0,
          preview: dzHit?.preview || null,
          link: dzHit?.link || s.url || '',
          lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(dzHit?.link || s.url || '')}`,
          source: dzHit ? 'deezer' : 'apple'
        };
      }));

      // Extraer artistas reales en orden de popularidad del país desde el chart Apple RSS
      const extractedArtNames = [];
      const seenRawArt = new Set();
      for (const s of rawSongs) {
        const parts = (s.artistName || '').split(/\s*(?:,|&|\bfeat\.?|\bft\.?)\s*/i).map(x => x.trim()).filter(Boolean);
        for (const nm of parts) {
          const nk = normalizeStr(nm);
          if (!nk || seenRawArt.has(nk) || isLatamNoise('', nm)) continue;
          seenRawArt.add(nk);
          extractedArtNames.push(nm);
          if (extractedArtNames.length >= 16) break;
        }
        if (extractedArtNames.length >= 16) break;
      }
      const artHits = await Promise.all(extractedArtNames.map(async (nm) => {
        const nk = normalizeStr(nm);
        if (KNOWN_ARTIST_PICTURES[nk]) return { name: nm, picture: KNOWN_ARTIST_PICTURES[nk] };
        try {
          const r = await fetchDeezer(`/search/artist?q=${encodeURIComponent(nm)}&limit=3`);
          const best = (r?.data || []).find(a => normalizeStr(a.name) === nk && !isBrokenArtistImg(a.picture_big || a.picture_xl)) || r?.data?.[0];
          if (best) return { id: best.id, name: nm, picture: best.picture_big || best.picture_xl || best.picture_medium, link: best.link, nbFans: best.nb_fan || null };
        } catch (_) {}
        return { name: nm, picture: '' };
      }));
      artHits.forEach(a => pushArtist(a));
    }

    // Álbumes reales del país desde Apple Marketing Tools RSS (enriquecidos con ID Deezer para abrir tracklist)
    const rawAlbs = (rssAlbsRes?.feed?.results || []).filter(a => a && a.name && a.artistName && !isLatamNoise(a.name, a.artistName));
    if (rawAlbs.length > 0) {
      const albEnriched = await Promise.all(rawAlbs.slice(0, 16).map(async (a) => {
        const coverHd = (a.artworkUrl100 || '').replace(/\/\d+x\d+bb\./, '/1000x1000bb.');
        const primaryArt = (a.artistName || '').split(/\s*(?:,|&|\/)\s*/i)[0].trim();
        let dzAlb = null;
        try {
          const res = await fetchDeezer(`/search/album?q=${encodeURIComponent(`${primaryArt} ${a.name}`)}&limit=2`);
          dzAlb = res?.data?.[0] || null;
        } catch (_) {}
        return {
          id: dzAlb ? `deezer_${dzAlb.id}` : `apple_${a.id}`,
          deezerId: dzAlb?.id || null,
          title: a.name,
          artist: a.artistName,
          coverXl: dzAlb?.cover_xl || dzAlb?.cover_big || coverHd,
          nbTracks: dzAlb?.nb_tracks || '—',
          releaseDate: cfg.name,
          link: dzAlb?.link || a.url || '',
          lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(dzAlb?.link || a.url || '')}`,
          source: dzAlb ? 'deezer' : 'apple'
        };
      }));
      for (const al of albEnriched) {
        const key = `${normalizeStr(al.artist)}::${normalizeStr(al.title)}`;
        if (!seenAlbNorm.has(key) && !isBrokenArtistImg(al.coverXl)) {
          seenAlbNorm.add(key);
          albums.push(al);
        }
      }
    }

    // 2. FALLBACK DEEZER si Apple RSS no trajo suficientes pistas
    let plData = null;
    if (tracks.length === 0) {
      plData = await fetchDeezer(`/playlist/${cfg.playlistId}`);
      tracks = (plData && plData.tracks && Array.isArray(plData.tracks.data))
        ? plData.tracks.data.filter(t => !isLatamNoise(t.title, t.artist?.name)).slice(0, 10).map((t, idx) => ({
            rank: idx + 1,
            id: `deezer_${t.id}`,
            deezerId: t.id,
            title: t.title,
            artist: t.artist ? t.artist.name : 'Artista',
            album: t.album ? t.album.title : 'Álbum',
            albumId: t.album ? `deezer_${t.album.id}` : null,
            deezerAlbumId: t.album ? t.album.id : null,
            coverXl: t.album ? (t.album.cover_xl || t.album.cover_big) : (t.artist ? t.artist.picture_xl : ''),
            duration: t.duration || 0,
            preview: t.preview || null,
            link: t.link || `https://www.deezer.com/track/${t.id}`,
            lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(t.link || `https://www.deezer.com/track/${t.id}`)}`,
            source: 'deezer'
          }))
        : [];
    }

    // 3. Curar referentes locales para Colombia si faltan pilares / completar hasta 16
    if (cfg.code === 'CO') {
      const coPillars = [
        { id: 13915127, name: 'Ryan Castro', picture: KNOWN_ARTIST_PICTURES['ryan castro'] },
        { id: 4894676, name: 'KAROL G', picture: KNOWN_ARTIST_PICTURES['karol g'] },
        { id: 1166311, name: 'Feid', picture: KNOWN_ARTIST_PICTURES['feid'] },
        { id: 10583405, name: 'Bad Bunny', picture: KNOWN_ARTIST_PICTURES['bad bunny'] },
        { id: 106632, name: 'Blessd', picture: KNOWN_ARTIST_PICTURES['blessd'] },
        { id: 64790472, name: 'Beele', picture: KNOWN_ARTIST_PICTURES['beele'] },
        { id: 160, name: 'Shakira', picture: KNOWN_ARTIST_PICTURES['shakira'] },
        { id: 574229, name: 'J Balvin', picture: KNOWN_ARTIST_PICTURES['j balvin'] },
        { id: 1424602, name: 'Maluma', picture: KNOWN_ARTIST_PICTURES['maluma'] },
        { id: 388172, name: 'Silvestre Dangond', picture: KNOWN_ARTIST_PICTURES['silvestre dangond'] },
        { id: 74614, name: 'Diomedes Diaz', picture: KNOWN_ARTIST_PICTURES['diomedes diaz'] },
        { id: 7300592, name: 'Manuel Turizo', picture: '' },
        { id: 58399372, name: 'Kapo', picture: '' }
      ];
      for (const p of coPillars) {
        if (artists.length >= 20) break;
        pushArtist(p);
      }
    }

    artists = await ensureValidArtistPictures(artists.slice(0, 20));
    // Si Apple RSS no trajo suficientes álbumes, rellenar con Deezer
    if (albums.length < 8 && plData && plData.tracks && Array.isArray(plData.tracks.data)) {
      for (const t of plData.tracks.data) {
        if (t.album && t.album.id && !isLatamNoise(t.album.title, t.artist?.name)) {
          const key = `${normalizeStr(t.artist?.name || '')}::${normalizeStr(t.album.title || '')}`;
          if (!seenAlbNorm.has(key)) {
            seenAlbNorm.add(key);
            albums.push({
              id: `deezer_${t.album.id}`,
              deezerId: t.album.id,
              title: t.album.title,
              artist: t.artist ? t.artist.name : 'Artista',
              coverXl: t.album.cover_xl || t.album.cover_big || t.album.cover_medium,
              nbTracks: '—',
              releaseDate: cfg.name,
              link: `https://www.deezer.com/album/${t.album.id}`,
              lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(`https://www.deezer.com/album/${t.album.id}`)}`,
              source: 'deezer'
            });
          }
        }
      }
    }

    // Fallback Apple Music RSS por país
    if (tracks.length === 0) {
      try {
        const itunesRes = await fetch(`https://itunes.apple.com/${cfg.itunes || 'co'}/rss/topsongs/limit=10/json`, {
          headers: { 'User-Agent': USER_AGENT },
          signal: AbortSignal.timeout(2500)
        });
        const itunesData = await itunesRes.json();
        const entries = itunesData.feed?.entry || [];
        tracks = entries.map((e, idx) => {
          const previewObj = Array.isArray(e.link) ? e.link.find(l => l.attributes && l.attributes['im:assetType'] === 'preview') : null;
          const imgObj = (e['im:image'] && e['im:image'].length) ? e['im:image'][e['im:image'].length - 1] : null;
          const rawImg = imgObj ? imgObj.label : '';
          const coverXl = rawImg ? rawImg.replace(/\/\d+x\d+bb\./, '/1000x1000bb.') : '';
          const trackId = e.id?.attributes?.['im:id'] || `itunes_${idx}`;
          return {
            rank: idx + 1,
            id: `itunes_${trackId}`,
            deezerId: null,
            title: e['im:name']?.label || 'Canción',
            artist: e['im:artist']?.label || 'Artista',
            album: e['im:collection']?.['im:name']?.label || 'Álbum',
            albumId: null,
            deezerAlbumId: null,
            coverXl,
            duration: 30,
            preview: previewObj ? previewObj.attributes?.href : null,
            link: e.id?.label || '',
            lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(e.id?.label || '')}`,
            source: 'itunes'
          };
        });
      } catch (itunesErr) {
        console.warn('Fallback iTunes Top Songs falló:', itunesErr.message);
      }
    }

    const resultPayload = {
      countryCode: cfg.code,
      countryName: cfg.name,
      countryFlag: cfg.flag,
      tracks,
      artists,
      albums
    };
    if (tracks.length > 0) {
      homeChartCache.set(cfg.code, { data: resultPayload, ts: now });
    }
    return resultPayload;
  } catch (err) {
    console.error('Error al obtener Top por país:', err);
    if (cachedEntry) return cachedEntry.data;
    return { countryCode: cfg.code, countryName: cfg.name, countryFlag: cfg.flag, tracks: [], artists: [], albums: [] };
  }
}

async function getAlbumTracksDeezer(deezerAlbumId) {
  const album = await fetchDeezer(`/album/${deezerAlbumId}`);
  if (!album || album.error) return null;

  // Extraer todos los artistas colaboradores oficiales del álbum (ej: Jory Boy x Bad Bunny)
  let albumArtistName = album.artist ? album.artist.name : 'Artista';
  if (album.contributors && Array.isArray(album.contributors) && album.contributors.length > 0) {
    const mainContributors = album.contributors.map(c => c.name).filter(Boolean);
    if (mainContributors.length > 0) {
      albumArtistName = mainContributors.join(' x ');
    }
  }

  const tracks = (album.tracks && Array.isArray(album.tracks.data))
    ? album.tracks.data.map((t, idx) => {
        let trackArtist = t.artist ? t.artist.name : albumArtistName;
        if (album.contributors && album.contributors.length > 1) {
          trackArtist = albumArtistName;
        }

        return {
          position: t.track_position || idx + 1,
          id: `deezer_${t.id}`,
          title: t.title,
          artist: getFullArtistCredits(trackArtist, t.title),
          duration: t.duration || 0,
          preview: t.preview || null,
          link: t.link || `https://www.deezer.com/track/${t.id}`,
          lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(t.link || `https://www.deezer.com/track/${t.id}`)}`
        };
      })
    : [];

  return {
    id: `deezer_${deezerAlbumId}`,
    deezerId: deezerAlbumId,
    title: album.title || 'Álbum',
    artist: albumArtistName,
    coverXl: album.cover_xl || album.cover_big || album.cover_medium,
    releaseDate: album.release_date || 'N/A',
    label: album.label || 'Discográfica',
    nbTracks: album.nb_tracks || tracks.length,
    link: album.link || `https://www.deezer.com/album/${deezerAlbumId}`,
    lucidaAlbumZipUrl: `https://lucida.to/?url=${encodeURIComponent(album.link || `https://www.deezer.com/album/${deezerAlbumId}`)}`,
    tracks
  };
}

// ==========================================
// MOTOR 2: ITUNES SEARCH API (Apple Music Master)
// ==========================================

async function fetchItunes(endpoint) {
  try {
    const res = await fetch(`https://itunes.apple.com${endpoint}`, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.warn(`[iTunes] Falló ${endpoint}:`, err.message);
    return null;
  }
}

async function searchAlbumsItunes(q) {
  const data = await fetchItunes(`/search?term=${encodeURIComponent(q)}&entity=album&limit=15&country=US`);
  if (!data || !Array.isArray(data.results)) return [];

  const seen = new Set();
  const albums = [];

  data.results.forEach(a => {
    const id = a.collectionId;
    if (!id || seen.has(id)) return;
    seen.add(id);
    albums.push({
      id: `itunes_${id}`,
      itunesId: id,
      title: a.collectionName || 'Álbum',
      artist: a.artistName || 'Artista',
      coverXl: (a.artworkUrl100 || '').replace('100x100bb', '1000x1000bb'),
      nbTracks: a.trackCount || 0,
      releaseDate: a.releaseDate ? a.releaseDate.substring(0, 10) : 'N/A',
      link: a.collectionViewUrl || '',
      lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(a.collectionViewUrl || '')}`,
      source: 'itunes'
    });
  });

  return albums;
}

async function searchTracksItunes(q) {
  const data = await fetchItunes(`/search?term=${encodeURIComponent(q)}&entity=song&limit=25&country=US`);
  if (!data || !Array.isArray(data.results)) return [];

  return data.results.map(t => ({
    id: `itunes_${t.trackId}`,
    itunesId: t.trackId,
    title: t.trackName || 'Pista',
    artist: getFullArtistCredits(t.artistName || 'Artista', t.trackName),
    album: t.collectionName || 'Álbum',
    albumId: `itunes_${t.collectionId}`,
    itunesAlbumId: t.collectionId,
    coverXl: (t.artworkUrl100 || '').replace('100x100bb', '1000x1000bb'),
    duration: Math.round((t.trackTimeMillis || 0) / 1000),
    preview: t.previewUrl || null,
    link: t.trackViewUrl || '',
    lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(t.trackViewUrl || '')}`,
    source: 'itunes'
  }));
}

async function getAlbumTracksItunes(itunesAlbumId) {
  const data = await fetchItunes(`/lookup?id=${itunesAlbumId}&entity=song&country=US`);
  if (!data || !Array.isArray(data.results) || data.results.length === 0) return null;

  const results = data.results;
  const albumInfo = results.find(r => r.wrapperType === 'collection') || results[0] || {};
  const tracks = results
    .filter(r => r.wrapperType === 'track' && r.kind === 'song')
    .map((t, idx) => ({
      position: t.trackNumber || idx + 1,
      id: `itunes_${t.trackId}`,
      title: t.trackName || 'Pista',
      artist: getFullArtistCredits(t.artistName || albumInfo.artistName || 'Artista', t.trackName),
      duration: Math.round((t.trackTimeMillis || 0) / 1000),
      preview: t.previewUrl || null,
      link: t.trackViewUrl || '',
      lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(t.trackViewUrl || '')}`
    }));

  return {
    id: `itunes_${itunesAlbumId}`,
    itunesId: itunesAlbumId,
    title: albumInfo.collectionName || 'Álbum',
    artist: getFullArtistCredits(albumInfo.artistName || 'Artista', albumInfo.collectionName),
    coverXl: (albumInfo.artworkUrl100 || '').replace('100x100bb', '1000x1000bb'),
    releaseDate: albumInfo.releaseDate ? albumInfo.releaseDate.substring(0, 10) : 'N/A',
    label: albumInfo.copyright || 'Discográfica',
    nbTracks: tracks.length,
    link: albumInfo.collectionViewUrl || '',
    lucidaAlbumZipUrl: `https://lucida.to/?url=${encodeURIComponent(albumInfo.collectionViewUrl || '')}`,
    tracks
  };
}

// ==========================================
// SERVIDOR HTTP
// ==========================================

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const reqUrl = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = reqUrl.pathname;

  try {
    // 0. VERIFICADOR DE VERSIÓN
    if (pathname === '/api/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ version: '9.1.0', status: 'online', engine: 'Vice Music 3D Coverflow + Clean Tendencias Musicales | Colombia Header & Varied Discovery' }));
    }

    // 0.0005 METADATOS DE ÁLBUM (Nb Tracks real desde servidor, inmune a bloqueo JSONP en Brave móvil)
    if (pathname === '/api/album-meta') {
      const artistRaw = (reqUrl.searchParams.get('artist') || '').trim();
      const titleRaw = (reqUrl.searchParams.get('title') || '').trim();
      const albumRaw = (reqUrl.searchParams.get('album') || '').trim();
      const albumIdRaw = (reqUrl.searchParams.get('albumId') || '').trim();
      const primaryArtist = cleanArtistName(artistRaw.split(/\s+(?:x|X|&|ft\.?|feat\.?|con)\s+|\s*[,&]\s*/i)[0]);
      const cleanTitle = titleRaw.replace(/\s*[\(\[].*?[\)\]]/gi, '').trim();
      const cleanAlbum = (albumRaw && !/^(?:Álbum|Album|Álbum Desconocido|Álbum Oficial|Single|Sencillo)$/i.test(albumRaw)) ? albumRaw : '';
      const cacheKey = albumIdRaw
        ? `id:::${albumIdRaw}`
        : `${normalizeStr(primaryArtist)}:::${normalizeStr(cleanAlbum)}:::${normalizeStr(cleanTitle)}`;

      const cached = ALBUM_META_CACHE.get(cacheKey);
      if (cached && (Date.now() - cached.ts < 6 * 60 * 60 * 1000)) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify(cached.data));
      }

      let targetAlbumId = (albumIdRaw && albumIdRaw !== 'null' && albumIdRaw !== 'undefined') ? albumIdRaw : null;
      let targetAlbumTitle = cleanAlbum || '';

      try {
        if (!targetAlbumId && cleanTitle) {
          const sr = await fetch(`https://api.deezer.com/search?q=${encodeURIComponent(`${primaryArtist} ${cleanTitle}`.trim())}&limit=6`, {
            headers: { 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(4000)
          }).then(r => r.json()).catch(() => null);
          const list = Array.isArray(sr?.data) ? sr.data : [];
          const normTit = normalizeStr(cleanTitle);
          const normAlb = normalizeStr(cleanAlbum);
          const normArt = normalizeStr(primaryArtist);
          let best = null;
          if (normAlb) {
            best = list.find(d => d?.album?.id && (normalizeStr(d.album.title || '') === normAlb || normalizeStr(d.album.title || '').includes(normAlb)) && (!normArt || normalizeStr(d.artist?.name || '').includes(normArt) || normArt.includes(normalizeStr(d.artist?.name || ''))));
          }
          if (!best) {
            best = list.find(d => {
              if (!d?.album?.id) return false;
              const dt = normalizeStr(d.title || '');
              const da = normalizeStr(d.artist?.name || '');
              return (dt.includes(normTit) || normTit.includes(dt)) && (!normArt || da.includes(normArt) || normArt.includes(da));
            });
          }
          if (best?.album?.id) {
            targetAlbumId = `deezer_${best.album.id}`;
            targetAlbumTitle = best.album.title || targetAlbumTitle;
          }
        }
        if (!targetAlbumId && cleanAlbum) {
          const ar = await fetch(`https://api.deezer.com/search/album?q=${encodeURIComponent(`${primaryArtist} ${cleanAlbum}`.trim())}&limit=3`, {
            headers: { 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(4000)
          }).then(r => r.json()).catch(() => null);
          if (ar?.data?.[0]?.id) {
            targetAlbumId = `deezer_${ar.data[0].id}`;
            targetAlbumTitle = ar.data[0].title || targetAlbumTitle;
          }
        }
        if (!targetAlbumId) {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify({ id: null, nbTracks: 0, title: targetAlbumTitle, confirmed: false }));
        }
        if (targetAlbumId.startsWith('deezer_')) {
          const dzId = targetAlbumId.replace('deezer_', '');
          const alb = await fetch(`https://api.deezer.com/album/${dzId}`, {
            headers: { 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(4000)
          }).then(r => r.json()).catch(() => null);
          if (alb && Number(alb.nb_tracks) > 0) {
            const payload = { id: targetAlbumId, nbTracks: Number(alb.nb_tracks), title: alb.title || targetAlbumTitle, confirmed: true };
            setBoundedCache(ALBUM_META_CACHE, cacheKey, { data: payload, ts: Date.now() }, 450);
            res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            return res.end(JSON.stringify(payload));
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({ id: targetAlbumId, nbTracks: 0, title: targetAlbumTitle, confirmed: false }));
      } catch (_) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({ id: null, nbTracks: 0, title: targetAlbumTitle, confirmed: false }));
      }
    }

    // 0.001 SEO: ROBOTS.TXT
    if (pathname === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(`User-agent: *\nAllow: /\nSitemap: https://vice-music.onrender.com/sitemap.xml\n`);
    }

    // 0.002 SEO: SITEMAP.XML
    if (pathname === '/sitemap.xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      return res.end(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://vice-music.onrender.com/</loc>
    <lastmod>2026-11-13</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>`);
    }

    // 0.003 PWA MANIFEST
    if (pathname === '/manifest.json') {
      res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
      return res.end(JSON.stringify({
        name: "VICE MUSIC // VI",
        short_name: "ViceMusic",
        description: "Escuchar y Descargar Música en Alta Calidad con Crossfade y Coverflow 3D",
        start_url: "/",
        display: "standalone",
        background_color: "#0a0412",
        theme_color: "#ff2a85",
        icons: [
          {
            src: "https://cdn-images.dzcdn.net/images/cover/11f74a8d83139d8fd211c0254f3c113c/500x500-000000-80-0-0.jpg",
            sizes: "500x500",
            type: "image/jpeg"
          }
        ]
      }, null, 2));
    }

    // 0.004 ESTADO DE CUENTA VIP AUTORIZADA (SIN PASARELAS DE PAGO)
    if (pathname === '/api/subscription-status') {
      const user = (reqUrl.searchParams.get('user') || '').trim();
      const isVip = isUserVipActive(user);
      const userObj = getUser(user);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({
        success: true,
        isVip,
        active: isVip,
        username: user,
        role: userObj?.role || (user === 'admin' ? 'VIP Admin' : 'Member'),
        subscription_status: userObj?.subscription_status || (isVip ? 'active' : 'inactive'),
        subscription_expires_at: userObj?.subscription_expires_at || null
      }));
    }

    // 0.01 TEST YTDL & DEBUG RENDER
    if (pathname === '/api/debug-render') {
      const vid = (reqUrl.searchParams.get('v') || '_RZQcpPViMA').trim();
      const report = {
        platform: process.platform,
        arch: process.arch,
        ffmpegPath,
        ffmpegExists: fs.existsSync(ffmpegPath),
        ffmpegVersion: null,
        ffmpegError: null,
        hasPoToken: !!activePoTokenProvider,
        ytdlInfoFormats: null,
        ytdlDownloadBytes: 0,
        ytdlDownloadChunks: 0,
        ytdlError: null
      };

      // Asegurar que PO Token termine de calentar (si acaba de arrancar el servidor)
      try {
        await Promise.race([poTokenInitPromise, new Promise(r => setTimeout(r, 12000))]);
        report.hasPoToken = !!activePoTokenProvider;
      } catch (_) {}

      // Test real YTDL (VisionOS prioritario) getInfo + descarga de primer chunk en Render
      const tYtdlStart = Date.now();
      try {
        const info = await ytdlInstance.getInfo(vid, { signal: AbortSignal.timeout(15000) });
        report.ytdlInfoTimeMs = Date.now() - tYtdlStart;
        const audioFormats = (info.formats || []).filter(f => f.hasAudio && !f.hasVideo);
        report.ytdlTitle = info.videoDetails?.title || null;
        report.ytdlInfoFormats = audioFormats.map(f => `${f.itag}:${f.audioBitrate || '?'}k:${f.client}`);
        if (audioFormats.length > 0) {
          await new Promise((resolve) => {
            const st = ytdlInstance.download(info, {
              filter: { hasAudio: true, hasVideo: false, container: 'mp4' },
              quality: 'highestaudio'
            });
            const timer = setTimeout(() => {
              try { st.destroy(); } catch (_) {}
              resolve();
            }, 6000);
            st.on('data', (chunk) => {
              report.ytdlDownloadChunks += 1;
              report.ytdlDownloadBytes += chunk.length;
              if (report.ytdlDownloadBytes >= 16384) {
                clearTimeout(timer);
                try { st.destroy(); } catch (_) {}
                resolve();
              }
            });
            st.on('error', (e) => {
              report.ytdlDownloadErr = e.message;
              clearTimeout(timer);
              resolve();
            });
          });
        }
      } catch (ytErr) {
        report.ytdlError = ytErr.message;
      }

      // Test FFmpeg execution
      try {
        await new Promise((resolve) => {
          const ff = spawn(ffmpegPath, ['-version']);
          let out = '';
          ff.stdout.on('data', d => out += d.toString());
          ff.stderr.on('data', d => out += d.toString());
          ff.on('close', code => {
            report.ffmpegVersion = out.split('\n')[0];
            resolve();
          });
          ff.on('error', err => {
            report.ffmpegError = err.message;
            resolve();
          });
          setTimeout(resolve, 3000);
        });
      } catch (ffErr) {
        report.ffmpegError = ffErr.message;
      }

      // Test fetching YouTube player script directly
      try {
        const pRes = await fetch('https://www.youtube.com/s/player/cbcfbf2f/player_ias.vflset/en_US/base.js', {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
        });
        report.baseJsStatus = pRes.status;
        report.baseJsLength = (await pRes.text()).length;
      } catch (pErr) {
        report.baseJsError = pErr.message;
      }

      // Test cliente iOS InnerTube directo (rápido, sin base.js)
      try {
        const tIos = Date.now();
        const iosRes = await fetchYtIosAudioUrl(vid);
        report.iosInnertubeMs = Date.now() - tIos;
        report.iosInnertube = iosRes ? { ok: iosRes.ok, status: iosRes.status, reason: iosRes.reason, mimeType: iosRes.mimeType, itag: iosRes.itag, contentLength: iosRes.contentLength } : null;
        if (iosRes?.ok && iosRes.url) {
          const byteChk = await fetch(iosRes.url, { headers: { 'User-Agent': YT_IOS_UA, Range: 'bytes=0-2047' }, signal: AbortSignal.timeout(4000) });
          report.iosStreamStatus = byteChk.status;
          report.iosStreamType = byteChk.headers.get('content-type');
        }
      } catch (iosErr) {
        report.iosError = iosErr.message;
      }

      // Test Invidious proxy stream (Funciona desde Render / Cloud IPs sin bloqueos)
      try {
        const invRes = await fetch(`https://yt.chocolatemoo53.com/api/v1/videos/${vid}?local=true`, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(7000)
        });
        const invData = await invRes.json();
        const bestAudio = invData.adaptiveFormats?.find(f => f.itag === '140' || f.itag === '251' || f.type?.includes('audio'));
        if (bestAudio && bestAudio.url) {
          report.invidiousUrl = bestAudio.url.substring(0, 60);
          const aStreamRes = await fetch(bestAudio.url, {
            headers: { 'User-Agent': 'Mozilla/5.0' },
            signal: AbortSignal.timeout(8000)
          });
          report.invidiousStatus = aStreamRes.status;
          report.invidiousType = aStreamRes.headers.get('content-type');
          report.invidiousLength = aStreamRes.headers.get('content-length');
        }
      } catch (inErr) {
        report.invidiousError = inErr.message;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(report, null, 2));
    }

    // 0.05 OBTENER CARÁTULA EN MOVIMIENTO OFICIAL DE APPLE MUSIC (SQUARE 1:1 + VERTICAL TALL 3:4 / M3U8)
    if (pathname === '/api/motion-artwork') {
      const artist = (reqUrl.searchParams.get('artist') || '').trim();
      const title = (reqUrl.searchParams.get('title') || '').trim();
      const album = (reqUrl.searchParams.get('album') || '').trim();

      if (!artist && !title && !album) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: 'Faltan parámetros' }));
      }

      const cleanPrimaryArtist = artist.split(/\s*(?:x|,|&|\/|\bft\.?|\bfeat\.?)\s*/i)[0].trim();
      const cacheKey = `v2::${normalizeStr(cleanPrimaryArtist)}::${normalizeStr(album || title)}`.toLowerCase();
      if (motionArtworkCache.has(cacheKey)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(motionArtworkCache.get(cacheKey)));
      }

      try {
        const searchTerms = [];
        if (album) searchTerms.push(`${cleanPrimaryArtist} ${album}`);
        if (title && normalizeStr(title) !== normalizeStr(album)) searchTerms.push(`${cleanPrimaryArtist} ${title}`);
        if (searchTerms.length === 0) searchTerms.push(cleanPrimaryArtist || artist);

        const normArtist = normalizeStr(cleanPrimaryArtist || artist);
        const artistTokens = normArtist.split(/\s+/).filter(w => w.length >= 3);
        const normAlbum = normalizeStr(album);
        const normSong = normalizeStr(title);
        const targetWords = [...new Set([...normAlbum.split(/\s+/), ...normSong.split(/\s+/)].filter(w => w.length >= 3 && !ARTIST_STOP_WORDS.has(w)))];

        const extractAppleM3u8s = async (appleUrl) => {
          const htmlRes = await fetch(appleUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' },
            signal: AbortSignal.timeout(3200)
          });
          if (!htmlRes.ok) return [];
          const html = await htmlRes.text();
          return [...new Set([...html.matchAll(/https?:\\\/\\\/mvod\.itunes\.apple\.com\\\/itunes-assets\\\/[^\s"'\\]+\.m3u8|https?:\/\/mvod\.itunes\.apple\.com\/itunes-assets\/[^\s"'\\]+\.m3u8/gi)]
            .map(m => m[0].replace(/\\\//g, '/')))];
        };

        let m3u8Candidates = [];
        const checkedUrls = new Set();

        // 1. iTunes Search explicit=Yes (entity=song encuentra álbumes explícitos que entity=album omite como Un Verano Sin Ti / MAÑANA SERÁ BONITO / FERXXOCALIPSIS)
        for (const term of searchTerms) {
          if (m3u8Candidates.length > 0) break;
          const [songRes, albRes] = await Promise.all([
            fetch(`https://itunes.apple.com/search?media=music&entity=song&explicit=Yes&limit=8&term=${encodeURIComponent(term)}`, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(2500) }).then(r => r.json()).catch(() => null),
            fetch(`https://itunes.apple.com/search?media=music&entity=album&explicit=Yes&limit=6&term=${encodeURIComponent(term)}`, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(2500) }).then(r => r.json()).catch(() => null)
          ]);
          const combined = [...(songRes?.results || []), ...(albRes?.results || [])];
          for (const item of combined) {
            const rawUrl = item.collectionViewUrl || item.trackViewUrl;
            if (!rawUrl) continue;
            const cleanAlbumPageUrl = rawUrl.split('?')[0];
            if (checkedUrls.has(cleanAlbumPageUrl)) continue;
            const itemArtist = normalizeStr(item.artistName || '');
            const itemAlb = normalizeStr(item.collectionName || '');
            const itemTrk = normalizeStr(item.trackName || '');
            const artistMatches = !artistTokens.length || artistTokens.some(t => itemArtist.includes(t));
            if (!artistMatches) continue;
            const titleMatches = !targetWords.length || targetWords.some(w => itemAlb.includes(w) || itemTrk.includes(w));
            if (!titleMatches) continue;
            checkedUrls.add(cleanAlbumPageUrl);
            try {
              const found = await extractAppleM3u8s(cleanAlbumPageUrl);
              if (found.length > 0) {
                m3u8Candidates = found;
                break;
              }
            } catch (_) {}
          }
        }

        // 2. Apple Music Web Search fallback (cuando iTunes Search no indexa el álbum exacto)
        if (m3u8Candidates.length === 0) {
          for (const term of searchTerms.slice(0, 2)) {
            if (m3u8Candidates.length > 0) break;
            try {
              const sHtml = await fetch(`https://music.apple.com/us/search?term=${encodeURIComponent(term)}`, {
                headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
                signal: AbortSignal.timeout(3000)
              }).then(r => r.text());
              const albUrls = [...new Set([...sHtml.matchAll(/https:\/\/music\.apple\.com\/us\/album\/[^"\\]+\/\d+/g)].map(m => m[0]))];
              for (const albUrl of albUrls.slice(0, 3)) {
                if (checkedUrls.has(albUrl)) continue;
                const slugNorm = normalizeStr(decodeURIComponent(albUrl));
                if (targetWords.length && !targetWords.some(w => slugNorm.includes(w))) continue;
                checkedUrls.add(albUrl);
                // Validar que la página realmente pertenece al artista solicitado
                const html = await fetch(albUrl, {
                  headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
                  signal: AbortSignal.timeout(3200)
                }).then(r => r.text()).catch(() => '');
                const pageTitle = normalizeStr(html.match(/<title>([^<]+)<\/title>/i)?.[1] || '');
                if (artistTokens.length && !artistTokens.some(t => pageTitle.includes(t))) continue;
                const found = [...new Set([...html.matchAll(/https?:\\\/\\\/mvod\.itunes\.apple\.com\\\/itunes-assets\\\/[^\s"'\\]+\.m3u8|https?:\/\/mvod\.itunes\.apple\.com\/itunes-assets\/[^\s"'\\]+\.m3u8/gi)]
                  .map(m => m[0].replace(/\\\//g, '/')))];
                if (found.length > 0) {
                  m3u8Candidates = found;
                  break;
                }
              }
            } catch (_) {}
          }
        }

        // 3. Clasificar Square (1:1) vs Vertical Portrait Tall (3:4 / 9:16) leyendo los RESOLUTION de los m3u8 maestros
        let squareVideoUrl = null;
        let tallVideoUrl = null;
        if (m3u8Candidates.length === 1) {
          squareVideoUrl = m3u8Candidates[0];
          tallVideoUrl = m3u8Candidates[0];
        } else if (m3u8Candidates.length > 1) {
          const parsedShapes = await Promise.all(m3u8Candidates.slice(0, 3).map(async (u) => {
            try {
              const txt = await fetch(u, { signal: AbortSignal.timeout(1800) }).then(r => r.text());
              const m = txt.match(/RESOLUTION=(\d+)x(\d+)/);
              if (m) {
                const w = Number(m[1]), h = Number(m[2]);
                return { u, isTall: h > w };
              }
            } catch (_) {}
            return { u, isTall: false };
          }));
          squareVideoUrl = parsedShapes.find(x => !x.isTall)?.u || parsedShapes[0].u;
          tallVideoUrl = parsedShapes.find(x => x.isTall)?.u || squareVideoUrl;
        }

        const primaryVideoUrl = squareVideoUrl || tallVideoUrl || null;
        const result = {
          success: true,
          hasMotion: !!primaryVideoUrl,
          videoUrl: primaryVideoUrl,
          squareVideoUrl: squareVideoUrl || primaryVideoUrl,
          tallVideoUrl: tallVideoUrl || primaryVideoUrl
        };

        motionArtworkCache.set(cacheKey, result);
        if (motionArtworkCache.size > 450) {
          const oldest = motionArtworkCache.keys().next().value;
          if (oldest !== undefined) motionArtworkCache.delete(oldest);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(result));
      } catch (err) {
        console.warn('Error en motion-artwork:', err.message);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: true, hasMotion: false, error: err.message }));
      }
    }

    // 0.0 AUTENTICACIÓN VIP / REGISTRO / LOGIN CON BASE DE DATOS
    if (pathname === '/api/register' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body || '{}');
          const username = (parsed.username || '').trim();
          const password = (parsed.password || '').trim();
          const accessCode = (parsed.accessCode || parsed.code || '').trim();

          if (!username || !password) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: 'Ingresa un usuario y contraseña válidos.' }));
          }

          if (accessCode !== '3233') {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: 'Código de acceso incorrecto. No tienes permiso para crear una cuenta.' }));
          }

          const user = createUser(username, password, 'VIP Member');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({
            success: true,
            user: user.username,
            role: user.role,
            token: `vice_token_${Date.now()}`
          }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    if (pathname === '/api/login' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body || '{}');
          const username = (parsed.username || '').trim();
          const password = (parsed.password || '').trim();

          const user = getUser(username);
          if (user && user.password === password) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({
              success: true,
              user: user.username,
              role: user.role || 'VIP Member',
              token: `vice_token_${Date.now()}`
            }));
          } else {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({
              success: false,
              error: 'Usuario o contraseña incorrectos. Verifica tus credenciales o regístrate.'
            }));
          }
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ success: false, error: 'Petición inválida.' }));
        }
      });
      return;
    }

    // 0.02 PLAYLIST PERSISTENTE POR CADA USUARIO REGISTRADO
    if (pathname === '/api/playlist') {
      const playlistHeaders = {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
        'Access-Control-Allow-Origin': '*'
      };

      if (req.method === 'GET') {
        const user = (reqUrl.searchParams.get('user') || '').trim();
        const tracks = getPlaylist(user);
        const deletedMap = getPlaylistTombstones(user);
        res.writeHead(200, playlistHeaders);
        return res.end(JSON.stringify({ success: true, tracks, playlist: tracks, deletedMap }));
      }

      if (req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body || '{}');
            const user = (parsed.user || '').trim();
            if (!user) throw new Error('Usuario requerido');
            
            let tracks = [];
            if (Array.isArray(parsed.tracks)) {
              tracks = addMultipleToPlaylist(user, parsed.tracks, parsed.position || 'end');
            } else if (Array.isArray(parsed.playlist)) {
              tracks = setPlaylist(user, parsed.playlist);
            } else if (parsed.track) {
              tracks = addToPlaylist(user, parsed.track);
            } else {
              throw new Error('Canción o lista requerida');
            }

            const deletedMap = getPlaylistTombstones(user);
            res.writeHead(200, playlistHeaders);
            return res.end(JSON.stringify({ success: true, tracks, playlist: tracks, deletedMap, message: 'Playlist actualizada con éxito' }));
          } catch (e) {
            res.writeHead(400, playlistHeaders);
            return res.end(JSON.stringify({ success: false, error: e.message }));
          }
        });
        return;
      }

      if (req.method === 'DELETE') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body || '{}');
            const user = (parsed.user || '').trim();
            const title = (parsed.title || '').trim();
            const artist = (parsed.artist || '').trim();
            const id = parsed.id ? parseInt(parsed.id, 10) : null;
            const tracks = removeFromPlaylist(user, title, artist, id);
            const deletedMap = getPlaylistTombstones(user);
            res.writeHead(200, playlistHeaders);
            return res.end(JSON.stringify({ success: true, tracks, playlist: tracks, deletedMap, message: 'Canción eliminada de tu playlist' }));
          } catch (e) {
            res.writeHead(400, playlistHeaders);
            return res.end(JSON.stringify({ success: false, error: e.message }));
          }
        });
        return;
      }
    }

    // 0.05 TOP 10 POR PAÍS DEL USUARIO EN VIVO + ARTISTAS + ÁLBUMES
    if (pathname === '/api/top-colombia' || pathname === '/api/home-chart') {
      const explicitCountry = (reqUrl.searchParams.get('country') || '').trim();
      const countryCode = await detectClientCountry(req, explicitCountry);
      const topData = await getTopByCountry(countryCode);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*'
      });
      return res.end(JSON.stringify({
        success: true,
        countryCode: topData.countryCode || countryCode,
        countryName: topData.countryName || 'COLOMBIA',
        countryFlag: topData.countryFlag || '🇨🇴',
        count: (topData.tracks || []).length,
        tracks: topData.tracks || [],
        artists: topData.artists || [],
        albums: topData.albums || [],
        updatedAt: new Date().toISOString()
      }));
    }

    // 0.08 PROXY DE PREVIEW INSTANTÁNEO (<50ms HTTP 302 hacia CDN oficial de Deezer)
    if (pathname === '/api/proxy-preview') {
      const artist = (reqUrl.searchParams.get('artist') || '').trim();
      const title = (reqUrl.searchParams.get('title') || '').trim();
      const q = (reqUrl.searchParams.get('q') || `${artist} ${title}`).trim();
      try {
        const dzRes = await fetch(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=1`, {
          headers: { 'User-Agent': USER_AGENT },
          signal: AbortSignal.timeout(3500)
        });
        const dzData = await dzRes.json();
        if (dzData.data && dzData.data[0] && dzData.data[0].preview) {
          res.writeHead(302, {
            'Location': dzData.data[0].preview,
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'public, max-age=3600'
          });
          return res.end();
        }
      } catch (_) {}
      res.writeHead(404, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(JSON.stringify({ error: 'Preview no disponible' }));
    }

    // 0.1 STREAM DIRECTO MP3 PARA REPRODUCTOR NATIVO (100% Cero YouTube)
    if (pathname === '/api/fullaudio-stream') {
      const q = (reqUrl.searchParams.get('q') || '').trim();
      let videoId = (reqUrl.searchParams.get('videoId') || '').trim();

      try {
        if (!videoId && q) {
          const ytRes = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(q + ' audio')}`, {
            headers: { 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(8000)
          });
          const html = await ytRes.text();
          const match = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
          if (match) videoId = match[1];
        }

        if (!videoId) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Audio no encontrado' }));
        }

        const mp3Url = await getFullSongMp3Url(videoId);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        return res.end(JSON.stringify({
          success: true,
          videoId,
          audioUrl: mp3Url
        }));
      } catch (err) {
        console.error('[FullAudio Stream] Error:', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    // 0.15 STREAM DE AUDIO NATIVO CONTINUO (Cliente iOS MP4/AAC + Pass-through HTTP Range 206 para Background Audio / Pantalla Apagada)
    if (pathname === '/api/stream-live') {
      const vId = (reqUrl.searchParams.get('v') || reqUrl.searchParams.get('videoId') || '').trim();
      if (!vId) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({ error: 'Falta videoId' }));
      }

      const safeVId = vId.replace(/[^a-zA-Z0-9_-]/g, '');
      const cacheDir = path.join(__dirname, '.audio_cache');
      const cacheFile = path.join(cacheDir, `${safeVId}.mp3`);

      // 1. Si el archivo ya está en caché en disco, servir con HTTP Range 206
      if (fs.existsSync(cacheFile)) {
        try {
          const stat = fs.statSync(cacheFile);
          if (stat.size > 150000) {
            const total = stat.size;
            const range = req.headers.range;
            if (range) {
              const parts = range.replace(/bytes=/, '').split('-');
              const start = parseInt(parts[0], 10) || 0;
              const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
              res.writeHead(206, {
                'Content-Range': `bytes ${start}-${end}/${total}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': (end - start) + 1,
                'Content-Type': 'audio/mpeg',
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'public, max-age=86400'
              });
              fs.createReadStream(cacheFile, { start, end }).pipe(res);
              return;
            }
            res.writeHead(200, {
              'Content-Length': total,
              'Accept-Ranges': 'bytes',
              'Content-Type': 'audio/mpeg',
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'public, max-age=86400'
            });
            fs.createReadStream(cacheFile).pipe(res);
            return;
          }
        } catch (_) {}
      }

      try {
        // 2. Motor Primario Ultra-Rápido: Cliente iOS InnerTube (audio/mp4 130kbps + HTTP Range 206 nativo para iPhone Safari/Brave)
        const iosInfo = await fetchYtIosAudioUrl(safeVId);
        if (iosInfo && iosInfo.ok && iosInfo.url) {
          const fwdHeaders = { 'User-Agent': YT_IOS_UA };
          if (req.headers.range) fwdHeaders.Range = req.headers.range;
          const upRes = await fetch(iosInfo.url, { headers: fwdHeaders, signal: AbortSignal.timeout(25000) });
          if (upRes.ok && upRes.body) {
            const outHeaders = {
              'Content-Type': upRes.headers.get('content-type') || iosInfo.mimeType || 'audio/mp4',
              'Accept-Ranges': upRes.headers.get('accept-ranges') || 'bytes',
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'public, max-age=1800'
            };
            const cr = upRes.headers.get('content-range');
            const cl = upRes.headers.get('content-length');
            if (cr) outHeaders['Content-Range'] = cr;
            if (cl) outHeaders['Content-Length'] = cl;
            res.writeHead(upRes.status, outHeaders);
            const nodeStream = Readable.fromWeb(upRes.body);
            nodeStream.pipe(res);
            req.on('close', () => { try { nodeStream.destroy(); } catch (_) {} });
            return;
          }
          // Invalidar cache si expiró la URL firmada
          if (upRes.status === 403 || upRes.status === 410) {
            YT_IOS_STREAM_CACHE.delete(safeVId);
          }
        }

        // 3. Fallback rápido: YTDL VisionOS únicamente con timeout estricto de 2.5s (nunca colgar reproducción)
        const fastVisionYtdl = new Ytdl({ clients: [Client.VisionOS] });
        const stream = fastVisionYtdl.download(safeVId, {
          filter: (f) => f.itag === 140 || (f.hasAudio && !f.hasVideo),
          quality: 'highestaudio'
        });

        let headersSent = false;
        const fastFailTimer = setTimeout(() => {
          if (!headersSent) {
            try { stream.destroy(new Error('VisionOS timeout 2.5s')); } catch (_) {}
          }
        }, 2500);
        stream.on('data', (chunk) => {
          if (!headersSent) {
            clearTimeout(fastFailTimer);
            headersSent = true;
            res.writeHead(200, {
              'Content-Type': 'audio/mp4',
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'public, max-age=1800',
              'Accept-Ranges': 'none'
            });
          }
          res.write(chunk);
        });
        stream.on('end', () => { clearTimeout(fastFailTimer); res.end(); });
        stream.on('error', (err) => {
          clearTimeout(fastFailTimer);
          console.warn('[Stream-Live VisionOS Error]:', err.message);
          if (!headersSent) {
            res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: err.message, iosStatus: iosInfo?.status || null }));
          } else {
            res.end();
          }
        });
        req.on('close', () => { clearTimeout(fastFailTimer); try { stream.destroy(); } catch (_) {} });
        return;
      } catch (err) {
        console.error('[Stream Live] Error:', err.message);
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ error: err.message }));
        }
      }
      return;
    }

    // 1. BUSCADOR INTELIGENTE DE ÁLBUMES (Deezer + iTunes Combinados)
    if (pathname === '/api/albums/search') {
      const q = (reqUrl.searchParams.get('q') || '').trim();
      if (!q) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Parámetro de búsqueda vacío' }));
      }

      // Consultar en paralelo Deezer e iTunes
      const [deezerAlbums, itunesAlbums, deezerTracks, itunesTracks] = await Promise.all([
        searchAlbumsDeezer(q),
        searchAlbumsItunes(q),
        searchTracksDeezer(q),
        searchTracksItunes(q)
      ]);

      const seenAlbums = new Set();
      const combined = [];

      function addAlbum(album, matchedTrackName = null) {
        if (!album || !album.title || !album.artist) return;
        album.artist = getFullArtistCredits(album.artist, album.title);
        const cleanTitle = album.title.toLowerCase().replace(/[\(\[].*?[\)\]]/g, '').replace(/-\s*single/gi, '').trim();

        const existingIdx = combined.findIndex(ex => {
          const exClean = ex.title.toLowerCase().replace(/[\(\[].*?[\)\]]/g, '').replace(/-\s*single/gi, '').trim();
          if (exClean !== cleanTitle) return false;
          const exA = normalizeStr(ex.artist);
          const alA = normalizeStr(album.artist);
          const primaryEx = exA.split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i)[0].trim();
          const primaryAl = alA.split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i)[0].trim();
          return exA.includes(primaryAl) || alA.includes(primaryEx);
        });

        if (existingIdx !== -1) {
          const existing = combined[existingIdx];
          const aHasCollab = album.artist.includes('&') || album.artist.includes('x') || album.artist.includes('feat') || album.artist.includes(',');
          const exHasCollab = existing.artist.includes('&') || existing.artist.includes('x') || existing.artist.includes('feat') || existing.artist.includes(',');
          if (aHasCollab && !exHasCollab) {
            existing.artist = album.artist;
          }
          return;
        }

        if (matchedTrackName) {
          album.matchedTrack = matchedTrackName;
        }
        combined.push(album);
      }

      // Primero: Álbumes extraídos directamente de las pistas coincidentes (ej: "blessd superstar" -> álbum SUPERSTAR)
      for (const t of deezerTracks) {
        if (t.album && t.deezerAlbumId) {
          addAlbum({
            id: `deezer_${t.deezerAlbumId}`,
            deezerId: t.deezerAlbumId,
            title: t.album,
            artist: t.artist,
            coverXl: t.coverXl,
            nbTracks: '—',
            releaseDate: 'Oficial',
            link: t.link,
            lucidaUrl: t.lucidaUrl,
            source: 'deezer'
          }, t.title);
        }
      }

      for (const t of itunesTracks) {
        if (t.album && t.itunesAlbumId) {
          addAlbum({
            id: `itunes_${t.itunesAlbumId}`,
            itunesId: t.itunesAlbumId,
            title: t.album,
            artist: t.artist,
            coverXl: t.coverXl,
            nbTracks: '—',
            releaseDate: 'Oficial',
            link: t.link,
            lucidaUrl: t.lucidaUrl,
            source: 'itunes'
          }, t.title);
        }
      }

      // Luego agregar los álbumes oficiales devueltos por búsqueda directa
      for (const a of deezerAlbums) addAlbum(a);
      for (const a of itunesAlbums) addAlbum(a);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ albums: combined }));
    }

    // 2. DETALLE COMPLETO DE UN ÁLBUM CON TODAS SUS CANCIONES
    if (pathname.startsWith('/api/album/')) {
      const rawId = pathname.replace('/api/album/', '');
      let album = null;

      if (rawId.startsWith('deezer_')) {
        const deezerId = rawId.replace('deezer_', '');
        album = await getAlbumTracksDeezer(deezerId);
      } else if (rawId.startsWith('itunes_')) {
        const itunesId = rawId.replace('itunes_', '');
        album = await getAlbumTracksItunes(itunesId);
      } else {
        // Por defecto intentar Deezer y si no iTunes
        album = await getAlbumTracksDeezer(rawId);
        if (!album) album = await getAlbumTracksItunes(rawId);
      }

      if (!album) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Álbum no encontrado' }));
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(album));
    }

    // 3. RESOLVER ENLACES O BUSCAR PISTAS INDIVIDUALES
    if (pathname === '/api/resolve') {
      const q = (reqUrl.searchParams.get('q') || '').trim();
      if (!q) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Parámetro de búsqueda vacío' }));
      }

      // Enlaces directos de Deezer
      const deezerAlbumMatch = q.match(/deezer\.com\/(?:\w{2}\/)?album\/(\d+)/);
      if (deezerAlbumMatch) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ isAlbum: true, albumId: `deezer_${deezerAlbumMatch[1]}` }));
      }

      // Enlaces directos de Apple Music
      const itunesAlbumMatch = q.match(/music\.apple\.com\/(?:\w{2}\/)?album\/(?:[^/]+\/)?(\d+)/);
      if (itunesAlbumMatch) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ isAlbum: true, albumId: `itunes_${itunesAlbumMatch[1]}` }));
      }

      // Búsqueda en paralelo Deezer + iTunes
      const [deezerTracks, itunesTracks] = await Promise.all([
        searchTracksDeezer(q),
        searchTracksItunes(q)
      ]);

      // Enriquecer créditos de artistas: si iTunes contiene colaboraciones completas del MISMO artista (ej: Jory Boy -> Jory Boy & Bad Bunny), usarlas
      for (const dt of deezerTracks) {
        const normT = normalizeStr(dt.title).replace(/[\(\[].*?[\)\]]/g, '').trim();
        const normDtArtist = normalizeStr(dt.artist);
        const primaryDt = normDtArtist.split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i)[0].trim();

        const it = itunesTracks.find(itCandidate => {
          const normItT = normalizeStr(itCandidate.title).replace(/[\(\[].*?[\)\]]/g, '').trim();
          if (normItT !== normT) return false;
          const normItArtist = normalizeStr(itCandidate.artist);
          const primaryIt = normItArtist.split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i)[0].trim();
          // Solo si coinciden en artista principal (ej: Jory Boy está en Jory Boy & Bad Bunny). NUNCA mezclar artistas distintos (ej: Karol G con Bigknot Records)
          return normItArtist.includes(primaryDt) || normDtArtist.includes(primaryIt);
        });

        if (it && it.artist && (it.artist.includes('&') || it.artist.includes('x') || it.artist.includes('X') || it.artist.includes('feat') || it.artist.includes('ft') || it.artist.includes(','))) {
          dt.artist = it.artist;
        }
      }

      const seen = new Set();
      const combinedTracks = [];

      for (const t of deezerTracks) {
        const key = `${t.title.toLowerCase().trim()}_${t.artist.toLowerCase().trim()}`;
        if (!seen.has(key)) {
          seen.add(key);
          combinedTracks.push(t);
        }
      }

      for (const t of itunesTracks) {
        const key = `${t.title.toLowerCase().trim()}_${t.artist.toLowerCase().trim()}`;
        if (!seen.has(key)) {
          seen.add(key);
          combinedTracks.push(t);
        }
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ isAlbum: false, data: combinedTracks }));
    }

    // 4. AUDIO COMPLETO OFICIAL (Nativo HTML5 SoundCloud Hi-Fi exacto + Jerarquía YouTube)
    if (pathname === '/api/sc-stream') {
      const artistParam = (reqUrl.searchParams.get('artist') || '').trim();
      const titleParam = (reqUrl.searchParams.get('title') || '').trim();
      const rawDurParam = (reqUrl.searchParams.get('duration') || '').trim();
      const durationParam = parseDurationSec(rawDurParam) || parseInt(rawDurParam, 10) || 0;

      if (!titleParam && !artistParam) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Parámetro vacío' }));
      }
      const scAudio = await resolveOfficialSoundCloud(artistParam, titleParam, durationParam).catch(() => null);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ scAudio }));
    }

    if (pathname === '/api/fullaudio') {
      const q = (reqUrl.searchParams.get('q') || '').trim();
      const artistParam = (reqUrl.searchParams.get('artist') || '').trim();
      const titleParam = (reqUrl.searchParams.get('title') || '').trim();
      const rawDurParam = (reqUrl.searchParams.get('duration') || '').trim();
      const videoOnly = reqUrl.searchParams.get('videoOnly') === '1';
      const durationParam = parseDurationSec(rawDurParam) || parseInt(rawDurParam, 10) || 0;

      if (!q && !titleParam) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Parámetro vacío' }));
      }

      try {
        const targetTitle = titleParam || q;
        const streamLiveAvailable = !(ytIosEnvHealth.ok === false && (Date.now() - ytIosEnvHealth.checkedAt < 10 * 60 * 1000));

        // Iniciar ambas resoluciones en paralelo; si SoundCloud Hi-Fi responde primero, contestar en <500ms sin bloquear en YouTube
        const ytPromise = resolveFullAudio(artistParam, targetTitle, durationParam);
        ytPromise.catch(() => null);
        const scAudio = videoOnly ? null : await resolveOfficialSoundCloud(artistParam, targetTitle, durationParam).catch(() => null);

        if (scAudio) {
          // Verificar si YouTube ya está en caché local (0ms extra) sin bloquear si aún sigue resolviendo
          const cleanArtKey = (artistParam || '').replace(/\s*[\(\[].*?[\)\]]/gi, '').trim();
          const cleanTitKey = targetTitle.replace(/\s*[\(\[].*?[\)\]]/gi, '').trim();
          const ytCacheKey = `${normalizeStr(cleanArtKey)}:::${normalizeStr(cleanTitKey)}:::${Math.round(Number(durationParam) || 0)}`;
          const cachedYt = RESOLVED_AUDIO_CACHE.get(ytCacheKey) || null;
          const sel = cachedYt?.selected || null;
          console.log(`[FullAudio Fast Hi-Fi SC] "${targetTitle}" (${scAudio.duration}s) por ${scAudio.uploader}`);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({
            videoId: sel ? sel.id : null,
            videoTitle: sel ? sel.title : scAudio.title,
            duration: scAudio.duration,
            tier: 'hifi_native_audio',
            resolvedArtist: cachedYt?.resolvedArtist || artistParam,
            alternatives: sel ? (cachedYt.alternatives || []).filter(id => id !== sel.id).slice(0, 4) : [],
            scAudio,
            streamLiveAvailable
          }));
        }

        const { selected, alternatives, resolvedArtist } = await ytPromise;
        if (selected) {
          console.log(`[FullAudio] Seleccionado [Score: ${selected.score}] [${selected.id}] "${selected.title}" (${selected.durStr || 'N/A'}) - Canal: ${selected.channel}`);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({
            videoId: selected.id,
            videoTitle: selected.title,
            duration: selected.durSec ? selected.durSec : durationParam,
            tier: selected.score >= 200 ? 'audio_oficial' : (selected.score >= 100 ? 'letra_lyrics' : 'video_oficial'),
            resolvedArtist: resolvedArtist || artistParam,
            alternatives: alternatives.filter(id => id !== selected.id).slice(0, 4),
            scAudio: null,
            streamLiveAvailable
          }));
        }

        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'No se encontró stream de audio' }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    // 5. INICIAR CONVERSIÓN MP3 COMPLETA (Vía motor limpio p.savenow.to)
    if (pathname === '/api/start-mp3-conversion') {
      const authUser = (reqUrl.searchParams.get('user') || reqUrl.searchParams.get('username') || '').trim();
      if (!isUserVipActive(authUser)) {
        res.writeHead(403, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({
          error: 'Cuenta VIP autorizada requerida para descargar música en 320 kbps y FLAC.',
          requireVip: true
        }));
      }

      const q = (reqUrl.searchParams.get('q') || '').trim();
      const videoIdParam = (reqUrl.searchParams.get('videoId') || '').trim();

      if (!q && !videoIdParam) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Parámetro vacío' }));
      }

      try {
        let targetVideoId = (videoIdParam && videoIdParam.length === 11) ? videoIdParam : null;

        if (!targetVideoId && q) {
          try {
            const ytRes = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(q + ' audio')}`, {
              headers: { 'User-Agent': USER_AGENT },
              signal: AbortSignal.timeout(8000)
            });
            const html = await ytRes.text();
            const match = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
            if (match) targetVideoId = match[1];
          } catch (e) {
            console.warn('[Start MP3] Búsqueda de videoId falló:', e.message);
          }
        }

        if (!targetVideoId) {
          res.writeHead(404, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          return res.end(JSON.stringify({ error: 'No se encontró el video en YouTube' }));
        }

        console.log(`[Start MP3] Iniciando conversión limpia para videoId: ${targetVideoId}`);

        // Llamar directamente al backend limpio p.savenow.to
        const startRes = await fetch(`https://p.savenow.to/ajax/download.php?format=mp3&url=https://www.youtube.com/watch?v=${targetVideoId}`, {
          headers: { 'User-Agent': USER_AGENT },
          signal: AbortSignal.timeout(15000)
        });
        const startData = await startRes.json();

        if (!startData.success || !startData.progress_url) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'El servidor de conversión no respondió adecuadamente' }));
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          success: true,
          id: startData.id,
          progressUrl: startData.progress_url,
          title: startData.title || startData.info?.title || 'cancion',
          videoId: targetVideoId
        }));
      } catch (err) {
        console.error('[Start MP3] Error:', err.message);
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }
    }

    // 5.1 VERIFICAR PROGRESO DE CONVERSIÓN Y ENTREGAR URL DIRECTA DE DESCARGA
    if (pathname === '/api/check-mp3-progress') {
      const progressUrl = (reqUrl.searchParams.get('url') || '').trim();
      if (!progressUrl) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'URL de progreso requerida' }));
      }

      try {
        const progRes = await fetch(progressUrl, {
          headers: { 'User-Agent': USER_AGENT },
          signal: AbortSignal.timeout(10000)
        });
        const progData = await progRes.json();

        // Validar que el progreso sea 1000 y que la URL venga de un servidor CDN de almacenamiento válido
        const hasValidUrl = progData.download_url && progData.download_url.includes('savenow.to') && !progData.download_url.includes('affadaffa');
        const isFinished = progData.progress === 1000 && hasValidUrl;

        let downloadUrl = isFinished ? progData.download_url : null;
        if (downloadUrl && downloadUrl.startsWith('http://')) {
          downloadUrl = downloadUrl.replace('http://', 'https://');
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          progress: progData.progress || 0,
          text: progData.text || '',
          isFinished: !!isFinished,
          downloadUrl: downloadUrl
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

// ==========================================
// MOTOR ID3v2.3: GENERADOR DE METADATOS Y CARÁTULA OFICIAL HD 1000PX
// ==========================================

function encodeSyncSafe(size) {
  return Buffer.from([
    (size >> 21) & 0x7f,
    (size >> 14) & 0x7f,
    (size >> 7) & 0x7f,
    size & 0x7f
  ]);
}

function makeTextFrame(id, text) {
  if (!text) return Buffer.alloc(0);
  const strBuf = Buffer.from(text, 'utf16le');
  const bom = Buffer.from([0xff, 0xfe]);
  const content = Buffer.concat([Buffer.from([0x01]), bom, strBuf]);
  const header = Buffer.alloc(10);
  header.write(id, 0, 4, 'ascii');
  header.writeUInt32BE(content.length, 4);
  return Buffer.concat([header, content]);
}

function makeApicFrame(imageBuffer, mimeType = 'image/jpeg') {
  if (!imageBuffer || imageBuffer.length === 0) return Buffer.alloc(0);
  const mimeBuf = Buffer.from(mimeType + '\0', 'latin1');
  const picType = Buffer.from([0x03]); // Cover (front)
  const desc = Buffer.from([0x00]); // Descripción vacía null
  const content = Buffer.concat([Buffer.from([0x00]), mimeBuf, picType, desc, imageBuffer]);
  const header = Buffer.alloc(10);
  header.write('APIC', 0, 4, 'ascii');
  header.writeUInt32BE(content.length, 4);
  return Buffer.concat([header, content]);
}

function makeCommentFrame(text, lang = 'eng') {
  if (!text) return Buffer.alloc(0);
  const langBuf = Buffer.from(lang.slice(0, 3), 'ascii');
  const bom = Buffer.from([0xff, 0xfe]);
  const emptyDesc = Buffer.from([0x00, 0x00]);
  const textBuf = Buffer.from(text, 'utf16le');
  const content = Buffer.concat([Buffer.from([0x01]), langBuf, bom, emptyDesc, bom, textBuf]);
  const header = Buffer.alloc(10);
  header.write('COMM', 0, 4, 'ascii');
  header.writeUInt32BE(content.length, 4);
  return Buffer.concat([header, content]);
}

function createId3Tag({ title, artist, albumArtist, album, composer, publisher, copyright, isrc, encodedBy, comment, year, releaseDate, track, totalTracks, disk, genre, imageBuffer }) {
  const frames = [];
  if (title) frames.push(makeTextFrame('TIT2', title));
  if (artist) frames.push(makeTextFrame('TPE1', artist));
  if (albumArtist || artist) frames.push(makeTextFrame('TPE2', albumArtist || artist));
  if (album) frames.push(makeTextFrame('TALB', album));
  if (composer) frames.push(makeTextFrame('TCOM', composer));
  if (publisher) frames.push(makeTextFrame('TPUB', publisher));
  if (copyright) frames.push(makeTextFrame('TCOP', copyright));
  if (isrc) frames.push(makeTextFrame('TSRC', isrc));
  if (encodedBy) frames.push(makeTextFrame('TENC', encodedBy));

  // Pista (TRCK): e.g. "3/15" o "3"
  if (track) {
    const trackStr = totalTracks ? `${track}/${totalTracks}` : String(track);
    frames.push(makeTextFrame('TRCK', trackStr));
  }

  // Disco (TPOS): e.g. "1" o "1/1"
  if (disk) {
    frames.push(makeTextFrame('TPOS', String(disk)));
  }

  // Género musical (TCON)
  if (genre) {
    frames.push(makeTextFrame('TCON', genre));
  }

  // Año estándar TYER (4 dígitos YYYY limpio para evitar caracteres '\\' en Mp3tag)
  const cleanYear = (year || releaseDate || '').match(/\b(19\d{2}|20\d{2})\b/);
  if (cleanYear) {
    frames.push(makeTextFrame('TYER', cleanYear[0]));
  }

  // Fecha día y mes (TDAT DDMM) estándar en ID3v2.3
  if (releaseDate && releaseDate.includes('-')) {
    const parts = releaseDate.split('-');
    if (parts.length >= 3) {
      frames.push(makeTextFrame('TDAT', parts[2].slice(0, 2) + parts[1].slice(0, 2)));
    }
  }

  // Sin comentarios molestos para dejar el campo Comentario 100% limpio
  if (imageBuffer) frames.push(makeApicFrame(imageBuffer, 'image/jpeg'));

  const totalFrames = Buffer.concat(frames);
  const tagHeader = Buffer.alloc(10);
  tagHeader.write('ID3', 0, 3, 'ascii');
  tagHeader.writeUInt8(3, 3); // ID3v2.3
  tagHeader.writeUInt8(0, 4);
  tagHeader.writeUInt8(0, 5); // flags
  encodeSyncSafe(totalFrames.length).copy(tagHeader, 6);

  return Buffer.concat([tagHeader, totalFrames]);
}

function stripOldId3(mp3Buffer) {
  if (mp3Buffer && mp3Buffer.length > 10 && mp3Buffer.toString('ascii', 0, 3) === 'ID3') {
    const size = ((mp3Buffer[6] & 0x7f) << 21) | ((mp3Buffer[7] & 0x7f) << 14) | ((mp3Buffer[8] & 0x7f) << 7) | (mp3Buffer[9] & 0x7f);
    const totalHeader = size + 10;
    if (totalHeader > 0 && totalHeader < mp3Buffer.length) {
      return mp3Buffer.subarray(totalHeader);
    }
  }
  return mp3Buffer;
}

    // 6. MOTOR NATIVO DEFINITIVO: DESCARGA MP3 320 KBPS CON METADATOS Y CARÁTULA HD 1000PX
    if (pathname === '/api/download-mp3') {
      const authUser = (reqUrl.searchParams.get('user') || reqUrl.searchParams.get('username') || '').trim();
      if (!isUserVipActive(authUser)) {
        res.writeHead(403, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        return res.end(JSON.stringify({
          error: 'Cuenta VIP autorizada requerida para descargar canciones en 320 kbps y FLAC.',
          requireVip: true
        }));
      }

      const q = (reqUrl.searchParams.get('q') || '').trim();
      const videoIdParam = (reqUrl.searchParams.get('videoId') || '').trim();
      const filename = (reqUrl.searchParams.get('filename') || 'cancion').trim();
      let title = (reqUrl.searchParams.get('title') || '').trim();
      let artist = (reqUrl.searchParams.get('artist') || '').trim();
      let album = (reqUrl.searchParams.get('album') || '').trim();
      let albumArtist = (reqUrl.searchParams.get('albumArtist') || '').trim();
      let year = (reqUrl.searchParams.get('year') || '').trim();
      let releaseDate = (reqUrl.searchParams.get('releaseDate') || '').trim();
      let track = (reqUrl.searchParams.get('track') || '').trim();
      let totalTracks = (reqUrl.searchParams.get('totalTracks') || '').trim();
      let disk = (reqUrl.searchParams.get('disk') || '').trim();
      let genre = (reqUrl.searchParams.get('genre') || '').trim();
      let publisher = (reqUrl.searchParams.get('publisher') || reqUrl.searchParams.get('label') || '').trim();
      let copyright = (reqUrl.searchParams.get('copyright') || '').trim();
      let composer = (reqUrl.searchParams.get('composer') || '').trim();
      let isrc = (reqUrl.searchParams.get('isrc') || '').trim();
      let coverUrl = (reqUrl.searchParams.get('cover') || '').trim();

      const safeFilename = filename.replace(/[^\w\s\-\.áéíóúñÁÉÍÓÚÑ]/g, '').trim() || 'cancion';
      const encodedFilename = encodeURIComponent(safeFilename);

      try {
        // Enriquecer metadatos automáticamente con Deezer y capturar enlace oficial para fallback externo
        let dzTrackLink = '';
        if (!genre || !track || !releaseDate || !albumArtist || !publisher || !isrc || !dzTrackLink) {
          try {
            const dzSearchRes = await fetch(`https://api.deezer.com/search?q=${encodeURIComponent(`${artist || ''} ${title || q}`.trim())}&limit=1`, {
              headers: { 'User-Agent': USER_AGENT },
              signal: AbortSignal.timeout(3500)
            });
            const dzSearchData = await dzSearchRes.json();
            if (dzSearchData.data && dzSearchData.data[0]) {
              const dzItem = dzSearchData.data[0];
              if (dzItem.link) dzTrackLink = dzItem.link;
              else if (dzItem.id) dzTrackLink = `https://www.deezer.com/track/${dzItem.id}`;
              if (!title && dzItem.title) title = dzItem.title;
              if (!artist && dzItem.artist?.name) artist = dzItem.artist.name;
              if (!album && dzItem.album?.title) album = dzItem.album.title;
              if (!albumArtist && (dzItem.album?.artist || dzItem.artist?.name)) albumArtist = dzItem.album?.artist || dzItem.artist?.name;
              if (!coverUrl && (dzItem.album?.cover_xl || dzItem.album?.cover_big)) coverUrl = dzItem.album?.cover_xl || dzItem.album?.cover_big;

              // Obtener track_position, disk_number, ISRC y compositores desde el endpoint de pista
              if (!track || !disk || !isrc || !composer) {
                try {
                  const trkRes = await fetch(`https://api.deezer.com/track/${dzItem.id}`, {
                    headers: { 'User-Agent': USER_AGENT },
                    signal: AbortSignal.timeout(3000)
                  });
                  const trkData = await trkRes.json();
                  if (!track && trkData.track_position) track = String(trkData.track_position);
                  if (!disk && trkData.disk_number) disk = String(trkData.disk_number);
                  if (!releaseDate && trkData.release_date) releaseDate = trkData.release_date;
                  if (!isrc && trkData.isrc) isrc = trkData.isrc;
                  if (!composer && trkData.contributors?.length > 0) {
                    composer = trkData.contributors.map(c => c.name).join(' / ');
                  }
                } catch (_) {}
              }

              if (dzItem.album?.id) {
                try {
                  const albRes = await fetch(`https://api.deezer.com/album/${dzItem.album.id}`, {
                    headers: { 'User-Agent': USER_AGENT },
                    signal: AbortSignal.timeout(3500)
                  });
                  const albData = await albRes.json();
                  if (!genre && albData.genres?.data?.length > 0) {
                    genre = albData.genres.data.map(g => g.name).join(' / ');
                  }
                  if (!releaseDate && albData.release_date) {
                    releaseDate = albData.release_date;
                  }
                  if (!totalTracks && albData.nb_tracks) {
                    totalTracks = String(albData.nb_tracks);
                  }
                  if (!albumArtist && albData.artist?.name) {
                    albumArtist = albData.artist.name;
                  }
                  if (!publisher && albData.label) {
                    publisher = albData.label;
                  }
                } catch (_) {}
              }
            }
          } catch (_) {}
        }
        // Cascada híbrida: 1) SoundCloud oficial verificado -> 2) AUDIO_API_URL configurada -> 3) SAVENOW_API_KEY configurada -> 4) YouTube/Invidious -> 5) Enlace externo Lucida
        const externalFallbackUrl = dzTrackLink
          ? `https://lucida.to/?url=${encodeURIComponent(dzTrackLink)}`
          : `https://lucida.to/?url=${encodeURIComponent(`${artist || ''} ${title || q}`.trim())}`;
        const durationVal = Number(reqUrl.searchParams.get('duration') || 0);
        const scDownload = await resolveOfficialSoundCloud(artist, title || q, durationVal).catch(() => null);
        const scInputUrl = scDownload?.progUrl || scDownload?.hlsUrl || null;

        let targetVideoId = (videoIdParam && videoIdParam.length === 11) ? videoIdParam : null;
        let altVideoIds = [];
        let customApiStream = null;

        if (!scInputUrl) {
          const ytAlreadyBlocked = ytIosEnvHealth.ok === false && (Date.now() - ytIosEnvHealth.checkedAt < 10 * 60 * 1000);
          if (!targetVideoId && (!ytAlreadyBlocked || process.env.AUDIO_API_URL || process.env.SAVENOW_API_KEY)) {
            try {
              const resolved = await resolveFullAudio(artist, title || q, durationVal);
              if (resolved && resolved.selected) {
                if (!targetVideoId) targetVideoId = resolved.selected.id;
                altVideoIds = (resolved.alternatives || []).filter(id => id !== targetVideoId);
              }
            } catch (resErr) {
              console.warn('[Native MP3 Engine] Error en resolveFullAudio:', resErr.message);
            }
          }

          if (process.env.AUDIO_API_URL) {
            customApiStream = await tryCustomAudioApi({ artist, title: title || q, videoId: targetVideoId, duration: durationVal });
          }

          if (!customApiStream && !targetVideoId && !process.env.SAVENOW_API_KEY) {
            res.writeHead(503, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            return res.end(JSON.stringify({
              error: 'No hay fuente directa 320 kbps disponible desde Render para esta pista. Abre el enlace externo para descargarla en FLAC / 320.',
              fallbackUrl: externalFallbackUrl,
              sourceFallback: 'lucida'
            }));
          }
        }

        console.log(`[Native MP3 Engine] Generando MP3 320 kbps para "${safeFilename}" (${scInputUrl ? 'SoundCloud oficial verificado' : (customApiStream ? 'AUDIO_API_URL' : targetVideoId)})...`);

        // Descarga de carátula oficial 1000x1000 en paralelo
        let coverBuf = null;
        if (coverUrl) {
          try {
            const cRes = await fetch(coverUrl, {
              headers: { 'User-Agent': USER_AGENT },
              signal: AbortSignal.timeout(10000)
            });
            if (cRes.ok) coverBuf = Buffer.from(await cRes.arrayBuffer());
          } catch (cErr) {
            console.warn('[Native MP3 Engine] Falló descarga de carátula:', cErr.message);
          }
        }

        // Inyectar metadatos ID3v2.3 completos estilo Apple Music (Disquera, Copyright, ISRC, Compositor, Pista, Género, Carátula 1000px HD, sin comentarios)
        const cleanYear = (year || releaseDate || '').match(/\b(19\d{2}|20\d{2})\b/)?.[0] || String(new Date().getFullYear());
        const tag = createId3Tag({
          title: title || safeFilename,
          artist: artist || 'Artista',
          albumArtist: albumArtist || artist || 'Artista',
          album: album || title || 'Álbum',
          composer: composer || null,
          publisher: publisher || null,
          copyright: copyright || (publisher ? `℗ ${cleanYear} ${publisher}` : `℗ ${cleanYear} ${artist}`),
          isrc: isrc || null,
          year: cleanYear,
          releaseDate: releaseDate || year,
          track: track,
          totalTracks: totalTracks,
          disk: disk || '1',
          genre: genre || 'Latino / Música',
          imageBuffer: coverBuf
        });

        let audioStream = null;
        let ffmpeg = null;
        let cancelScFeed = null;
        if (scInputUrl) {
          ffmpeg = spawn(ffmpegPath, [
            '-i', 'pipe:0',
            '-vn',
            '-c:a', 'libmp3lame',
            '-b:a', '320k',
            '-f', 'mp3',
            'pipe:1'
          ]);
          ffmpeg.stdin.on('error', () => {});
          let aborted = false;
          cancelScFeed = () => { aborted = true; };

          (async () => {
            try {
              if (scDownload?.progUrl && !scDownload.progUrl.includes('.m3u8')) {
                const pRes = await fetch(scDownload.progUrl, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(15000) });
                if (!pRes.ok || !pRes.body) throw new Error('SC progressive HTTP ' + pRes.status);
                const rdr = pRes.body.getReader();
                while (!aborted) {
                  const { done, value } = await rdr.read();
                  if (done) break;
                  if (!ffmpeg.stdin.destroyed) ffmpeg.stdin.write(Buffer.from(value));
                }
              } else {
                const m3u8Res = await fetch(scInputUrl, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(8000) });
                if (!m3u8Res.ok) throw new Error('SC HLS HTTP ' + m3u8Res.status);
                const m3u8 = await m3u8Res.text();
                const segUrls = [];
                const mapMatch = m3u8.match(/#EXT-X-MAP:URI="([^"]+)"/);
                if (mapMatch && mapMatch[1]) {
                  segUrls.push(new URL(mapMatch[1], scInputUrl).href);
                }
                for (const line of m3u8.split(/\r?\n/)) {
                  const trimmed = line.trim();
                  if (trimmed && !trimmed.startsWith('#')) {
                    segUrls.push(new URL(trimmed, scInputUrl).href);
                  }
                }
                if (segUrls.length === 0) throw new Error('Playlist HLS vacío');
                for (const segUrl of segUrls) {
                  if (aborted || ffmpeg.stdin.destroyed) break;
                  const sRes = await fetch(segUrl, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(10000) });
                  if (!sRes.ok) continue;
                  const buf = Buffer.from(await sRes.arrayBuffer());
                  if (!aborted && !ffmpeg.stdin.destroyed) {
                    const ok = ffmpeg.stdin.write(buf);
                    if (!ok) await new Promise(r => ffmpeg.stdin.once('drain', r));
                  }
                }
              }
              if (!ffmpeg.stdin.destroyed) ffmpeg.stdin.end();
            } catch (scErr) {
              console.error('[Native MP3 Engine SC]', scErr.message);
              try { if (!ffmpeg.stdin.destroyed) ffmpeg.stdin.end(); } catch (_) {}
            }
          })();
        } else if (customApiStream) {
          audioStream = customApiStream;
          ffmpeg = spawn(ffmpegPath, [
            '-i', 'pipe:0',
            '-vn',
            '-c:a', 'libmp3lame',
            '-b:a', '320k',
            '-f', 'mp3',
            'pipe:1'
          ]);
          ffmpeg.stdin.on('error', () => {});
          audioStream.pipe(ffmpeg.stdin);
        } else {
          console.log(`[Native MP3 Engine] Extrayendo audio MP3 320 kbps (híbrido YT/Invidious/Keyed API) para "${safeFilename}" (${targetVideoId})...`);
          try {
            audioStream = await getAudioStreamForVideo(targetVideoId, altVideoIds);
          } catch (ytErr) {
            const msg = String(ytErr?.message || '');
            const isBotBlock = /confirm you.re not a bot|LOGIN_REQUIRED|Sign in/i.test(msg);
            res.writeHead(isBotBlock ? 503 : 500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            return res.end(JSON.stringify({
              error: isBotBlock
                ? 'Render no puede extraer esta pista desde YouTube. Usa el enlace externo (FLAC / 320) o configura AUDIO_API_URL / SAVENOW_API_KEY.'
                : ('Error al obtener audio: ' + msg),
              fallbackUrl: externalFallbackUrl,
              sourceFallback: 'lucida'
            }));
          }

          ffmpeg = spawn(ffmpegPath, [
            '-i', 'pipe:0',
            '-vn',
            '-c:a', 'libmp3lame',
            '-b:a', '320k',
            '-f', 'mp3',
            'pipe:1'
          ]);
          ffmpeg.stdin.on('error', () => {});
          audioStream.pipe(ffmpeg.stdin);
        }

        let headersSent = false;

        ffmpeg.stdout.on('data', (chunk) => {
          if (!headersSent) {
            headersSent = true;
            res.writeHead(200, {
              'Content-Type': 'audio/mpeg',
              'Content-Disposition': `attachment; filename="${safeFilename}.mp3"; filename*=UTF-8''${encodedFilename}.mp3`,
              'Cache-Control': 'no-cache, no-store, must-revalidate',
              'Access-Control-Allow-Origin': '*'
            });
            res.write(tag);
          }
          res.write(chunk);
        });

        ffmpeg.stdout.on('end', () => {
          try { ffmpeg.kill(); } catch (_) {}
          if (!headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'FFmpeg terminó sin datos de audio' }));
          } else {
            res.end();
            console.log(`[Native MP3 Engine] ✅ Descarga transmitida con éxito: "${safeFilename}.mp3"`);
          }
        });

        if (audioStream) {
          audioStream.on('error', (aErr) => {
            console.error('[Native MP3 Engine] Error en stream de audio:', aErr.message);
            try { ffmpeg.kill('SIGKILL'); } catch (_) {}
            if (!headersSent) {
              const msg = String(aErr?.message || '');
              const isBotBlock = /confirm you.re not a bot|LOGIN_REQUIRED|Sign in/i.test(msg);
              res.writeHead(isBotBlock ? 503 : 500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({
                error: isBotBlock
                  ? 'Render no puede extraer esta pista desde YouTube. Usa el enlace externo (FLAC / 320) o configura AUDIO_API_URL / SAVENOW_API_KEY.'
                  : ('Error al obtener audio: ' + msg),
                fallbackUrl: externalFallbackUrl,
                sourceFallback: 'lucida'
              }));
            } else {
              res.end();
            }
          });
        }

        ffmpeg.on('error', (fErr) => {
          console.error('[Native MP3 Engine] Error en FFmpeg:', fErr.message);
          if (!headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Error en FFmpeg: ' + fErr.message }));
          } else {
            res.end();
          }
        });

        req.on('close', () => {
          try { if (cancelScFeed) cancelScFeed(); } catch (_) {}
          try { if (audioStream && typeof audioStream.destroy === 'function') audioStream.destroy(); } catch (_) {}
          try { ffmpeg.kill('SIGKILL'); } catch (_) {}
        });

        return;
      } catch (err) {
        console.error('[Native MP3 Engine] Error:', err.message);
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }
    }

    // Servir archivos estáticos del frontend
    let filePath = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
    if (!filePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end('Acceso denegado');
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(PUBLIC_DIR, 'index.html');
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const content = fs.readFileSync(filePath);
    res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0' });
    res.end(content);

  } catch (error) {
    console.error('Error en el servidor:', error);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: error.message }));
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n======================================================`);
  console.log(`🌴 VICE MUSIC // MOTOR DUAL: DEEZER + ITUNES + AUDIO STREAM`);
  console.log(`🌐 Puerto: ${PORT}`);
  console.log(`======================================================\n`);
});
