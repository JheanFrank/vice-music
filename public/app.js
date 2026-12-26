// ========================================================
// VICE MUSIC // GTA VI EDITION (FULL ALBUMS & FLAC)
// ========================================================

const state = {
  currentMode: 'home', // 'home' | 'albums' | 'tracks' | 'playlist'
  currentTrack: null,
  currentAlbum: null,
  isPlaying: false,
  playbackSource: 'preview', // 'preview' | 'full' | 'full_stream'
  currentSpeed: 1, // 1 | 1.25 | 1.5 | 2
  audioA: null,
  audioB: null,
  activeAudio: null,
  fadeAudio: null,
  crossfadeEnabled: true,
  crossfadeSec: 10,
  isCrossfading: false,
  isPreloadingNext: false,
  nextQueuedTrack: null,
  results: [],
  rankingTracks: [],
  queue: [],
  history: [],
  smartDjEnabled: true,
  userPlaylist: [],
  activeCoverflowIndex: 0,
  isShuffle: false,
  playedShuffleIds: [],
  authMode: 'login', // 'login' | 'register'
  selectedTracks: new Map() // key -> track object
};

const IS_MOBILE_WEBKIT = /iPad|iPhone|iPod|Android/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
let serverStreamLiveDisabled = false;

function ensurePlaybackAudioSession() {
  try {
    if ('audioSession' in navigator && navigator.audioSession) {
      navigator.audioSession.type = 'playback';
    }
  } catch (_) {}
}
ensurePlaybackAudioSession();

const rawAudioA = document.getElementById('audioElementA') || document.getElementById('audioElement');
const rawAudioB = document.getElementById('audioElementB');
state.audioA = rawAudioA;
state.audioB = rawAudioB;
state.activeAudio = rawAudioA;
state.fadeAudio = rawAudioB;

Object.defineProperty(state, 'audio', {
  get() { return state.activeAudio || state.audioA; },
  set(el) { state.activeAudio = el; },
  configurable: true
});

// Helper de Analítica PostHog
function trackAnalyticsEvent(eventName, properties = {}) {
  try {
    if (window.posthog && typeof window.posthog.capture === 'function') {
      const authUser = typeof getAuthUser === 'function' ? getAuthUser() : null;
      window.posthog.capture(eventName, {
        ...properties,
        timestamp: new Date().toISOString(),
        username: authUser ? authUser.user : 'guest',
        app_version: '8.3.0'
      });
    }
  } catch (_) {}
}

// ========================================================
// SISTEMA DE MULTI-SELECCIÓN DE CANCIONES Y COLA SECUENCIAL (v7.9)
// ========================================================
const downloadQueue = [];
let isProcessingDownloadQueue = false;
let activeDownloadTrack = null;

function getTrackKey(track) {
  if (!track) return '';
  const title = (track.title || '').toLowerCase().trim();
  const artist = (track.artist || '').toLowerCase().trim();
  return `${title}___${artist}`.replace(/[\s\W]+/g, '_');
}

function toggleTrackSelection(track, isSelected, element) {
  if (!track || !track.title) return;
  const key = getTrackKey(track);
  if (isSelected) {
    state.selectedTracks.set(key, track);
    if (element) element.classList.add('is-selected');
  } else {
    state.selectedTracks.delete(key);
    if (element) element.classList.remove('is-selected');
  }
  updateBatchActionBar();
}

function updateBatchActionBar() {
  const bar = document.getElementById('batchActionBar');
  const countText = document.getElementById('batchCountText');
  if (!bar) return;

  const count = state.selectedTracks.size;
  if (count === 0) {
    bar.classList.add('hidden');
  } else {
    bar.classList.remove('hidden');
    if (countText) {
      countText.textContent = `${count} ${count === 1 ? 'canción' : 'canciones'}`;
    }
  }
}

function clearAllSelections() {
  state.selectedTracks.clear();
  document.querySelectorAll('.track-select-cb').forEach(cb => {
    cb.checked = false;
  });
  document.querySelectorAll('.is-selected').forEach(el => {
    el.classList.remove('is-selected');
  });
  updateBatchActionBar();
}

function selectAllVisibleTracks() {
  const visibleCheckboxes = Array.from(document.querySelectorAll('.track-select-cb')).filter(cb => {
    return cb.offsetParent !== null;
  });
  if (visibleCheckboxes.length === 0) return;

  const allChecked = visibleCheckboxes.every(cb => cb.checked);
  if (allChecked) {
    clearAllSelections();
  } else {
    visibleCheckboxes.forEach(cb => {
      if (!cb.checked) {
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
  }
}

// AÑADIR EN LOTE A LA LISTA DE REPRODUCCIÓN ACTUAL (COLA)
function batchAddToQueue(atStart = true) {
  const tracks = Array.from(state.selectedTracks.values());
  if (tracks.length === 0) {
    showToast('⚠️ No hay canciones seleccionadas.');
    return;
  }

  if (!state.queue) state.queue = [];

  const formattedTracks = tracks.map(t => ({
    title: t.title,
    artist: t.artist || 'Artista Desconocido',
    cover: t.cover || t.coverXl || 'https://via.placeholder.com/300/1a0933/ff2a85?text=VI',
    preview: t.preview || t.audioUrl || '',
    audioUrl: t.audioUrl || t.preview || '',
    album: t.album || 'Vice Music Single',
    duration: t.duration || 0,
    videoId: t.videoId || t.video_id || ''
  }));

  if (atStart) {
    state.queue.unshift(...formattedTracks);
  } else {
    state.queue.push(...formattedTracks);
  }

  updateQueueBadge();
  if (typeof renderQueueItems === 'function') {
    renderQueueItems();
  }

  const posText = atStart ? 'al principio' : 'al final';
  showToast(`🎶 ¡${formattedTracks.length} canciones agregadas ${posText} de la lista de reproducción actual!`);
  showTopRightToast('Lista de Reproducción', `${formattedTracks.length} canciones agregadas ${posText} de la cola.`, 'playlist');
  clearAllSelections();
}

// AÑADIR EN LOTE A LA PLAYLIST GUARDADA
async function batchAddToPlaylist(atStart = true) {
  const tracks = Array.from(state.selectedTracks.values());
  if (tracks.length === 0) {
    showToast('⚠️ No hay canciones seleccionadas.');
    return;
  }

  const user = getAuthUser();
  if (!user) {
    openLoginModal('Inicia sesión con tu cuenta VIP para guardar canciones en tu Playlist.', () => {
      batchAddToPlaylist(atStart);
    });
    showToast('🔒 Inicia sesión para guardar canciones en tu playlist.');
    return;
  }
  const username = user.user;

  const formattedTracks = tracks.map(t => ({
    title: t.title,
    artist: t.artist || 'Artista Desconocido',
    cover: t.cover || t.coverXl || 'https://via.placeholder.com/300/1a0933/ff2a85?text=VI',
    preview: t.preview || t.audioUrl || '',
    album: t.album || 'Vice Music Single',
    duration: t.duration || 0,
    video_id: t.videoId || t.video_id || ''
  }));

  if (!state.userPlaylist) state.userPlaylist = [];
  const existingKeys = new Set(state.userPlaylist.map(p => `${p.title.toLowerCase().trim()}___${(p.artist || '').toLowerCase().trim()}`));
  const newTracks = formattedTracks.filter(t => !existingKeys.has(`${t.title.toLowerCase().trim()}___${(t.artist || '').toLowerCase().trim()}`));

  if (newTracks.length === 0) {
    showToast('ℹ️ Todas las canciones seleccionadas ya están en tu playlist.');
    clearAllSelections();
    return;
  }

  if (atStart) {
    state.userPlaylist.unshift(...newTracks);
    state.activeCoverflowIndex = 0;
  } else {
    state.userPlaylist.push(...newTracks);
  }

  try {
    localStorage.setItem(`vice_playlist_${username}`, JSON.stringify(state.userPlaylist));
  } catch (_) {}

  try {
    await fetch('/api/playlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        user: username,
        tracks: newTracks,
        position: atStart ? 'start' : 'end'
      })
    });
  } catch (err) {
    console.warn('Advertencia al guardar playlist en servidor:', err.message);
  }

  updatePlaylistBadge();
  renderCoverflow();
  renderPlaylistTracklist();

  const posText = atStart ? 'al principio' : 'al final';
  showToast(`💖 ¡${newTracks.length} canciones añadidas ${posText} de tu Playlist!`);
  showTopRightToast('Playlist Actualizada', `${newTracks.length} canciones agregadas ${posText}.`, 'heart');
  clearAllSelections();
}

function batchDownloadSelected() {
  const tracks = Array.from(state.selectedTracks.values());
  if (tracks.length === 0) {
    showToast('⚠️ No hay canciones seleccionadas para descargar.');
    return;
  }

  showToast(`📥 Añadiendo ${tracks.length} canciones a la cola de descarga secuencial...`);
  tracks.forEach(t => enqueueDownload(t));
  clearAllSelections();
}

function enqueueDownload(track) {
  if (!track || !track.title) return;
  if (!isUserLoggedIn()) {
    openLoginModal(`Inicia sesión como VIP para descargar "${track.artist} - ${track.title}" en MP3 320 kbps.`, () => {
      enqueueDownload(track);
    });
    return;
  }

  const authUser = getAuthUser();
  const username = authUser ? authUser.user : null;
  if (username) {
    fetch(`/api/subscription-status?user=${encodeURIComponent(username)}`)
      .then(r => r.json())
      .then(sub => {
        if (!sub || !sub.active) {
          showToast('🔒 Tu cuenta no está autorizada para descargar todavía. Usa una cuenta VIP autorizada.');
          return;
        }
        proceedEnqueueDownload(track);
      })
      .catch(() => {
        proceedEnqueueDownload(track);
      });
    return;
  }

  proceedEnqueueDownload(track);
}

function proceedEnqueueDownload(track) {
  const key = getTrackKey(track);
  const alreadyInQueue = downloadQueue.some(t => getTrackKey(t) === key);
  if (alreadyInQueue || (activeDownloadTrack && getTrackKey(activeDownloadTrack) === key)) {
    showToast(`ℹ️ "${track.title}" ya está en la cola de descarga.`);
    return;
  }

  downloadQueue.push(track);
  trackAnalyticsEvent('download_enqueued', { title: track.title, artist: track.artist });

  if (isProcessingDownloadQueue) {
    showToast(`⏳ "${track.title}" agregada a la lista de espera (Posición #${downloadQueue.length}).`);
    // Actualizar la insignia del widget existente si ya está en pantalla
    const badge = document.getElementById('dlWidgetQueueBadge');
    if (badge) {
      badge.textContent = `+${downloadQueue.length} en espera`;
      badge.classList.remove('hidden');
    }
  } else {
    processDownloadQueue();
  }
}

async function processDownloadQueue() {
  if (isProcessingDownloadQueue) return;
  if (downloadQueue.length === 0) {
    hideDownloadProgress();
    return;
  }

  isProcessingDownloadQueue = true;
  let successCount = 0;
  let failCount = 0;

  while (downloadQueue.length > 0) {
    activeDownloadTrack = downloadQueue.shift();
    const trackDisplayName = `${activeDownloadTrack.artist} - ${activeDownloadTrack.title}`;
    
    // Iniciar progreso sin ocultar el widget
    setDownloadProgress(8, 'Iniciando conexión con satélite de audio...', trackDisplayName);

    try {
      await executeSingleMp3Download(activeDownloadTrack);
      successCount++;
    } catch (err) {
      failCount++;
      console.error('Error al descargar de la cola:', err);
      const toastOpts = err.fallbackUrl
        ? { actionLabel: 'ABRIR EXTERNO (FLAC / 320)', actionUrl: err.fallbackUrl, durationMs: 12000 }
        : { durationMs: 6500 };
      showToast(`❌ Error al descargar "${activeDownloadTrack.title}": ${err.message}`, toastOpts);
    }

    activeDownloadTrack = null;

    if (downloadQueue.length > 0) {
      showToast(`⚡ Preparando siguiente canción (${downloadQueue.length} restantes en cola)...`);
      setDownloadProgress(5, 'Conectando con la siguiente canción...', `${downloadQueue[0].artist} - ${downloadQueue[0].title}`);
      // Pausa de 1.8 segundos entre descargas para que el navegador procese el guardado del archivo
      await new Promise(r => setTimeout(r, 1800));
    }
  }

  isProcessingDownloadQueue = false;
  hideDownloadProgress();
  if (successCount > 0 && failCount === 0) {
    showTopRightToast('🎉 Descargas Completadas', 'Todas las canciones seleccionadas se han descargado con éxito.', 'success');
  } else if (successCount > 0 && failCount > 0) {
    showTopRightToast('Descargas Finalizadas', `${successCount} descargada(s), ${failCount} con error.`, 'info');
  }
}

function setupBatchActionBarHandlers() {
  const btnSelectAll = document.getElementById('btnBatchSelectAll');
  const btnClear = document.getElementById('btnBatchClear');
  const btnPlStart = document.getElementById('btnBatchPlStart');
  const btnPlEnd = document.getElementById('btnBatchPlEnd');
  const btnDownload = document.getElementById('btnBatchDownload');

  if (btnSelectAll) btnSelectAll.addEventListener('click', selectAllVisibleTracks);
  if (btnClear) btnClear.addEventListener('click', clearAllSelections);
  if (btnPlStart) btnPlStart.addEventListener('click', () => batchAddToQueue(true));
  if (btnPlEnd) btnPlEnd.addEventListener('click', () => batchAddToQueue(false));
  if (btnDownload) btnDownload.addEventListener('click', batchDownloadSelected);
}

// DOM Elements
const searchInput = document.getElementById('searchInput');
const searchBtn = document.getElementById('searchBtn');
const resultsGrid = document.getElementById('resultsGrid');
const resultsTitle = document.getElementById('resultsTitle');
const resultsCount = document.getElementById('resultsCount');
const loader = document.getElementById('loader');
const toastNotification = document.getElementById('toastNotification');
const toastText = document.getElementById('toastText');

// Tabs
const tabHome = document.getElementById('tabHome');
const tabAlbums = document.getElementById('tabAlbums');
const tabTracks = document.getElementById('tabTracks');
const searchHeaderTitle = document.getElementById('searchHeaderTitle');
const searchHeaderSub = document.getElementById('searchHeaderSub');

// Home Section Elements
const homeSection = document.getElementById('homeSection');
const topRankingList = document.getElementById('topRankingList');
const homeTrendingGrid = document.getElementById('homeTrendingGrid');

// Album Detail Section
const albumDetailView = document.getElementById('albumDetailView');
const albumHeroContent = document.getElementById('albumHeroContent');
const albumTracklist = document.getElementById('albumTracklist');
const btnBackToAlbums = document.getElementById('btnBackToAlbums');
const catalogSection = document.getElementById('catalogSection');

// Player DOM
const playerCover = document.getElementById('playerCover');
const playerTitle = document.getElementById('playerTitle');
const playerArtist = document.getElementById('playerArtist');
const playerDuration = document.getElementById('playerDuration');
const playerModeBadge = document.getElementById('playerModeBadge');
const playerLabel = document.getElementById('playerLabel');
const btnPlayPause = document.getElementById('btnPlayPause');
const iconPlay = document.getElementById('iconPlay');
const iconPause = document.getElementById('iconPause');
const btnBackward = document.getElementById('btnBackward');
const btnForward = document.getElementById('btnForward');
const btnSpeed = document.getElementById('btnSpeed');
const speedLabel = document.getElementById('speedLabel');
const progressTrack = document.getElementById('progressTrack');
const progressFill = document.getElementById('progressFill');
const progressThumb = document.getElementById('progressThumb');
const currentTimeLabel = document.getElementById('currentTime');
const totalTimeLabel = document.getElementById('totalTime');
const waveIndicator = document.getElementById('waveIndicator');
const visualizerCanvas = document.getElementById('visualizerCanvas');
const btnPlayFullSong = document.getElementById('btnPlayFullSong');
const btnOpenAppleMusic = document.getElementById('btnOpenAppleMusic');
const playerCoverWrapper = document.getElementById('playerCoverWrapper');

const vCtx = visualizerCanvas ? visualizerCanvas.getContext('2d') : null;

// ========================================================
// APPLE MUSIC MODAL & DYNAMIC COVER / LYRICS DOM
// ========================================================
const appleMusicModal = document.getElementById('appleMusicModal');
const btnMinimizeAm = document.getElementById('btnMinimizeAm');
const amAmbientBg = document.getElementById('amAmbientBg');
const btnAmTabCover = document.getElementById('btnAmTabCover');
const btnAmTabLyrics = document.getElementById('btnAmTabLyrics');
const amCoverSection = document.getElementById('amCoverSection');
const amLyricsSection = document.getElementById('amLyricsSection');
const amCoverStage = document.querySelector('.am-cover-stage');
const amCoverCard = document.getElementById('amCoverCard');
const amCoverImg = document.getElementById('amCoverImg');
const amMotionVideo = document.getElementById('amMotionVideo');
const amBgStage = document.getElementById('amBgStage');
const amAmbientCanvas = document.getElementById('amAmbientCanvas');
const amHeroMotionVideo = document.getElementById('amHeroMotionVideo');
const amCoverGlow = document.getElementById('amCoverGlow');
let hlsMotion = null;
const motionHlsMap = new Map();
const motionArtworkClientCache = new Map();
const lyricsMemoryCache = new Map();
let motionRequestId = 0;
let lyricsRequestId = 0;
let ambientCanvasCtx = null;
let ambientRvfcId = null;
let ambientRafId = null;
let ambientLoopActive = false;
let ambientLoopVideo = null;
let ambientCoverRendered = false;
let ambientCanvasTainted = false;
const SC_CACHE_TTL_MS = 40 * 60 * 1000;
const isPortraitMotionViewport = () => window.matchMedia('(max-width: 768px), (max-aspect-ratio: 1/1)').matches;

function getAmbientCanvasCtx() {
  if (!amAmbientCanvas) return null;
  if (!ambientCanvasCtx) {
    ambientCanvasCtx = amAmbientCanvas.getContext('2d', { alpha: false });
  }
  return ambientCanvasCtx;
}

let cachedAmbientStageRect = null;
let cachedAmbientHeroRect = null;
let lastAmbientDrawTs = 0;

function invalidateAmbientRects() {
  cachedAmbientStageRect = null;
  cachedAmbientHeroRect = null;
}

function drawAmbientFrameFromMedia(mediaEl, forceDraw = false) {
  if (!mediaEl || !amAmbientCanvas || !amBgStage || ambientCanvasTainted) return false;
  const isVideo = mediaEl.tagName === 'VIDEO';
  const mw = isVideo ? mediaEl.videoWidth : mediaEl.naturalWidth;
  const mh = isVideo ? mediaEl.videoHeight : mediaEl.naturalHeight;
  if (!mw || !mh) return false;
  if (isVideo && mediaEl.readyState < 2) return false;
  const now = performance.now();
  if (isVideo && !forceDraw && (now - lastAmbientDrawTs) < 40) return false; // ~25 fps suave sin saturar CPU/GPU
  const ctx = getAmbientCanvasCtx();
  if (!ctx) return false;

  try {
    if (!cachedAmbientStageRect || !cachedAmbientStageRect.width) {
      cachedAmbientStageRect = amBgStage.getBoundingClientRect();
    }
    const stageRect = cachedAmbientStageRect;
    if (!stageRect.width || !stageRect.height) return false;
    const bleed = 28;
    const cLeft = stageRect.left - bleed;
    const cTop = stageRect.top - bleed;
    const cW = stageRect.width + bleed * 2;
    const cH = stageRect.height + bleed * 2;
    const targetW = 120;
    const targetH = Math.max(72, Math.min(210, Math.round(targetW * (cH / cW))));
    if (amAmbientCanvas.width !== targetW || amAmbientCanvas.height !== targetH) {
      amAmbientCanvas.width = targetW;
      amAmbientCanvas.height = targetH;
    }
    const W = amAmbientCanvas.width;
    const H = amAmbientCanvas.height;
    ctx.imageSmoothingEnabled = true;

    let dx = 0, dy = 0, dw = W, dh = H;
    if (isVideo) {
      if (!cachedAmbientHeroRect || !cachedAmbientHeroRect.width) {
        cachedAmbientHeroRect = mediaEl.getBoundingClientRect();
      }
      const hr = cachedAmbientHeroRect;
      if (hr.width > 1 && hr.height > 1) {
        dx = ((hr.left - cLeft) / cW) * W;
        dy = ((hr.top - cTop) / cH) * H;
        dw = (hr.width / cW) * W;
        dh = (hr.height / cH) * H;
      }
      lastAmbientDrawTs = now;
    } else {
      // Portada estática como pre-relleno: cubrir todo el lienzo suavemente
      const scale = Math.max(cW / mw, cH / mh);
      const sw = mw * scale;
      const sh = mh * scale;
      ctx.drawImage(mediaEl, ((cW - sw) / 2 / cW) * W, ((cH - sh) / 2 / cH) * H, (sw / cW) * W, (sh / cH) * H);
      amAmbientCanvas.classList.remove('hidden');
      return true;
    }

    // Relleno base de respaldo por si hay esquinas en ambos ejes
    ctx.drawImage(mediaEl, 0, 0, W, H);

    const edgeW = Math.max(2, Math.round(mw * 0.025));
    const edgeH = Math.max(2, Math.round(mh * 0.025));
    const overlap = 4;

    // Extender bordes izquierdo y derecho manteniendo CADA banda vertical (cielo arriba, horizonte medio, mar abajo)
    if (dx > 0.5) {
      ctx.drawImage(mediaEl, 0, 0, edgeW, mh, 0, dy - overlap, Math.ceil(dx) + overlap * 2, dh + overlap * 2);
    }
    if (dx + dw < W - 0.5) {
      const rx = Math.max(0, Math.floor(dx + dw) - overlap);
      ctx.drawImage(mediaEl, mw - edgeW, 0, edgeW, mh, rx, dy - overlap, W - rx, dh + overlap * 2);
    }
    // Extender bordes superior e inferior manteniendo CADA banda horizontal (nubes/colores exactos arriba y abajo)
    if (dy > 0.5) {
      ctx.drawImage(mediaEl, 0, 0, mw, edgeH, 0, 0, W, Math.ceil(dy) + overlap * 2);
    }
    if (dy + dh < H - 0.5) {
      const by = Math.max(0, Math.floor(dy + dh) - overlap);
      ctx.drawImage(mediaEl, 0, mh - edgeH, mw, edgeH, 0, by, W, H - by);
    }
    // Fundir esquinas sin cortes en ambos ejes usando la esquina real del video
    if (dx > 0.5 && dy > 0.5) {
      ctx.drawImage(mediaEl, 0, 0, edgeW, edgeH, 0, 0, Math.ceil(dx) + overlap, Math.ceil(dy) + overlap);
    }
    if (dx + dw < W - 0.5 && dy > 0.5) {
      const rx = Math.max(0, Math.floor(dx + dw) - overlap);
      ctx.drawImage(mediaEl, mw - edgeW, 0, edgeW, edgeH, rx, 0, W - rx, Math.ceil(dy) + overlap);
    }
    if (dx > 0.5 && dy + dh < H - 0.5) {
      const by = Math.max(0, Math.floor(dy + dh) - overlap);
      ctx.drawImage(mediaEl, 0, mh - edgeH, edgeW, edgeH, 0, by, Math.ceil(dx) + overlap, H - by);
    }
    if (dx + dw < W - 0.5 && dy + dh < H - 0.5) {
      const rx = Math.max(0, Math.floor(dx + dw) - overlap);
      const by = Math.max(0, Math.floor(dy + dh) - overlap);
      ctx.drawImage(mediaEl, mw - edgeW, mh - edgeH, edgeW, edgeH, rx, by, W - rx, H - by);
    }
    // Dibujar el frame actual exacto debajo de la máscara del video principal para transición cero-salto
    ctx.drawImage(mediaEl, dx, dy, dw, dh);
    amAmbientCanvas.classList.remove('hidden');
    return true;
  } catch (err) {
    if (err && err.name === 'SecurityError') {
      ambientCanvasTainted = true;
      stopAmbientCanvasLoop();
    }
    return false;
  }
}

function renderCoverPreFillOnAmbientCanvas(url) {
  if (!url || !/^https?:\/\//i.test(url) || ambientCanvasTainted) return;
  const expectedTrack = appleMusicState.trackKey;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    if (appleMusicState.trackKey !== expectedTrack) return;
    if (ambientLoopActive && ambientLoopVideo && ambientLoopVideo.readyState >= 2) return;
    if (drawAmbientFrameFromMedia(img)) ambientCoverRendered = true;
  };
  img.src = url;
}

function stopAmbientCanvasLoop() {
  ambientLoopActive = false;
  if (ambientRvfcId !== null && ambientLoopVideo && typeof ambientLoopVideo.cancelVideoFrameCallback === 'function') {
    try { ambientLoopVideo.cancelVideoFrameCallback(ambientRvfcId); } catch (_) {}
  }
  ambientRvfcId = null;
  if (ambientRafId !== null) {
    cancelAnimationFrame(ambientRafId);
    ambientRafId = null;
  }
}

function startAmbientCanvasLoop() {
  if (!amHeroMotionVideo || !amAmbientCanvas || ambientCanvasTainted) return;
  stopAmbientCanvasLoop();
  ambientLoopActive = true;
  ambientLoopVideo = amHeroMotionVideo;

  const scheduleNext = () => {
    if (!ambientLoopActive || !appleMusicState.isOpen || document.hidden) return;
    if (!appleMusicModal || !appleMusicModal.classList.contains('has-motion-fullscreen')) return;
    if (typeof amHeroMotionVideo.requestVideoFrameCallback === 'function') {
      ambientRvfcId = amHeroMotionVideo.requestVideoFrameCallback(onFrame);
    } else {
      ambientRafId = requestAnimationFrame(onFrame);
    }
  };

  const onFrame = () => {
    ambientRvfcId = null;
    ambientRafId = null;
    if (!ambientLoopActive) return;
    if (amHeroMotionVideo && !amHeroMotionVideo.classList.contains('hidden')) {
      drawAmbientFrameFromMedia(amHeroMotionVideo);
    }
    // Mantener vivo el callback aunque el navegador pause brevemente al cambiar de pestaña (rvfc consume 0% CPU mientras no llegan frames nuevos)
    scheduleNext();
  };

  drawAmbientFrameFromMedia(amHeroMotionVideo);
  scheduleNext();
}

function resumeMotionArtworkAndEdges() {
  invalidateAmbientRects();
  if (!appleMusicState.isOpen || document.hidden) return;
  if (!appleMusicModal || !appleMusicModal.classList.contains('has-motion-fullscreen')) return;
  if (amHeroMotionVideo && !amHeroMotionVideo.classList.contains('hidden')) {
    if (state.isPlaying && amHeroMotionVideo.paused) {
      amHeroMotionVideo.play().catch(() => {});
    }
    drawAmbientFrameFromMedia(amHeroMotionVideo, true);
    startAmbientCanvasLoop();
  }
}

if (amHeroMotionVideo) {
  ['loadedmetadata', 'seeked', 'loadeddata', 'canplay', 'playing', 'play'].forEach(evName => {
    amHeroMotionVideo.addEventListener(evName, () => {
      if (evName === 'loadedmetadata' || evName === 'loadeddata') invalidateAmbientRects();
      if (!appleMusicState.isOpen || document.hidden) return;
      if (appleMusicModal && appleMusicModal.classList.contains('has-motion-fullscreen')) {
        drawAmbientFrameFromMedia(amHeroMotionVideo, evName !== 'playing');
        if (ambientRvfcId === null && ambientRafId === null) {
          startAmbientCanvasLoop();
        }
      }
    });
  });
}
window.addEventListener('resize', resumeMotionArtworkAndEdges);
window.addEventListener('focus', resumeMotionArtworkAndEdges);
window.addEventListener('pageshow', resumeMotionArtworkAndEdges);

function destroyMotionSlot(slotKey, videoEl) {
  if (motionHlsMap.has(slotKey)) {
    try { motionHlsMap.get(slotKey).destroy(); } catch (_) {}
    motionHlsMap.delete(slotKey);
  }
  if (videoEl) {
    try {
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
      videoEl.classList.add('hidden');
    } catch (_) {}
  }
}

function attachMotionStreamToVideo(videoEl, videoUrl, slotKey, autoPlay = true, options = {}) {
  if (!videoEl || !videoUrl) return;
  if (videoEl._attachedMotionUrl === videoUrl && !videoEl.classList.contains('hidden')) {
    if (autoPlay && videoEl.paused) videoEl.play().catch(() => {});
    if (videoEl.readyState >= 2 && options.onFrameReady) options.onFrameReady();
    return;
  }
  destroyMotionSlot(slotKey, videoEl);
  videoEl._attachedMotionUrl = videoUrl;
  if (typeof options.onFrameReady === 'function') {
    const onReady = () => {
      if (videoEl._attachedMotionUrl === videoUrl) options.onFrameReady();
    };
    if (videoEl._frameReadyHandler) {
      videoEl.removeEventListener('loadeddata', videoEl._frameReadyHandler);
    }
    videoEl._frameReadyHandler = onReady;
    videoEl.addEventListener('loadeddata', onReady, { once: true });
  }
  if (window.Hls && Hls.isSupported()) {
    const hlsCfg = options.lowRes
      ? { enableWorker: true, startLevel: 0, capLevelToPlayerSize: true, maxBufferLength: 6, maxMaxBufferLength: 10 }
      : { enableWorker: true, capLevelToPlayerSize: false, maxBufferLength: 12 };
    const h = new Hls(hlsCfg);
    motionHlsMap.set(slotKey, h);
    h.loadSource(videoUrl);
    h.attachMedia(videoEl);
    h.on(Hls.Events.MANIFEST_PARSED, () => {
      if (options.lowRes && h.levels && h.levels.length > 0) {
        h.currentLevel = 0;
        h.loadLevel = 0;
      }
      if (autoPlay) videoEl.play().catch(() => {});
    });
  } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
    videoEl.src = videoUrl;
    if (autoPlay) videoEl.play().catch(() => {});
  }
  videoEl.classList.remove('hidden');
}

function resetMotionArtworkUI() {
  stopAmbientCanvasLoop();
  ambientCoverRendered = false;
  ambientCanvasTainted = false;
  if (amAmbientCanvas) {
    amAmbientCanvas.classList.add('hidden');
  }
  if (appleMusicModal) {
    appleMusicModal.classList.remove('has-motion-fullscreen');
  }
  if (hlsMotion) {
    try { hlsMotion.destroy(); } catch (_) {}
    hlsMotion = null;
  }
  if (amMotionVideo) {
    try {
      amMotionVideo._attachedMotionUrl = null;
      amMotionVideo.pause();
      amMotionVideo.removeAttribute('src');
      amMotionVideo.load();
      amMotionVideo.classList.add('hidden');
    } catch (_) {}
  }
  if (amHeroMotionVideo) amHeroMotionVideo._attachedMotionUrl = null;
  destroyMotionSlot('amHero', amHeroMotionVideo);
  if (amCoverImg) {
    amCoverImg.style.opacity = '1';
  }
}

function applyMotionStreamsForViewport(motionData, expectedReqId = null) {
  if (!motionData || !motionData.hasMotion || !motionData.videoUrl) {
    resetMotionArtworkUI();
    return;
  }
  const portrait = isPortraitMotionViewport();
  const chosenUrl = portrait
    ? (motionData.tallVideoUrl || motionData.videoUrl)
    : (motionData.squareVideoUrl || motionData.videoUrl);
  if (!ambientCoverRendered && amCoverImg && amCoverImg.src) {
    renderCoverPreFillOnAmbientCanvas(amCoverImg.src);
  }
  if (hlsMotion) {
    try { hlsMotion.destroy(); } catch (_) {}
    hlsMotion = null;
  }
  if (amMotionVideo) {
    try {
      amMotionVideo._attachedMotionUrl = null;
      amMotionVideo.pause();
      amMotionVideo.removeAttribute('src');
      amMotionVideo.classList.add('hidden');
    } catch (_) {}
  }
  const revealFullscreen = () => {
    if (expectedReqId !== null && expectedReqId !== motionRequestId) return;
    if (appleMusicModal) appleMusicModal.classList.add('has-motion-fullscreen');
    if (amCoverImg) amCoverImg.style.opacity = '0';
    startAmbientCanvasLoop();
  };
  if (amHeroMotionVideo) {
    attachMotionStreamToVideo(amHeroMotionVideo, chosenUrl, 'amHero', state.isPlaying, { lowRes: false, onFrameReady: revealFullscreen });
  }
}

async function fetchMotionArtworkCached(artist, album, title) {
  const cleanArtist = (artist || '').split(/\s*(?:,|&|\/|\bx\b|\bft\.?|\bfeat\.?)\s*/i)[0].trim();
  const cleanAlbum = (album || '').replace(/\s*[\(\[](?:Explicit|Deluxe|Edition|Remaster).*?[\)\]]/gi, '').trim();
  const cleanTitle = (title || '').replace(/\s*[\(\[](?:Official|Video|Audio|Live).*?[\)\]]/gi, '').trim();
  const cacheKey = `${cleanArtist}:::${cleanAlbum}:::${cleanTitle}`.toLowerCase();
  if (motionArtworkClientCache.has(cacheKey)) {
    return motionArtworkClientCache.get(cacheKey);
  }
  try {
    const q = `/api/motion-artwork?artist=${encodeURIComponent(cleanArtist)}&album=${encodeURIComponent(cleanAlbum)}&title=${encodeURIComponent(cleanTitle)}`;
    const res = await fetch(q);
    const data = await res.json();
    const out = (data && data.hasMotion && data.videoUrl)
      ? {
          hasMotion: true,
          videoUrl: data.squareVideoUrl || data.videoUrl,
          squareVideoUrl: data.squareVideoUrl || data.videoUrl,
          tallVideoUrl: data.tallVideoUrl || data.videoUrl
        }
      : { hasMotion: false, videoUrl: null, squareVideoUrl: null, tallVideoUrl: null };
    motionArtworkClientCache.set(cacheKey, out);
    return out;
  } catch (_) {
    return { hasMotion: false, videoUrl: null, squareVideoUrl: null, tallVideoUrl: null };
  }
}
const amTrackTitle = document.getElementById('amTrackTitle');
const amTrackArtist = document.getElementById('amTrackArtist');
const amTrackAlbum = document.getElementById('amTrackAlbum');
const amLyricsBadge = document.getElementById('amLyricsBadge');
const amLyricsContainer = document.getElementById('amLyricsContainer');
const amProgressTrack = document.getElementById('amProgressTrack');
const amProgressFill = document.getElementById('amProgressFill');
const amProgressThumb = document.getElementById('amProgressThumb');
const amTimeCurrent = document.getElementById('amTimeCurrent');
const amTimeTotal = document.getElementById('amTimeTotal');
const amBtnSpeed = document.getElementById('amBtnSpeed');
const amBtnBackward = document.getElementById('amBtnBackward');
const amBtnPlayPause = document.getElementById('amBtnPlayPause');
const amIconPlay = document.getElementById('amIconPlay');
const amIconPause = document.getElementById('amIconPause');
const amBtnForward = document.getElementById('amBtnForward');
const amBtnDownload = document.getElementById('amBtnDownload');
const amBtnMore = document.getElementById('amBtnMore');
const amMoreMenu = document.getElementById('amMoreMenu');
const amMenuBackdrop = document.getElementById('amMenuBackdrop');
const amMenuCover = document.getElementById('amMenuCover');
const amMenuTitle = document.getElementById('amMenuTitle');
const amMenuArtist = document.getElementById('amMenuArtist');
const amMenuBtnQueue = document.getElementById('amMenuBtnQueue');
const amMenuBtnDownload = document.getElementById('amMenuBtnDownload');
const amMenuBtnDownloadFlac = document.getElementById('amMenuBtnDownloadFlac');
const amMenuBtnCrossfade = document.getElementById('amMenuBtnCrossfade') || document.getElementById('amMenuBtnDj');
const amMenuBtnDj = amMenuBtnCrossfade;
const amMenuCrossfadeTag = document.getElementById('amMenuCrossfadeTag') || document.getElementById('amMenuDjTag');
const amMenuDjTag = amMenuCrossfadeTag;
const amMenuBtnArtist = document.getElementById('amMenuBtnArtist');
const amMenuBtnAlbum = document.getElementById('amMenuBtnAlbum');
const amMenuBtnFull = document.getElementById('amMenuBtnFull');
const amMenuBtnShare = document.getElementById('amMenuBtnShare');
const amCrossfadeBadge = document.getElementById('amCrossfadeBadge') || document.getElementById('amDjBadge');
const amDjBadge = amCrossfadeBadge;
const btnBottomCrossfade = document.getElementById('btnBottomCrossfade') || document.getElementById('btnBottomDj');
const btnBottomDj = btnBottomCrossfade;
const btnPlayerMoreLeft = document.getElementById('btnPlayerMoreLeft');

const LYRICS_OFFSET_STORAGE_KEY = 'vice_lyrics_offset_v1';
const lyricsManualOffsets = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(LYRICS_OFFSET_STORAGE_KEY) || '{}');
    return (raw && typeof raw === 'object') ? raw : {};
  } catch (_) { return {}; }
})();

const appleMusicState = {
  isOpen: false,
  activeTab: 'cover', // 'cover' | 'lyrics'
  trackKey: null,
  currentMotion: null,
  lyrics: [], // [ { time: number, text: string, el: HTMLElement } ]
  lyricsMetaDur: 0,
  lyricsTrackVideoTitle: '',
  manualOffsetSec: 0,
  activeLyricIndex: -1,
  isFetchingLyrics: false
};
let lyricsSyncRafId = null;
let lyricsAnchorMediaTime = 0;
let lyricsAnchorPerfTs = 0;
let lyricsLastSourceTime = -1;

function getCurrentMediaTimeRaw() {
  const isYtMode = (state.playbackSource === 'full' || state.playbackSource === 'full_yt') && ytPlayer && typeof ytPlayer.getCurrentTime === 'function';
  const t = isYtMode
    ? (ytPlayer.getCurrentTime() || 0)
    : (state.audio ? state.audio.currentTime || 0 : 0);
  return Number.isFinite(t) && t >= 0 ? t : 0;
}

function updateLyricsOffsetUi() {
  const el = document.getElementById('amLyricsOffsetReset');
  if (!el) return;
  const v = Number(appleMusicState.manualOffsetSec) || 0;
  el.textContent = `${v > 0 ? '+' : ''}${v.toFixed(1)}s`;
}

function adjustLyricsManualOffset(delta) {
  const tk = appleMusicState.trackKey;
  if (!tk) return;
  const next = delta === 0 ? 0 : Math.max(-15, Math.min(15, Math.round(((appleMusicState.manualOffsetSec || 0) + delta) * 10) / 10));
  appleMusicState.manualOffsetSec = next;
  if (next === 0) delete lyricsManualOffsets[tk];
  else lyricsManualOffsets[tk] = next;
  try { localStorage.setItem(LYRICS_OFFSET_STORAGE_KEY, JSON.stringify(lyricsManualOffsets)); } catch (_) {}
  updateLyricsOffsetUi();
  updateLyricsSync(getCurrentMediaTimeRaw());
}

function resetLyricsClockAnchor(rawTime) {
  lyricsAnchorMediaTime = Number.isFinite(rawTime) && rawTime >= 0 ? rawTime : getCurrentMediaTimeRaw();
  lyricsAnchorPerfTs = performance.now();
  lyricsLastSourceTime = lyricsAnchorMediaTime;
}

function startLyricsSyncTicker() {
  stopLyricsSyncTicker();
  if (!appleMusicState.isOpen || appleMusicState.activeTab !== 'lyrics') return;
  resetLyricsClockAnchor(getCurrentMediaTimeRaw());

  const tick = (now) => {
    lyricsSyncRafId = null;
    if (!appleMusicState.isOpen || appleMusicState.activeTab !== 'lyrics' || document.hidden) return;
    if (state.isPlaying && appleMusicState.lyrics && appleMusicState.lyrics.length > 0) {
      const raw = getCurrentMediaTimeRaw();
      const speed = state.currentSpeed || 1;
      if (Math.abs(raw - lyricsLastSourceTime) > 0.005) {
        // Re-anclar reloj cuando el motor reporta un tiempo nuevo (evita saltos hacia atrás o drift en iframe YT)
        const expected = lyricsAnchorMediaTime + ((now - lyricsAnchorPerfTs) / 1000) * speed;
        if (Math.abs(raw - expected) > 0.35 || raw < expected - 0.15) {
          lyricsAnchorMediaTime = raw;
          lyricsAnchorPerfTs = now;
        } else {
          // Suavizado ligero para absorber el jitter de postMessage de YouTube
          lyricsAnchorMediaTime = expected + (raw - expected) * 0.35;
          lyricsAnchorPerfTs = now;
        }
        lyricsLastSourceTime = raw;
      }
      const smoothTime = lyricsAnchorMediaTime + ((now - lyricsAnchorPerfTs) / 1000) * speed;
      updateLyricsSync(smoothTime);
    }
    lyricsSyncRafId = requestAnimationFrame(tick);
  };
  lyricsSyncRafId = requestAnimationFrame(tick);
}

function stopLyricsSyncTicker() {
  if (lyricsSyncRafId !== null) {
    cancelAnimationFrame(lyricsSyncRafId);
    lyricsSyncRafId = null;
  }
}

// Re-encuadrar automáticamente el video editorial al rotar el teléfono o redimensionar PC
try {
  const _motionViewportMq = window.matchMedia('(max-width: 768px), (max-aspect-ratio: 1/1)');
  const _onViewportChange = () => {
    if (appleMusicState.isOpen && appleMusicState.currentMotion?.hasMotion) {
      applyMotionStreamsForViewport(appleMusicState.currentMotion);
    }
  };
  if (typeof _motionViewportMq.addEventListener === 'function') {
    _motionViewportMq.addEventListener('change', _onViewportChange);
  }
} catch (_) {}

// ========================================================
// MOTOR CLIENT-SIDE DEEZER JSONP (SIN RESTRICCIÓN DE NUBE)
// ========================================================
function fetchDeezerJsonp(endpoint) {
  return new Promise((resolve) => {
    const callbackName = 'dz_cb_' + Math.random().toString(36).substring(2, 9);
    const script = document.createElement('script');
    const separator = endpoint.includes('?') ? '&' : '?';
    script.src = `https://api.deezer.com${endpoint}${separator}output=jsonp&callback=${callbackName}`;
    
    const timeout = setTimeout(() => {
      cleanup();
      resolve(null);
    }, 4500);

    function cleanup() {
      clearTimeout(timeout);
      delete window[callbackName];
      if (script.parentNode) script.parentNode.removeChild(script);
    }

    window[callbackName] = function(data) {
      cleanup();
      resolve(data);
    };

    script.onerror = function() {
      cleanup();
      resolve(null);
    };

    document.head.appendChild(script);
  });
}

// ========================================================
// MOTOR YOUTUBE IFRAME (AUDIO COMPLETO EN SEGUNDO PLANO)
// ========================================================
let ytPlayer = null;
let ytFadePlayer = null;
let ytReady = false;
let ytFadeReady = false;
let ytInitializing = false;
let ytFadeInitializing = false;
let ytFadeIsPlaying = false;
let ytProgressInterval = null;
let ytPendingVideoId = null;
let pendingFadeInMs = 0;
let fadeInInterval = null;
const videoIdMemoryCache = new Map();

function initYtFadePlayer() {
  if (IS_MOBILE_WEBKIT || ytFadePlayer || ytFadeInitializing) return;
  const slotB = document.getElementById('ytPlayerSlotB');
  if (!slotB || !window.YT || typeof window.YT.Player !== 'function') return;
  ytFadeInitializing = true;
  try {
    const p = new YT.Player('ytPlayerSlotB', {
      height: '200',
      width: '300',
      playerVars: {
        autoplay: 0,
        controls: 0,
        disablekb: 1,
        fs: 0,
        modestbranding: 1,
        rel: 0,
        playsinline: 1,
        enablejsapi: 1
      },
      events: {
        onReady: () => {
          ytFadeReady = true;
          ytFadeInitializing = false;
        },
        onStateChange: (ev) => onYtStateChange(ev, p),
        onError: (ev) => {
          if (p === ytPlayer) handleYtPlayerError(ev);
        }
      }
    });
    ytFadePlayer = p;
  } catch (_) {
    ytFadeInitializing = false;
  }
}

async function handleYtPlayerError(err) {
  console.warn('[YouTube Error Code]', err.data);
  if (!state.currentTrack || (state.playbackSource !== 'full' && state.playbackSource !== 'full_yt')) {
    return;
  }
  if (state.currentTrack && Array.isArray(state.currentTrack.alternativeVideoIds) && state.currentTrack.alternativeVideoIds.length > 0) {
    const nextVideoId = state.currentTrack.alternativeVideoIds.shift();
    state.currentTrack.videoId = nextVideoId;
    try {
      if (ytPlayer && typeof ytPlayer.loadVideoById === 'function') {
        if (typeof ytPlayer.unMute === 'function') ytPlayer.unMute();
        if (typeof ytPlayer.setVolume === 'function') ytPlayer.setVolume(100);
        ytPlayer.loadVideoById(nextVideoId);
        ytPlayer.playVideo();
        return;
      }
    } catch (_) {}
  }
  if (state.currentTrack && !state.currentTrack._triedReResolve) {
    state.currentTrack._triedReResolve = true;
    const trk = state.currentTrack;
    try {
      const r = await fetch(`/api/fullaudio?q=${encodeURIComponent((trk.artist || '') + ' ' + (trk.title || ''))}&artist=${encodeURIComponent(trk.artist || '')}&title=${encodeURIComponent(trk.title || '')}&duration=${encodeURIComponent(trk.duration || 0)}`);
      const d = await r.json();
      if (d && d.videoId && d.videoId !== trk.videoId) {
        trk.videoId = d.videoId;
        trk.alternativeVideoIds = Array.isArray(d.alternatives) ? d.alternatives : [];
        if (ytPlayer && typeof ytPlayer.loadVideoById === 'function') {
          if (typeof ytPlayer.unMute === 'function') ytPlayer.unMute();
          if (typeof ytPlayer.setVolume === 'function') ytPlayer.setVolume(100);
          ytPlayer.loadVideoById(d.videoId);
          ytPlayer.playVideo();
          return;
        }
      }
    } catch (_) {}
  }
  showToast('⚠️ No se encontró stream sin restricción para esta pista.');
}

function initYtPlayer() {
  if (ytPlayer || ytInitializing) return;
  const slot = document.getElementById('ytPlayerSlot');
  if (!slot) return;
  if (!window.YT || typeof window.YT.Player !== 'function') return;

  ytInitializing = true;
  try {
    const p = new YT.Player('ytPlayerSlot', {
      height: '200',
      width: '300',
      playerVars: {
        autoplay: 1,
        controls: 0,
        disablekb: 1,
        fs: 0,
        modestbranding: 1,
        rel: 0,
        playsinline: 1,
        enablejsapi: 1
      },
      events: {
        onReady: (event) => {
          ytReady = true;
          ytInitializing = false;
          console.log('[YouTube Player] Motor de Audio Oficial Activo');
          initYtFadePlayer();
          if (ytPendingVideoId) {
            const pending = ytPendingVideoId;
            ytPendingVideoId = null;
            try {
              if (typeof event.target.unMute === 'function') event.target.unMute();
              if (typeof event.target.setVolume === 'function') event.target.setVolume(100);
              event.target.loadVideoById(pending);
              event.target.playVideo();
              setPlayingState(true);
              startYtProgress();
            } catch (err) {
              console.warn('[YouTube onReady] Error iniciando pista:', err);
            }
          } else if (!state.currentTrack && state.userPlaylist && state.userPlaylist[0]) {
            const firstVid = state.userPlaylist[0].videoId || state.userPlaylist[0].video_id;
            if (firstVid && typeof event.target.cueVideoById === 'function') {
              try { event.target.cueVideoById(firstVid); } catch (_) {}
            }
          }
        },
        onStateChange: (ev) => onYtStateChange(ev, p),
        onError: (ev) => {
          if (p === ytPlayer) handleYtPlayerError(ev);
        }
      }
    });
    ytPlayer = p;
  } catch (err) {
    ytInitializing = false;
    console.warn('[initYtPlayer error]', err);
  }
}

function ensureYtPlayerReady() {
  if (ytPlayer || ytInitializing) return;
  if (window.YT && typeof window.YT.Player === 'function') {
    initYtPlayer();
  } else {
    setTimeout(ensureYtPlayerReady, 200);
  }
}

window.onYouTubeIframeAPIReady = initYtPlayer;
ensureYtPlayerReady();

function onYtStateChange(event, playerRef) {
  if (playerRef && playerRef === ytFadePlayer) {
    ytFadeIsPlaying = (event.data === 1);
    return;
  }
  if (playerRef && playerRef !== ytPlayer) return;
  if (state.playbackSource !== 'full' && state.playbackSource !== 'full_yt') return;

  if (event.data === 1) { // PLAYING
    if (state.audio && !state.audio.paused && !state.isCrossfading) {
      try {
        state.audio.pause();
        state.audio.currentTime = 0;
      } catch (_) {}
    }
    if (pendingFadeInMs > 0 && ytPlayer && typeof ytPlayer.setVolume === 'function') {
      const ms = pendingFadeInMs;
      pendingFadeInMs = 0;
      runVolumeFadeInYt(ytPlayer, ms);
    }
    setPlayingState(true);
    startYtProgress();
    if (state.currentTrack) updateMediaSession(state.currentTrack);
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
  } else if (event.data === 2) { // PAUSED
    if (!state.isCrossfading) {
      setPlayingState(false);
      stopYtProgress();
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
    }
  } else if (event.data === 0) { // ENDED
    if (state.isCrossfading) {
      const fadeNativeReady = state.nextQueuedMode === 'native' && state.fadeAudio && (state.fadeAudio.src || state.fadeAudio._hlsInstance) && !state.fadeAudio.paused;
      const fadeYtReady = state.nextQueuedMode === 'yt_dual' && ytFadePlayer && ytFadeIsPlaying;
      if (fadeNativeReady || fadeYtReady) {
        completeCrossfade();
        return;
      }
      // Jamás tragar ENDED si el fade quedó a medias o en pestaña en segundo plano
      cancelCrossfade();
    }
    setPlayingState(false);
    stopYtProgress();
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none';
    currentTimeLabel.innerText = '00:00';
    progressFill.style.width = '0%';
    progressThumb.style.left = '0%';
    // Avanzar de inmediato sin setTimeout (los navegadores frenan timers en segundo plano)
    playNextTrack();
  }
}

let lastYtCurLabel = '';
let lastYtDurLabel = '';
let lastMediaPosPushTs = 0;

function startYtProgress() {
  stopYtProgress();
  lastYtCurLabel = '';
  lastYtDurLabel = '';
  ytProgressInterval = setInterval(() => {
    if (!ytPlayer || typeof ytPlayer.getCurrentTime !== 'function') return;
    const rawCur = ytPlayer.getCurrentTime();
    let rawDur = ytPlayer.getDuration();
    if (!Number.isFinite(rawDur) || rawDur <= 0) {
      rawDur = (state.currentTrack && state.currentTrack.duration) || 0;
    }
    const cur = (Number.isFinite(rawCur) && rawCur > 0) ? rawCur : 0;
    const dur = (Number.isFinite(rawDur) && rawDur > 0) ? rawDur : 0;

    const curFmt = formatTime(cur);
    const durFmt = dur > 0 ? formatTime(dur) : '00:00';
    if (curFmt !== lastYtCurLabel) {
      lastYtCurLabel = curFmt;
      currentTimeLabel.innerText = curFmt;
    }
    if (durFmt !== lastYtDurLabel) {
      lastYtDurLabel = durFmt;
      totalTimeLabel.innerText = durFmt;
    }
    if (dur > 0) {
      const pct = Math.min(100, Math.max(0, (cur / dur) * 100));
      progressFill.style.width = `${pct}%`;
      progressThumb.style.left = `${pct}%`;
      const nowTs = Date.now();
      if (nowTs - lastMediaPosPushTs >= 1500) {
        lastMediaPosPushTs = nowTs;
        updateMediaSessionPosition(cur, dur);
      }
    }

    updateAppleMusicProgress(cur, dur);
    checkAndTriggerCrossfade();

    if (state.currentTrack && 'mediaSession' in navigator) {
      if (!navigator.mediaSession.metadata || navigator.mediaSession.metadata.title !== state.currentTrack.title) {
        updateMediaSession(state.currentTrack);
      }
    }
  }, 250);
}

function stopYtProgress() {
  if (ytProgressInterval) {
    clearInterval(ytProgressInterval);
    ytProgressInterval = null;
  }
}

// ========================================================
// SISTEMA DE AUTENTICACIÓN VIP (ADMIN / ADMIN)
// ========================================================
const AUTH_STORAGE_KEY = 'vice_vip_session_v1';
let pendingPostAuthAction = null;

function getAuthUser() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) {
      // Auto-sesión VIP Admin permanente para que móvil y PC sincronicen la misma playlist sin pedir login
      const defaultSession = { user: 'admin', role: 'VIP Admin', is_vip: 1 };
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(defaultSession));
      return defaultSession;
    }
    const session = JSON.parse(raw);
    if (session && session.user) {
      return session;
    }
  } catch (e) {
    console.error('Error al leer sesión VIP:', e);
  }
  return { user: 'admin', role: 'VIP Admin', is_vip: 1 };
}

function isUserLoggedIn() {
  return !!getAuthUser();
}

function updateAuthUI() {
  const user = getAuthUser();
  const btnOpenLogin = document.getElementById('btnOpenLogin');
  const authUserInfo = document.getElementById('authUserInfo');
  const authUserName = document.getElementById('authUserName');

  if (user) {
    if (btnOpenLogin) btnOpenLogin.classList.add('hidden');
    if (authUserInfo) authUserInfo.classList.remove('hidden');
    if (authUserName) authUserName.textContent = user.user || 'admin';
  } else {
    if (btnOpenLogin) btnOpenLogin.classList.remove('hidden');
    if (authUserInfo) authUserInfo.classList.add('hidden');
  }
  refreshVipHeaderUI();
}

// ========================================================
// GESTIÓN DE CUENTA VIP AUTORIZADA (SIN PASARELAS DE PAGO)
// ========================================================
function openVipModal() {}
function closeVipModal() {}
async function refreshVipHeaderUI() {}

function openLoginModal(subtitle = null, onLoginSuccess = null) {
  pendingPostAuthAction = (typeof onLoginSuccess === 'function') ? onLoginSuccess : null;
  const modal = document.getElementById('loginModal');
  const subtitleEl = document.getElementById('loginModalSubtitle');
  const alertEl = document.getElementById('loginAlert');
  const userInput = document.getElementById('loginUsername');
  const pwdInput = document.getElementById('loginPassword');
  const accessCodeInput = document.getElementById('loginAccessCode');

  if (alertEl) {
    alertEl.classList.add('hidden');
    alertEl.textContent = '';
  }
  if (subtitleEl && subtitle) {
    subtitleEl.textContent = subtitle;
  } else if (subtitleEl) {
    subtitleEl.textContent = 'Accede con tu cuenta VIP para descargar MP3 a 320 kbps y discografías completas.';
  }

  if (userInput) userInput.value = '';
  if (pwdInput) pwdInput.value = '';
  if (accessCodeInput) accessCodeInput.value = '';

  if (modal) {
    modal.classList.remove('hidden');
    setTimeout(() => {
      if (userInput) userInput.focus();
    }, 120);
  }
}

function closeLoginModal() {
  const modal = document.getElementById('loginModal');
  if (modal) modal.classList.add('hidden');
}

async function handleLoginSubmit(e) {
  if (e) e.preventDefault();
  const userInput = document.getElementById('loginUsername');
  const pwdInput = document.getElementById('loginPassword');
  const accessCodeInput = document.getElementById('loginAccessCode');
  const alertEl = document.getElementById('loginAlert');
  const btnSubmit = document.getElementById('btnLoginSubmit');
  const btnText = document.getElementById('loginBtnText');
  const spinner = document.getElementById('loginBtnSpinner');

  const username = (userInput ? userInput.value : '').trim();
  const password = (pwdInput ? pwdInput.value : '').trim();
  const accessCode = (accessCodeInput ? accessCodeInput.value : '').trim();
  const isReg = state.authMode === 'register';

  if (!username || !password) {
    if (alertEl) {
      alertEl.textContent = 'Por favor ingresa usuario y contraseña.';
      alertEl.classList.remove('hidden');
    }
    return;
  }

  if (isReg && !accessCode) {
    if (alertEl) {
      alertEl.textContent = 'Por favor ingresa el código de acceso para registrarte.';
      alertEl.classList.remove('hidden');
    }
    return;
  }

  if (btnSubmit) btnSubmit.disabled = true;
  if (btnText) btnText.textContent = 'VERIFICANDO...';
  if (spinner) spinner.classList.remove('hidden');
  if (alertEl) alertEl.classList.add('hidden');

  try {
    const targetEndpoint = isReg ? '/api/register' : '/api/login';
    let data = null;
    try {
      const payload = isReg ? { username, password, accessCode } : { username, password };
      const res = await fetch(targetEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      data = await res.json();
    } catch (netErr) {
      // Fallback si la petición de red falla momentáneamente
      if (!isReg && username === 'admin' && password === 'admin') {
        data = { success: true, user: 'admin', role: 'VIP Admin' };
      } else {
        data = { success: false, error: 'Error de conexión con el servidor.' };
      }
    }

    if (data && data.success) {
      const session = {
        user: data.user || username,
        role: data.role || (isReg ? 'VIP Member' : 'VIP Admin'),
        token: data.token || 'vice_vip_admin_token_2026',
        timestamp: Date.now()
      };
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
      updateAuthUI();
      closeLoginModal();
      showToast(isReg ? `🎉 ¡Cuenta creada con éxito! Bienvenido, VIP ${session.user}.` : `👑 ¡Sesión iniciada con éxito! Bienvenido, VIP ${session.user}.`);

      loadUserPlaylist();

      if (pendingPostAuthAction) {
        const action = pendingPostAuthAction;
        pendingPostAuthAction = null;
        try {
          action();
        } catch (actErr) {
          console.error('Error al ejecutar descarga tras login:', actErr);
        }
      }
    } else {
      if (alertEl) {
        alertEl.textContent = (data && data.error) || (isReg ? 'No se pudo crear la cuenta.' : 'Usuario o contraseña incorrectos.');
        alertEl.classList.remove('hidden');
      }
    }
  } catch (err) {
    if (alertEl) {
      alertEl.textContent = 'Error al comunicarse con el servidor.';
      alertEl.classList.remove('hidden');
    }
  } finally {
    if (btnSubmit) btnSubmit.disabled = false;
    if (btnText) btnText.textContent = state.authMode === 'register' ? 'REGISTRARME GRATIS' : 'INGRESAR AL SISTEMA';
    if (spinner) spinner.classList.add('hidden');
  }
}

function handleLogout() {
  localStorage.removeItem(AUTH_STORAGE_KEY);
  updateAuthUI();
  loadUserPlaylist();
  showToast('🔒 Sesión cerrada. Se requerirá login para descargar.');
}

// ========================================================
// ENRUTADOR SPA CON HISTORIAL DEL NAVEGADOR (ATRÁS / ADELANTE)
// ========================================================
let isApplyingHistory = false;
let lastSearchQueryNav = '';

function buildNavHash(nav) {
  if (!nav || !nav.view || nav.view === 'home') return '#/home';
  if (nav.view === 'playlist') return '#/playlist';
  if (nav.view === 'search') {
    const mode = nav.mode === 'tracks' ? 'tracks' : 'albums';
    const q = (nav.query || '').trim();
    return `#/search?mode=${encodeURIComponent(mode)}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
  }
  if (nav.view === 'album' && nav.albumId) return `#/album/${encodeURIComponent(String(nav.albumId))}`;
  if (nav.view === 'artist' && nav.artistName) return `#/artist/${encodeURIComponent(String(nav.artistName))}`;
  if (nav.view === 'player') return '#/player';
  return '#/home';
}

function parseNavHash(hashStr) {
  const raw = (hashStr || '').replace(/^#/, '');
  if (!raw || raw === '/' || raw === '/home') return { view: 'home' };
  if (raw === '/playlist') return { view: 'playlist' };
  if (raw === '/player') return { view: 'player' };
  if (raw.startsWith('/search')) {
    const qs = raw.includes('?') ? raw.slice(raw.indexOf('?') + 1) : '';
    const sp = new URLSearchParams(qs);
    return {
      view: 'search',
      mode: sp.get('mode') === 'tracks' ? 'tracks' : 'albums',
      query: sp.get('q') || ''
    };
  }
  if (raw.startsWith('/album/')) {
    const id = decodeURIComponent(raw.slice(7));
    if (id) return { view: 'album', albumId: id };
  }
  if (raw.startsWith('/artist/')) {
    const name = decodeURIComponent(raw.slice(8));
    if (name) return { view: 'artist', artistName: name };
  }
  return { view: 'home' };
}

function navEquals(a, b) {
  if (!a || !b) return false;
  return a.view === b.view
    && (a.mode || '') === (b.mode || '')
    && (a.query || '') === (b.query || '')
    && String(a.albumId || '') === String(b.albumId || '')
    && (a.artistName || '') === (b.artistName || '');
}

function pushNavState(nav, replace = false) {
  if (isApplyingHistory || !nav || !nav.view) return;
  const cur = window.history.state;
  const hash = buildNavHash(nav);
  if (!replace && navEquals(cur, nav)) return;
  const nextIdx = replace
    ? (typeof cur?.idx === 'number' ? cur.idx : 0)
    : ((typeof cur?.idx === 'number' ? cur.idx : 0) + 1);
  const entry = { ...nav, idx: nextIdx };
  try {
    if (replace) window.history.replaceState(entry, '', hash);
    else window.history.pushState(entry, '', hash);
  } catch (_) {
    try { window.location.hash = hash; } catch (_) {}
  }
}

function applyNavState(nav) {
  if (!nav || !nav.view) nav = { view: 'home' };
  isApplyingHistory = true;
  try {
    if (nav.view === 'player') {
      if (state.currentTrack) {
        openAppleMusicModal({ fromHistory: true });
      } else {
        switchViewMode('home', { fromHistory: true });
        try { window.history.replaceState({ view: 'home', idx: typeof nav.idx === 'number' ? nav.idx : 0 }, '', '#/home'); } catch (_) {}
      }
      return;
    }

    if (appleMusicState.isOpen) {
      closeAppleMusicModal({ fromHistory: true });
    }

    if (nav.view === 'home') {
      switchViewMode('home', { fromHistory: true });
    } else if (nav.view === 'playlist') {
      switchViewMode('playlist', { fromHistory: true });
    } else if (nav.view === 'search') {
      const targetMode = nav.mode === 'tracks' ? 'tracks' : 'albums';
      const q = (nav.query || '').trim();
      if (searchInput) searchInput.value = q;
      state.currentMode = targetMode;
      const playlistSection = document.getElementById('playlistSection');
      const tabPlaylist = document.getElementById('tabPlaylist');
      const artistDetailView = document.getElementById('artistDetailView');
      if (artistDetailView) artistDetailView.classList.add('hidden');
      if (albumDetailView) albumDetailView.classList.add('hidden');
      if (homeSection) homeSection.classList.add('hidden');
      if (playlistSection) playlistSection.classList.add('hidden');
      if (tabPlaylist) tabPlaylist.classList.remove('active');
      if (tabHome) tabHome.classList.remove('active');
      if (tabAlbums) tabAlbums.classList.toggle('active', targetMode === 'albums');
      if (tabTracks) tabTracks.classList.toggle('active', targetMode === 'tracks');
      if (catalogSection) catalogSection.classList.remove('hidden');
      if (q) {
        if (resultsTitle) resultsTitle.innerText = targetMode === 'albums' ? 'ÁLBUMES DISPONIBLES' : 'PISTAS IDENTIFICADAS';
        performSearch(q, { fromHistory: true });
      } else {
        loadVariedColombiaDiscovery(targetMode, { fromHistory: true });
      }
    } else if (nav.view === 'album' && nav.albumId) {
      openAlbumDetail(nav.albumId, { fromHistory: true });
    } else if (nav.view === 'artist' && nav.artistName) {
      openArtistProfile(nav.artistName, { fromHistory: true });
    } else {
      switchViewMode('home', { fromHistory: true });
    }
  } finally {
    isApplyingHistory = false;
  }
}

function navigateBackOr(fallbackNav) {
  const curIdx = window.history.state?.idx;
  if (typeof curIdx === 'number' && curIdx > 0) {
    window.history.back();
  } else {
    const target = fallbackNav || { view: 'home' };
    applyNavState(target);
    pushNavState(target, true);
  }
}

window.addEventListener('popstate', (e) => {
  const target = (e.state && e.state.view) ? e.state : parseNavHash(window.location.hash);
  applyNavState(target);
});

// ========================================================
// INICIALIZACIÓN
// ========================================================
document.addEventListener('DOMContentLoaded', () => {
  setupEventListeners();
  initYtPlayer();
  updateAuthUI();
  loadUserPlaylist();
  updateClockIndicator();
  setInterval(updateClockIndicator, 30000);
  startVisualizer();
  loadHomeContent();

  const initialNav = parseNavHash(window.location.hash);
  if (initialNav.view === 'player') {
    const cleanHome = { view: 'home', idx: 0 };
    try { window.history.replaceState(cleanHome, '', '#/home'); } catch (_) {}
    applyNavState(cleanHome);
  } else {
    try { window.history.replaceState({ ...initialNav, idx: 0 }, '', buildNavHash(initialNav)); } catch (_) {}
    applyNavState(initialNav);
  }

  // Sincronizar etiqueta de versión dinámica sin caché
  fetch('/api/version?t=' + Date.now()).then(r => r.json()).then(data => {
    if (data && data.version) {
      const badge = document.getElementById('versionBadge');
      if (badge) badge.textContent = `v${data.version}`;
    }
  }).catch(() => {});
});

function setupEventListeners() {
  if (tabHome) tabHome.addEventListener('click', () => switchViewMode('home'));
  const tabPlaylist = document.getElementById('tabPlaylist');
  if (tabPlaylist) tabPlaylist.addEventListener('click', () => switchViewMode('playlist'));
  tabAlbums.addEventListener('click', () => switchViewMode('albums'));
  tabTracks.addEventListener('click', () => switchViewMode('tracks'));

  setupPlaylistControls();
  setupDownloadConfirmHandlers();
  setupQueueHandlers();
  setupBatchActionBarHandlers();

  searchBtn.addEventListener('click', () => performSearch(searchInput.value));
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') performSearch(searchInput.value);
  });

  searchInput.addEventListener('paste', () => {
    setTimeout(() => performSearch(searchInput.value), 100);
  });

  // Chips sugeridos: Más buscados de Colombia
  document.querySelectorAll('.chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const q = chip.getAttribute('data-query');
      searchInput.value = q;
      performSearch(q);
    });
  });

  // Botón Volver de la vista de Álbum
  btnBackToAlbums.addEventListener('click', () => {
    const fallback = state.currentMode === 'playlist'
      ? { view: 'playlist' }
      : (state.currentMode === 'albums' || state.currentMode === 'tracks'
        ? { view: 'search', mode: state.currentMode, query: lastSearchQueryNav || searchInput.value.trim() || '' }
        : { view: 'home' });
    navigateBackOr(fallback);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Botón Volver de la vista de Artista
  const btnBackFromArtist = document.getElementById('btnBackFromArtist');
  if (btnBackFromArtist) {
    btnBackFromArtist.addEventListener('click', () => {
      const fallback = state.previousMode === 'playlist'
        ? { view: 'playlist' }
        : ((state.previousMode === 'albums' || state.previousMode === 'tracks')
          ? { view: 'search', mode: state.previousMode, query: lastSearchQueryNav || searchInput.value.trim() || '' }
          : { view: 'home' });
      navigateBackOr(fallback);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  // Clic en el nombre del artista en la barra fija (manejado individualmente por pastillas .artist-clickable-pill)

  // Botón Escuchar Canción Completa en la barra fija
  if (btnPlayFullSong) {
    btnPlayFullSong.addEventListener('click', () => {
      if (state.currentTrack) {
        playFullSong(state.currentTrack.artist, state.currentTrack.title, state.currentTrack.cover, state.currentTrack.album, state.currentTrack.duration, state.currentTrack.preview);
      } else {
        showToast('Selecciona primero una canción para escucharla completa.');
      }
    });
  }

  // Botón Descargar MP3 320 en la barra fija
  const btnPlayerDlMp3 = document.getElementById('btnPlayerDlMp3');
  if (btnPlayerDlMp3) {
    btnPlayerDlMp3.addEventListener('click', () => {
      if (state.currentTrack) {
        confirmDownloadSong(state.currentTrack);
      } else {
        showToast('Selecciona primero una canción para descargar en MP3 320.');
      }
    });
  }

  // Botones movil en btn-group (📥 y 🎧)
  const btnPlayerDlMp3Mobile = document.getElementById('btnPlayerDlMp3Mobile');
  if (btnPlayerDlMp3Mobile) {
    btnPlayerDlMp3Mobile.addEventListener('click', () => {
      if (state.currentTrack) {
        confirmDownloadSong(state.currentTrack);
      } else {
        showToast('Selecciona primero una canción para descargar en MP3.');
      }
    });
  }
  const btnPlayFullSongMobile = document.getElementById('btnPlayFullSongMobile');
  if (btnPlayFullSongMobile) {
    btnPlayFullSongMobile.addEventListener('click', () => {
      if (state.currentTrack) {
        playFullSong(state.currentTrack.artist, state.currentTrack.title, state.currentTrack.cover, state.currentTrack.album, state.currentTrack.duration, state.currentTrack.preview);
      } else {
        showToast('Selecciona primero una cancion para escucharla completa.');
      }
    });
  }

  // Botón de Velocidad (tap corto alterna; mantener presionado o clic derecho abre barra deslizante)
  if (btnSpeed) {
    bindSpeedLongPress(btnSpeed);
    btnSpeed.addEventListener('click', () => {
      if (btnSpeed._suppressNextClick) {
        btnSpeed._suppressNextClick = false;
        return;
      }
      cyclePlaybackSpeed();
    });
  }

  // Reproductor Controles Fijos
  btnPlayPause.addEventListener('click', togglePlayPause);
  
  btnBackward.addEventListener('click', () => {
    playPreviousTrack();
  });

  btnForward.addEventListener('click', () => {
    playNextTrack();
  });

  if (btnBottomCrossfade) {
    btnBottomCrossfade.addEventListener('click', () => {
      toggleCrossfade();
    });
  }

  progressTrack.addEventListener('click', (e) => {
    const rect = progressTrack.getBoundingClientRect();
    const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));

    if ((state.playbackSource === 'full' || state.playbackSource === 'full_yt') && ytPlayer && typeof ytPlayer.getDuration === 'function') {
      cancelCrossfade();
      const dur = ytPlayer.getDuration();
      if (dur > 0) {
        ytPlayer.seekTo(pos * dur, true);
        updateMediaSessionPosition(pos * dur, dur);
      }
    } else if (state.audio.duration) {
      cancelCrossfade();
      state.audio.currentTime = pos * state.audio.duration;
      updateMediaSessionPosition(state.audio.currentTime, state.audio.duration);
    }
  });

  // Dual Audio Engine: Vincular eventos a ambos elementos A y B para crossfade ininterrumpido
  setupAudioElementListeners(state.audioA);
  setupAudioElementListeners(state.audioB);

  // Eventos de Autenticación VIP
  const btnOpenLogin = document.getElementById('btnOpenLogin');
  if (btnOpenLogin) btnOpenLogin.addEventListener('click', () => openLoginModal());

  const btnCloseLoginModal = document.getElementById('btnCloseLoginModal');
  if (btnCloseLoginModal) btnCloseLoginModal.addEventListener('click', closeLoginModal);

  const loginModalBackdrop = document.getElementById('loginModalBackdrop');
  if (loginModalBackdrop) loginModalBackdrop.addEventListener('click', closeLoginModal);

  const loginForm = document.getElementById('loginForm');
  if (loginForm) loginForm.addEventListener('submit', handleLoginSubmit);

  const btnLogout = document.getElementById('btnLogout');
  if (btnLogout) btnLogout.addEventListener('click', handleLogout);

  const btnTogglePassword = document.getElementById('btnTogglePassword');
  if (btnTogglePassword) {
    btnTogglePassword.addEventListener('click', () => {
      const pwdInput = document.getElementById('loginPassword');
      if (!pwdInput) return;
      if (pwdInput.type === 'password') {
        pwdInput.type = 'text';
        btnTogglePassword.textContent = '🙈';
      } else {
        pwdInput.type = 'password';
        btnTogglePassword.textContent = '👁️';
      }
    });
  }

  const btnToggleAccessCode = document.getElementById('btnToggleAccessCode');
  if (btnToggleAccessCode) {
    btnToggleAccessCode.addEventListener('click', () => {
      const codeInput = document.getElementById('loginAccessCode');
      if (!codeInput) return;
      if (codeInput.type === 'password') {
        codeInput.type = 'text';
        btnToggleAccessCode.textContent = '🙈';
      } else {
        codeInput.type = 'password';
        btnToggleAccessCode.textContent = '👁️';
      }
    });
  }

  // Descargas y acceso controlados por cuenta VIP autorizada (sin cobros ni pasarelas de pago)

  // ========================================================
  // EVENTOS REPRODUCTOR APPLE MUSIC (FULLSCREEN / MODAL)
  // ========================================================
  if (btnOpenAppleMusic) {
    btnOpenAppleMusic.addEventListener('click', openAppleMusicModal);
  }
  if (playerCoverWrapper) {
    playerCoverWrapper.addEventListener('click', openAppleMusicModal);
  }
  const playerTrackEl = document.querySelector('.player-track');
  if (playerTrackEl) {
    playerTrackEl.addEventListener('click', (e) => {
      if (e.target.closest('#playerArtist')) return; // No interceptar clic en artista
      openAppleMusicModal();
    });
  }

  if (btnMinimizeAm) {
    btnMinimizeAm.addEventListener('click', () => {
      if (window.history.state?.view === 'player' && (window.history.state?.idx || 0) > 0) {
        window.history.back();
      } else {
        closeAppleMusicModal();
      }
    });
  }
  if (btnAmTabCover) {
    btnAmTabCover.addEventListener('click', () => switchAppleMusicTab('cover'));
  }
  if (btnAmTabLyrics) {
    btnAmTabLyrics.addEventListener('click', () => switchAppleMusicTab('lyrics'));
  }
  if (amBtnPlayPause) {
    amBtnPlayPause.addEventListener('click', togglePlayPause);
  }
  if (amBtnBackward) {
    amBtnBackward.addEventListener('click', () => playPreviousTrack());
  }
  if (amBtnForward) {
    amBtnForward.addEventListener('click', () => playNextTrack());
  }
  if (amBtnSpeed) {
    bindSpeedLongPress(amBtnSpeed);
    amBtnSpeed.addEventListener('click', () => {
      if (amBtnSpeed._suppressNextClick) {
        amBtnSpeed._suppressNextClick = false;
        return;
      }
      cyclePlaybackSpeed();
    });
  }
  initSpeedPopoverEvents();
  if (amBtnMore) {
    amBtnMore.addEventListener('click', (e) => {
      e.stopPropagation();
      openMoreMenu(amBtnMore);
    });
  }
  if (btnPlayerMoreLeft) {
    btnPlayerMoreLeft.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.currentTrack) {
        openTrackContextMenu(state.currentTrack, e.currentTarget);
      } else {
        showToast('Selecciona primero una pista de audio.');
      }
    });
  }
  if (amMenuBackdrop) {
    amMenuBackdrop.addEventListener('click', closeMoreMenu);
  }
  // PC: mostrar todo al entrar el cursor encima del reproductor en video y ocultar apenas salga
  if (appleMusicModal) {
    const showAmUiOnHover = () => appleMusicModal.classList.add('am-pointer-inside');
    const hideAmUiOnLeave = () => appleMusicModal.classList.remove('am-pointer-inside');
    appleMusicModal.addEventListener('pointerenter', showAmUiOnHover);
    appleMusicModal.addEventListener('mouseenter', showAmUiOnHover);
    appleMusicModal.addEventListener('pointermove', showAmUiOnHover, { passive: true });
    appleMusicModal.addEventListener('pointerleave', hideAmUiOnLeave);
    appleMusicModal.addEventListener('mouseleave', hideAmUiOnLeave);
    document.documentElement.addEventListener('mouseleave', hideAmUiOnLeave);
    window.addEventListener('blur', hideAmUiOnLeave);
  }
  const amMenuBtnPlayNext = document.getElementById('amMenuBtnPlayNext');
  if (amMenuBtnPlayNext) {
    amMenuBtnPlayNext.addEventListener('click', () => {
      closeMoreMenu();
      const t = state.contextTrack || state.currentTrack;
      if (!t) return;
      if (!state.queue) state.queue = [];
      state.queue.unshift({
        artist: t.artist,
        title: t.title,
        cover: t.cover,
        album: t.album
      });
      updateQueueBadge();
      showTopRightToast('Puesta a continuación', t.title, 'playlist');
    });
  }

  if (amMenuBtnQueue) {
    amMenuBtnQueue.addEventListener('click', () => {
      closeMoreMenu();
      const t = state.contextTrack || state.currentTrack;
      if (!t) return;
      if (!state.queue) state.queue = [];
      state.queue.push({
        artist: t.artist,
        title: t.title,
        cover: t.cover,
        album: t.album
      });
      updateQueueBadge();
      showTopRightToast('Añadida a la cola', t.title, 'playlist');
    });
  }
  if (amMenuBtnDownload) {
    amMenuBtnDownload.addEventListener('click', () => {
      closeMoreMenu();
      const t = state.contextTrack || state.currentTrack;
      if (t) {
        confirmDownloadSong(t);
      } else {
        showToast('Selecciona primero una canción para descargar en MP3 320.');
      }
    });
  }
  if (amMenuBtnDownloadFlac) {
    amMenuBtnDownloadFlac.addEventListener('click', () => {
      closeMoreMenu();
      const t = state.contextTrack || state.currentTrack;
      if (!t) return;
      if (!isUserLoggedIn()) {
        openLoginModal(`Inicia sesión como VIP para descargar FLAC de "${t.title}".`, () => {
          showToast(`⚡ Abriendo enlace FLAC para: ${t.title}`);
          const url = t.lucidaUrl || `https://lucida.to/?url=${encodeURIComponent(t.title + ' ' + t.artist)}`;
          window.open(url, '_blank');
        });
        return;
      }
      showToast(`⚡ Abriendo enlace FLAC para: ${t.title}`);
      const url = t.lucidaUrl || `https://lucida.to/?url=${encodeURIComponent(t.title + ' ' + t.artist)}`;
      window.open(url, '_blank');
    });
  }
  if (amMenuBtnDj) {
    amMenuBtnDj.addEventListener('click', () => {
      toggleSmartDj();
    });
  }
  if (amDjBadge) {
    amDjBadge.addEventListener('click', () => {
      toggleSmartDj();
    });
  }
  if (amMenuBtnArtist) {
    amMenuBtnArtist.addEventListener('click', () => {
      closeMoreMenu();
      const t = state.contextTrack || state.currentTrack;
      if (t && t.artist) {
        closeAppleMusicModal();
        openArtistProfile(t.artist);
      }
    });
  }
  if (amMenuBtnAlbum) {
    amMenuBtnAlbum.addEventListener('click', () => {
      closeMoreMenu();
      const t = state.contextTrack || state.currentTrack;
      if (t) openAlbumForTrack(t);
    });
  }
  if (amTrackAlbum) {
    const triggerAmAlbum = () => {
      if (amTrackAlbum.classList.contains('is-single')) return;
      if (state.currentTrack) openAlbumForTrack(state.currentTrack);
    };
    amTrackAlbum.addEventListener('click', triggerAmAlbum);
    amTrackAlbum.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        triggerAmAlbum();
      }
    });
  }
  const btnOffMinus = document.getElementById('amLyricsOffsetMinus');
  const btnOffReset = document.getElementById('amLyricsOffsetReset');
  const btnOffPlus = document.getElementById('amLyricsOffsetPlus');
  if (btnOffMinus) btnOffMinus.addEventListener('click', () => adjustLyricsManualOffset(-0.5));
  if (btnOffReset) btnOffReset.addEventListener('click', () => adjustLyricsManualOffset(0));
  if (btnOffPlus) btnOffPlus.addEventListener('click', () => adjustLyricsManualOffset(0.5));
  if (amMenuBtnFull) {
    amMenuBtnFull.addEventListener('click', () => {
      closeMoreMenu();
      const t = state.contextTrack || state.currentTrack;
      if (t) {
        playFullSong(t.artist, t.title, t.cover, t.album, t.duration, t.preview);
      }
    });
  }
  if (amMenuBtnShare) {
    amMenuBtnShare.addEventListener('click', () => {
      closeMoreMenu();
      const t = state.contextTrack || state.currentTrack;
      if (t) {
        const textToShare = `Escucha "${t.title}" de ${t.artist} en Vice Music: ${window.location.href}`;
        if (navigator.clipboard) {
          navigator.clipboard.writeText(textToShare).then(() => {
            showToast('🔗 Información copiada al portapapeles');
          }).catch(() => {
            showToast(`🎵 Compartir: ${t.title} - ${t.artist}`);
          });
        } else {
          showToast(`🎵 Compartir: ${t.title} - ${t.artist}`);
        }
      }
    });
  }
  const amMenuBtnAddPlaylist = document.getElementById('amMenuBtnAddPlaylist');
  if (amMenuBtnAddPlaylist) {
    amMenuBtnAddPlaylist.addEventListener('click', () => {
      closeMoreMenu();
      const t = state.contextTrack || state.currentTrack;
      if (t) {
        addToUserPlaylist(t);
      } else {
        showToast('Selecciona una pista primero para añadir a tu playlist.');
      }
    });
  }
  // Clic en Artista en el modal Apple Music (manejado individualmente por pastillas .artist-clickable-pill)
  if (amProgressTrack) {
    amProgressTrack.addEventListener('click', (e) => {
      const rect = amProgressTrack.getBoundingClientRect();
      const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));

      if ((state.playbackSource === 'full' || state.playbackSource === 'full_yt') && ytPlayer && typeof ytPlayer.getDuration === 'function') {
        cancelCrossfade();
        const dur = ytPlayer.getDuration();
        if (dur > 0) {
          ytPlayer.seekTo(pos * dur, true);
          updateMediaSessionPosition(pos * dur, dur);
        }
      } else if (state.audio && state.audio.duration) {
        cancelCrossfade();
        state.audio.currentTime = pos * state.audio.duration;
        updateMediaSessionPosition(state.audio.currentTime, state.audio.duration);
      }
    });
  }

  // Carátula flotante estática y limpia (sin distorsión 3D tilt)
  if (amCoverStage && amCoverCard) {
    amCoverCard.style.transform = '';
  }

  // Cerrar modales con tecla Escape
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (appleMusicState.isOpen) {
        if (window.history.state?.view === 'player' && (window.history.state?.idx || 0) > 0) {
          window.history.back();
        } else {
          closeAppleMusicModal();
        }
      } else {
        closeLoginModal();
      }
    }
  });
}

function switchViewMode(mode, navOpts = {}) {
  const fromHistory = !!navOpts.fromHistory;
  if (appleMusicState.isOpen && !fromHistory) {
    closeAppleMusicModal({ fromHistory: true });
  }
  state.currentMode = mode;
  albumDetailView.classList.add('hidden');
  const artistDetailView = document.getElementById('artistDetailView');
  if (artistDetailView) artistDetailView.classList.add('hidden');
  const playlistSection = document.getElementById('playlistSection');
  const tabPlaylist = document.getElementById('tabPlaylist');

  if (mode === 'home') {
    if (tabHome) tabHome.classList.add('active');
    if (tabAlbums) tabAlbums.classList.remove('active');
    if (tabTracks) tabTracks.classList.remove('active');
    if (tabPlaylist) tabPlaylist.classList.remove('active');
    if (homeSection) homeSection.classList.remove('hidden');
    if (catalogSection) catalogSection.classList.add('hidden');
    if (playlistSection) playlistSection.classList.add('hidden');
    searchHeaderTitle.innerText = 'BUSCA CUALQUIER ARTISTA O CANCIÓN';
    searchHeaderSub.innerHTML = 'Escribe cualquier artista o canción para explorar discografías completas y sencillos en alta calidad.';
    searchInput.placeholder = 'Busca cualquier artista o canción...';
    if (!fromHistory) pushNavState({ view: 'home' });
    return;
  }

  if (mode === 'playlist') {
    if (tabPlaylist) tabPlaylist.classList.add('active');
    if (tabHome) tabHome.classList.remove('active');
    if (tabAlbums) tabAlbums.classList.remove('active');
    if (tabTracks) tabTracks.classList.remove('active');
    if (homeSection) homeSection.classList.add('hidden');
    if (catalogSection) catalogSection.classList.add('hidden');
    if (playlistSection) playlistSection.classList.remove('hidden');
    searchHeaderTitle.innerText = 'TU COLECCIÓN PRIVADA EN 3D';
    searchHeaderSub.innerHTML = 'Disfruta de tus canciones guardadas en el carrusel Coverflow 3D interactivo.';
    if (!fromHistory) pushNavState({ view: 'playlist' });
    loadUserPlaylist();
    return;
  }

  if (homeSection) homeSection.classList.add('hidden');
  if (playlistSection) playlistSection.classList.add('hidden');
  if (tabPlaylist) tabPlaylist.classList.remove('active');
  catalogSection.classList.remove('hidden');

  if (mode === 'albums') {
    if (tabAlbums) tabAlbums.classList.add('active');
    if (tabHome) tabHome.classList.remove('active');
    if (tabTracks) tabTracks.classList.remove('active');
    searchHeaderTitle.innerText = 'BUSCA CUALQUIER ÁLBUM O DISCOGRAFÍA';
    searchHeaderSub.innerHTML = 'Escribe cualquier artista o canción para ver álbumes completos.';
    searchInput.placeholder = 'Busca artista o álbum...';
    resultsTitle.innerText = 'ÁLBUMES DISPONIBLES';
  } else {
    if (tabTracks) tabTracks.classList.add('active');
    if (tabHome) tabHome.classList.remove('active');
    if (tabAlbums) tabAlbums.classList.remove('active');
    searchHeaderTitle.innerText = 'BUSCA CUALQUIER PISTA O CANCIÓN';
    searchHeaderSub.innerHTML = 'Encuentra canciones sueltas y salta a su álbum completo con un solo clic.';
    searchInput.placeholder = 'Busca cualquier canción...';
    resultsTitle.innerText = 'PISTAS IDENTIFICADAS';
  }

  const query = searchInput.value.trim();
  if (query) {
    performSearch(query, { fromHistory });
  } else {
    loadVariedColombiaDiscovery(mode, { fromHistory });
  }
}

const VARIED_CO_ARTISTS = [
  'KAROL G', 'Feid', 'Bad Bunny', 'Ryan Castro', 'Maluma',
  'Anuel AA', 'Shakira', 'Blessd', 'J Balvin', 'Manuel Turizo',
  'Beéle', 'Don Omar'
];

function shuffleArrayCopy(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickPrimaryArtistKey(artistStr) {
  return normalizeStr((artistStr || '').split(/\s+(?:x|X|&|ft\.?|feat\.?|con)\s+|\s*[,&]\s*/i)[0] || artistStr || '');
}

let discoveryReqId = 0;
async function loadVariedColombiaDiscovery(mode, navOpts = {}) {
  const fromHistory = !!navOpts.fromHistory;
  const targetMode = mode === 'tracks' ? 'tracks' : 'albums';
  const reqId = ++discoveryReqId;
  lastSearchQueryNav = '';
  if (!fromHistory) {
    pushNavState({ view: 'search', mode: targetMode, query: '' });
  }

  const countryLabel = (state.homeCountryName || 'COLOMBIA').toUpperCase();
  if (resultsTitle) {
    resultsTitle.innerText = targetMode === 'albums'
      ? `ÁLBUMES POPULARES EN ${countryLabel}`
      : `CANCIONES POPULARES EN ${countryLabel}`;
  }

  const artistDetailView = document.getElementById('artistDetailView');
  const playlistSection = document.getElementById('playlistSection');
  if (artistDetailView) artistDetailView.classList.add('hidden');
  if (homeSection) homeSection.classList.add('hidden');
  if (albumDetailView) albumDetailView.classList.add('hidden');
  if (playlistSection) playlistSection.classList.add('hidden');
  if (catalogSection) catalogSection.classList.remove('hidden');

  loader.classList.remove('hidden');
  resultsGrid.innerHTML = '';
  resultsCount.innerText = 'LOCALIZANDO...';

  try {
    // Si todavía no se ha cargado el chart del país, consultarlo en paralelo
    let chartAlbums = Array.isArray(state.homeAlbums) ? [...state.homeAlbums] : [];
    let chartTracks = Array.isArray(state.rankingTracks) ? [...state.rankingTracks] : [];
    const needChart = (targetMode === 'albums' && chartAlbums.length === 0) || (targetMode === 'tracks' && chartTracks.length === 0);
    const chartPromise = needChart
      ? fetch('/api/top-colombia').then(r => r.json()).catch(() => null)
      : Promise.resolve(null);

    const sampledArtists = shuffleArrayCopy(VARIED_CO_ARTISTS).slice(0, 8);
    const artistPromises = sampledArtists.map(name =>
      fetchDeezerJsonp(
        targetMode === 'albums'
          ? `/search/album?q=${encodeURIComponent(name)}&limit=3`
          : `/search?q=${encodeURIComponent(name)}&limit=4`
      ).then(res => ({ name, data: Array.isArray(res?.data) ? res.data : [] })).catch(() => ({ name, data: [] }))
    );

    const [chartRes, ...artistResults] = await Promise.all([chartPromise, ...artistPromises]);
    if (reqId !== discoveryReqId) return;

    if (chartRes && chartRes.success) {
      if (chartRes.countryName) {
        state.homeCountryName = chartRes.countryName;
        if (resultsTitle) {
          resultsTitle.innerText = targetMode === 'albums'
            ? `ÁLBUMES POPULARES EN ${String(chartRes.countryName).toUpperCase()}`
            : `CANCIONES POPULARES EN ${String(chartRes.countryName).toUpperCase()}`;
        }
      }
      if (Array.isArray(chartRes.albums) && chartRes.albums.length > 0) {
        chartAlbums = chartRes.albums;
        state.homeAlbums = chartRes.albums;
      }
      if (Array.isArray(chartRes.tracks) && chartRes.tracks.length > 0) {
        chartTracks = chartRes.tracks;
        state.rankingTracks = chartRes.tracks;
      }
    }

    if (targetMode === 'albums') {
      const seen = new Set();
      const artistCount = new Map();
      const out = [];
      const tryAddAlbum = (a, maxPerArtist = 2) => {
        if (!a || !a.title || !a.artist) return false;
        const idKey = normalizeStr(`${a.artist}:::${a.title}`);
        if (seen.has(idKey)) return false;
        const ak = pickPrimaryArtistKey(a.artist);
        if ((artistCount.get(ak) || 0) >= maxPerArtist) return false;
        seen.add(idKey);
        artistCount.set(ak, (artistCount.get(ak) || 0) + 1);
        out.push(a);
        return true;
      };

      // 1° mezclar primero el chart real del país (1 álbum por artista para variedad máxima)
      shuffleArrayCopy(chartAlbums).forEach(a => tryAddAlbum(a, 1));
      // 2° intercalar 1 álbum por cada artista variado de Colombia
      for (const bucket of artistResults) {
        const picked = bucket.data.find(a => a && a.id && a.title && Number(a.nb_tracks || 2) > 1) || bucket.data[0];
        if (!picked) continue;
        tryAddAlbum({
          id: `deezer_${picked.id}`,
          deezerId: picked.id,
          title: picked.title,
          artist: getFullArtistCredits(picked.artist?.name || bucket.name, picked.title),
          coverXl: picked.cover_xl || picked.cover_big || picked.cover_medium || '',
          nbTracks: picked.nb_tracks || '—'
        }, 1);
      }
      // 3° si faltan tarjetas, permitir hasta 2 por artista
      for (const a of chartAlbums) {
        if (out.length >= 20) break;
        tryAddAlbum(a, 2);
      }
      renderAlbums(out.slice(0, 20));
    } else {
      const seen = new Set();
      const artistCount = new Map();
      const out = [];
      const tryAddTrack = (t, maxPerArtist = 2) => {
        if (!t || !t.title || !t.artist) return false;
        const k = normalizeStr(`${t.artist}:::${t.title.replace(/\s*[\(\[].*?[\)\]]/g, '')}`);
        if (seen.has(k)) return false;
        const ak = pickPrimaryArtistKey(t.artist);
        if ((artistCount.get(ak) || 0) >= maxPerArtist) return false;
        seen.add(k);
        artistCount.set(ak, (artistCount.get(ak) || 0) + 1);
        out.push(t);
        return true;
      };

      // 1° incluir primero el Top real del país (máx. 1–2 por artista)
      shuffleArrayCopy(chartTracks).forEach(t => tryAddTrack(t, 1));
      // 2° intercalar canciones variadas de artistas escuchados en Colombia
      const mappedBuckets = artistResults.map(b => b.data.map(t => ({
        id: `deezer_${t.id}`,
        deezerId: t.id,
        title: t.title,
        artist: getFullArtistCredits(t.artist?.name || b.name, t.title),
        album: t.album?.title || 'Single',
        albumId: t.album?.id ? `deezer_${t.album.id}` : null,
        coverXl: t.album?.cover_xl || t.album?.cover_big || t.artist?.picture_xl || '',
        duration: t.duration || 0,
        preview: t.preview || null,
        link: t.link || `https://www.deezer.com/track/${t.id}`,
        lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(t.link || `https://www.deezer.com/track/${t.id}`)}`,
        source: 'deezer'
      })));
      for (let round = 0; round < 2 && out.length < 24; round++) {
        for (const bucket of mappedBuckets) {
          if (out.length >= 24) break;
          const item = bucket[round];
          if (item) tryAddTrack(item, 2);
        }
      }
      renderTracks(out.slice(0, 24));
    }
  } catch (err) {
    console.warn('Error cargando descubrimiento variado:', err.message);
    resultsGrid.innerHTML = `<div style="grid-column: 1/-1; text-align: center; padding: 3rem; color: var(--text-dim);">No se pudo cargar la selección variada. Usa el buscador para encontrar cualquier artista o canción.</div>`;
  } finally {
    if (reqId === discoveryReqId) loader.classList.add('hidden');
  }
}

// Búsqueda Híbrida (Backend Render + Cliente Deezer JSONP Directo)
async function performSearch(query, navOpts = {}) {
  if (!query || !query.trim()) return;
  const fromHistory = !!navOpts.fromHistory;
  if (appleMusicState.isOpen && !fromHistory) {
    closeAppleMusicModal({ fromHistory: true });
  }
  const cleanQ = query.trim();
  lastSearchQueryNav = cleanQ;

  // Si estábamos en modo 'home', activar visualmente el modo 'albums'
  if (state.currentMode === 'home' || state.currentMode === 'playlist') {
    state.currentMode = 'albums';
    if (tabHome) tabHome.classList.remove('active');
    const tabPlaylist = document.getElementById('tabPlaylist');
    if (tabPlaylist) tabPlaylist.classList.remove('active');
    if (tabAlbums) tabAlbums.classList.add('active');
    if (tabTracks) tabTracks.classList.remove('active');
  }
  if (!fromHistory) {
    pushNavState({ view: 'search', mode: state.currentMode === 'tracks' ? 'tracks' : 'albums', query: cleanQ });
  }

  const artistDetailView = document.getElementById('artistDetailView');
  if (artistDetailView) artistDetailView.classList.add('hidden');
  if (homeSection) homeSection.classList.add('hidden');
  if (albumDetailView) albumDetailView.classList.add('hidden');
  if (playlistSection) playlistSection.classList.add('hidden');
  catalogSection.classList.remove('hidden');
  window.scrollTo({ top: catalogSection.offsetTop - 80, behavior: 'smooth' });

  loader.classList.remove('hidden');
  resultsGrid.innerHTML = '';
  resultsCount.innerText = 'LOCALIZANDO...';

  try {
    if (state.currentMode === 'albums') {
      // 1. Backend Search (iTunes + Server Deezer)
      const backendPromise = fetch(`/api/albums/search?q=${encodeURIComponent(query.trim())}`)
        .then(r => r.json())
        .catch(() => ({ albums: [] }));

      // 2. Client-side JSONP Deezer (Directo desde el navegador del usuario, inmune a bloqueos de nube)
      const clientDeezerAlbumPromise = fetchDeezerJsonp(`/search/album?q=${encodeURIComponent(query.trim())}&limit=15`);
      const clientDeezerTrackPromise = fetchDeezerJsonp(`/search?q=${encodeURIComponent(query.trim())}&limit=20`);

      const [backendData, dzAlbumData, dzTrackData] = await Promise.all([
        backendPromise,
        clientDeezerAlbumPromise,
        clientDeezerTrackPromise
      ]);

      const seen = new Set();
      const combined = [];

      function addAlbum(a) {
        if (!a || !a.title || !a.artist) return;
        a.artist = getFullArtistCredits(a.artist, a.title);
        const cleanTitle = a.title.toLowerCase().replace(/[\(\[].*?[\)\]]/g, '').replace(/-\s*single/gi, '').trim();

        const existingIdx = combined.findIndex(ex => {
          const exClean = ex.title.toLowerCase().replace(/[\(\[].*?[\)\]]/g, '').replace(/-\s*single/gi, '').trim();
          if (exClean !== cleanTitle) return false;
          const exA = (ex.artist || '').toLowerCase();
          const aA = (a.artist || '').toLowerCase();
          const primaryEx = exA.split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i)[0].trim();
          const primaryA = aA.split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i)[0].trim();
          return exA.includes(primaryA) || aA.includes(primaryEx);
        });

        if (existingIdx !== -1) {
          const existing = combined[existingIdx];
          const aHasCollab = a.artist.includes('&') || a.artist.includes('x') || a.artist.includes('feat') || a.artist.includes(',');
          const exHasCollab = existing.artist.includes('&') || existing.artist.includes('x') || existing.artist.includes('feat') || existing.artist.includes(',');
          if (aHasCollab && !exHasCollab) {
            existing.artist = a.artist;
          }
          return;
        }

        combined.push(a);
      }

      // Procesar canciones de Deezer para sacar su álbum (ej: Blessd Superstar -> Álbum SUPERSTAR)
      if (dzTrackData && Array.isArray(dzTrackData.data)) {
        dzTrackData.data.forEach(t => {
          if (t.album && t.album.id) {
            addAlbum({
              id: `deezer_${t.album.id}`,
              deezerId: t.album.id,
              title: t.album.title,
              artist: t.artist ? t.artist.name : 'Artista',
              coverXl: t.album.cover_xl || t.album.cover_big || t.album.cover_medium,
              nbTracks: '—',
              matchedTrack: t.title,
              link: `https://www.deezer.com/album/${t.album.id}`,
              lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(`https://www.deezer.com/album/${t.album.id}`)}`,
              source: 'deezer'
            });
          }
        });
      }

      // Procesar álbumes directos de Deezer
      if (dzAlbumData && Array.isArray(dzAlbumData.data)) {
        dzAlbumData.data.forEach(a => {
          addAlbum({
            id: `deezer_${a.id}`,
            deezerId: a.id,
            title: a.title,
            artist: a.artist ? a.artist.name : 'Artista',
            coverXl: a.cover_xl || a.cover_big || a.cover_medium,
            nbTracks: a.nb_tracks || '—',
            link: a.link || `https://www.deezer.com/album/${a.id}`,
            lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(a.link || `https://www.deezer.com/album/${a.id}`)}`,
            source: 'deezer'
          });
        });
      }

      // Procesar álbumes del Backend (iTunes + Server)
      (backendData.albums || []).forEach(a => addAlbum(a));

      state.results = combined;
      renderAlbums(state.results);

    } else {
      // Modo Pistas
      const backendPromise = fetch(`/api/resolve?q=${encodeURIComponent(query.trim())}`)
        .then(r => r.json())
        .catch(() => ({ data: [] }));

      const clientDeezerTrackPromise = fetchDeezerJsonp(`/search?q=${encodeURIComponent(query.trim())}&limit=30`);

      const [backendData, dzTrackData] = await Promise.all([
        backendPromise,
        clientDeezerTrackPromise
      ]);

      // Mapa de artistas enriquecidos con colaboraciones completas (indexado por título + artista principal)
      const collabMap = new Map();
      (backendData.data || []).forEach(t => {
        const normT = (t.title || '').toLowerCase().replace(/[\(\[].*?[\)\]]/g, '').trim();
        const primaryA = (t.artist || '').toLowerCase().split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i)[0].trim();
        const key = `${normT}:::${primaryA}`;
        if (t.artist && (t.artist.includes('&') || t.artist.includes('x') || t.artist.includes('X') || t.artist.includes('feat') || t.artist.includes('ft') || t.artist.includes(','))) {
          if (!collabMap.has(key)) collabMap.set(key, t.artist);
        }
      });

      const combinedTracks = [];

      function addTrack(t) {
        if (!t || !t.title || !t.artist) return;
        t.artist = getFullArtistCredits(t.artist, t.title);
        const normT = (t.title || '').toLowerCase().replace(/[\(\[].*?[\)\]]/g, '').trim();
        const primaryT = (t.artist || '').toLowerCase().split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i)[0].trim();
        
        // Solo son la misma canción si coinciden en título Y en artista principal
        const existingIdx = combinedTracks.findIndex(existing => {
          const eNorm = (existing.title || '').toLowerCase().replace(/[\(\[].*?[\)\]]/g, '').trim();
          if (eNorm !== normT) return false;
          const ePrimary = (existing.artist || '').toLowerCase().split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i)[0].trim();
          const eFull = (existing.artist || '').toLowerCase();
          const tFull = (t.artist || '').toLowerCase();
          return eFull.includes(primaryT) || tFull.includes(ePrimary) || (existing.id === t.id);
        });

        if (existingIdx !== -1) {
          const existing = combinedTracks[existingIdx];
          const newHasCollab = t.artist.includes('&') || t.artist.includes('x') || t.artist.includes('feat') || t.artist.includes(',');
          const oldHasCollab = existing.artist.includes('&') || existing.artist.includes('x') || existing.artist.includes('feat') || existing.artist.includes(',');
          if (newHasCollab && !oldHasCollab) {
            existing.artist = t.artist;
          }
          return;
        }

        combinedTracks.push(t);
      }

      // 1° Agregar pistas del backend (que ya vienen enriquecidas con todos los colaboradores)
      (backendData.data || []).forEach(t => addTrack(t));

      // 2° Agregar pistas de Deezer JSONP con enriquecimiento de colaboradores
      if (dzTrackData && Array.isArray(dzTrackData.data)) {
        dzTrackData.data.forEach(t => {
          const normT = (t.title || '').toLowerCase().replace(/[\(\[].*?[\)\]]/g, '').trim();
          let artistName = t.artist ? t.artist.name : 'Artista';
          const primaryA = artistName.toLowerCase().split(/\s*(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con)\s*/i)[0].trim();
          const key = `${normT}:::${primaryA}`;
          if (collabMap.has(key)) {
            artistName = collabMap.get(key);
          }
          artistName = getFullArtistCredits(artistName, t.title);

          addTrack({
            id: `deezer_${t.id}`,
            title: t.title,
            artist: artistName,
            album: t.album ? t.album.title : 'Álbum',
            albumId: t.album ? `deezer_${t.album.id}` : null,
            coverXl: t.album ? (t.album.cover_xl || t.album.cover_big) : (t.artist ? t.artist.picture_xl : ''),
            duration: t.duration || 0,
            preview: t.preview || null,
            link: t.link || `https://www.deezer.com/track/${t.id}`,
            lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(t.link || `https://www.deezer.com/track/${t.id}`)}`,
            source: 'deezer'
          });
        });
      }

      state.results = combinedTracks;
      renderTracks(state.results);
    }
  } catch (error) {
    console.error('Error al buscar:', error);
    resultsGrid.innerHTML = `
      <div style="grid-column: 1/-1; text-align: center; padding: 3rem; color: #ff2a85;">
        <h3>Error al consultar satélites</h3>
        <p style="font-family: var(--font-mono); font-size: 0.85rem; margin-top: 0.5rem;">${error.message}</p>
      </div>
    `;
  } finally {
    loader.classList.add('hidden');
  }
}

// Renderizar Álbumes
function renderAlbums(albums) {
  resultsCount.innerText = `${albums.length} ÁLBUMES DETECTADOS`;

  if (albums.length === 0) {
    resultsGrid.innerHTML = `
      <div style="grid-column: 1/-1; text-align: center; padding: 4rem 1rem;">
        <h3 style="font-family: var(--font-logo); color: var(--vice-pink);">No se encontraron álbumes</h3>
        <p style="color: var(--text-dim); margin-top: 0.5rem;">Prueba buscando el nombre directo del artista o canción (ej: Karol G, Feid, Bad Bunny, Blessd).</p>
      </div>
    `;
    return;
  }

  albums.forEach(album => {
    const card = document.createElement('div');
    card.className = 'album-card';

    const matchedPill = album.matchedTrack 
      ? `<span class="badge-tag-hd" style="top: 8px; left: 8px; border-color: var(--vice-cyan); color: var(--vice-cyan); font-size: 0.62rem; padding: 0.2rem 0.5rem;">🎯 CONTIENE: "${album.matchedTrack}"</span>` 
      : '';

    card.innerHTML = `
      <div class="album-cover-wrapper" title="Clic para ver el álbum completo">
        <img class="album-cover" src="${album.coverXl}" alt="${album.title}" loading="lazy" onerror="this.src='https://via.placeholder.com/400/1a0933/ff2a85?text=VICE'">
        <div class="cover-overlay-hint"><span>💿 VER ÁLBUM</span></div>
        ${matchedPill}
        <span class="album-badge-tracks">${album.nbTracks} CANCIONES</span>
      </div>
      <div class="album-info">
        <h3 class="album-title" title="${album.title}">${album.title}</h3>
        <p class="album-artist">${formatArtistPills(album.artist)}</p>
        <div class="btn-open-album">VER ÁLBUM COMPLETO ➔</div>
      </div>
    `;

    card.addEventListener('click', (e) => {
      if (e.target.closest('.artist-clickable-pill') || e.target.closest('.artist-clickable')) return;
      openAlbumDetail(album.id);
    });

    resultsGrid.appendChild(card);
  });
}

const ALBUM_META_CACHE_KEY = 'vice_album_meta_v2';
const albumMetaCache = new Map();
const albumMetaInflight = new Map();
try { localStorage.removeItem('vice_album_meta_v1'); } catch (_) {}
try {
  const rawAlb = JSON.parse(localStorage.getItem(ALBUM_META_CACHE_KEY) || '{}');
  if (rawAlb && typeof rawAlb === 'object') {
    for (const [k, v] of Object.entries(rawAlb)) {
      if (v && typeof v === 'object' && v.confirmed && Number(v.nbTracks) > 0) albumMetaCache.set(k, v);
    }
  }
} catch (_) {}

function saveAlbumMetaCacheEntry(key, val) {
  if (!key || !val) return;
  albumMetaCache.set(key, val);
  try {
    const entries = Array.from(albumMetaCache.entries()).slice(-300);
    localStorage.setItem(ALBUM_META_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch (_) {}
}

function getTrackAlbumCacheKey(t) {
  if (!t) return '';
  if (t.albumId && t.albumId !== 'null' && t.albumId !== 'undefined') {
    return `id:::${String(t.albumId)}`;
  }
  const primaryArtist = cleanArtistName((t.artist || '').split(/\s+(?:x|X|&|ft\.?|feat\.?|con)\s+|\s*[,&]\s*/i)[0]);
  const cleanTitle = (t.title || '').replace(/\s*[\(\[].*?[\)\]]/gi, '').trim();
  const cleanAlbum = (t.album && !/^(?:Álbum|Album|Álbum Desconocido|Álbum Oficial|Single|Sencillo)$/i.test(t.album.trim())) ? t.album.trim() : '';
  return `${normalizeStr(primaryArtist)}:::${normalizeStr(cleanAlbum)}:::${normalizeStr(cleanTitle)}`;
}

function getCachedTrackAlbumMeta(t) {
  if (!t) return null;
  if (t.albumId && Number(t.albumNbTracks) > 0) {
    return { id: String(t.albumId), nbTracks: Number(t.albumNbTracks), title: t.album || '' };
  }
  const k = getTrackAlbumCacheKey(t);
  return k && albumMetaCache.has(k) ? albumMetaCache.get(k) : null;
}

async function resolveTrackAlbumMeta(t) {
  if (!t) return null;
  const cached = getCachedTrackAlbumMeta(t);
  if (cached) return cached;

  const key = getTrackAlbumCacheKey(t);
  if (!key) return null;
  if (albumMetaInflight.has(key)) return albumMetaInflight.get(key);

  const work = (async () => {
    try {
      // 1. Preferir endpoint propio /api/album-meta (inmune a bloqueo JSONP en iOS Brave y con caché en servidor)
      try {
        const qs = new URLSearchParams({
          artist: t.artist || '',
          title: t.title || '',
          album: t.album || '',
          albumId: (t.albumId && t.albumId !== 'null' && t.albumId !== 'undefined') ? String(t.albumId) : ''
        });
        const srvRes = await fetch(`/api/album-meta?${qs.toString()}`);
        if (srvRes.ok) {
          const srvData = await srvRes.json();
          if (srvData && srvData.confirmed && Number(srvData.nbTracks) > 0) {
            const meta = { id: srvData.id, nbTracks: Number(srvData.nbTracks), title: srvData.title || t.album || '', confirmed: true };
            saveAlbumMetaCacheEntry(key, meta);
            return meta;
          }
        }
      } catch (_) {}

      // 2. Fallback cliente JSONP (solo guarda en caché si Deezer confirmó nb_tracks real > 0)
      let targetAlbumId = (t.albumId && t.albumId !== 'null' && t.albumId !== 'undefined') ? String(t.albumId) : null;
      let targetAlbumTitle = t.album || '';

      if (!targetAlbumId) {
        const primaryArtist = cleanArtistName((t.artist || '').split(/\s+(?:x|X|&|ft\.?|feat\.?|con)\s+|\s*[,&]\s*/i)[0]);
        const cleanTitle = (t.title || '').replace(/\s*[\(\[].*?[\)\]]/gi, '').trim();
        const cleanAlbum = (t.album && !/^(?:Álbum|Album|Álbum Desconocido|Álbum Oficial|Single|Sencillo)$/i.test(t.album.trim())) ? t.album.trim() : '';

        if (cleanTitle) {
          const trkSearch = await fetchDeezerJsonp(`/search?q=${encodeURIComponent(`${primaryArtist} ${cleanTitle}`.trim())}&limit=6`);
          const list = Array.isArray(trkSearch?.data) ? trkSearch.data : [];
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
          const albSearch = await fetchDeezerJsonp(`/search/album?q=${encodeURIComponent(`${primaryArtist} ${cleanAlbum}`.trim())}&limit=3`);
          if (albSearch?.data?.[0]?.id) {
            targetAlbumId = `deezer_${albSearch.data[0].id}`;
            targetAlbumTitle = albSearch.data[0].title || targetAlbumTitle;
          }
        }
      }

      if (!targetAlbumId) return null;

      let nbTracks = Number(t.albumNbTracks || 0);
      if (!nbTracks && targetAlbumId.startsWith('deezer_')) {
        const dzId = targetAlbumId.replace('deezer_', '');
        const albDetail = await fetchDeezerJsonp(`/album/${dzId}`);
        if (albDetail && Number(albDetail.nb_tracks) > 0) {
          nbTracks = Number(albDetail.nb_tracks);
          targetAlbumTitle = albDetail.title || targetAlbumTitle;
        }
      }
      if (nbTracks > 0) {
        const meta = { id: targetAlbumId, nbTracks, title: targetAlbumTitle, confirmed: true };
        saveAlbumMetaCacheEntry(key, meta);
        return meta;
      }
      return null;
    } catch (_) {
      return null;
    } finally {
      albumMetaInflight.delete(key);
    }
  })();

  albumMetaInflight.set(key, work);
  return work;
}

function setAmAlbumLinkEnabled(enabled) {
  if (!amTrackAlbum) return;
  if (enabled) {
    amTrackAlbum.classList.remove('is-single');
    amTrackAlbum.setAttribute('role', 'button');
    amTrackAlbum.setAttribute('aria-disabled', 'false');
    amTrackAlbum.tabIndex = 0;
    amTrackAlbum.title = 'Ver álbum completo';
  } else {
    amTrackAlbum.classList.add('is-single');
    amTrackAlbum.removeAttribute('role');
    amTrackAlbum.setAttribute('aria-disabled', 'true');
    amTrackAlbum.tabIndex = -1;
    amTrackAlbum.title = '';
  }
}

function syncAmAlbumLinkForTrack(track) {
  if (!track) { setAmAlbumLinkEnabled(false); return; }
  const cached = getCachedTrackAlbumMeta(track);
  if (cached) {
    setAmAlbumLinkEnabled(cached.nbTracks > 1 && !!cached.id);
    if (cached.id && cached.nbTracks > 1) {
      track.albumId = cached.id;
      track.albumNbTracks = cached.nbTracks;
    }
    return;
  }
  setAmAlbumLinkEnabled(false);
  const expectedKey = getTrackAlbumCacheKey(track);
  resolveTrackAlbumMeta(track).then(meta => {
    if (!state.currentTrack || getTrackAlbumCacheKey(state.currentTrack) !== expectedKey) return;
    if (meta && meta.nbTracks > 1 && meta.id) {
      state.currentTrack.albumId = meta.id;
      state.currentTrack.albumNbTracks = meta.nbTracks;
      setAmAlbumLinkEnabled(true);
    } else {
      setAmAlbumLinkEnabled(false);
    }
  });
}

async function openAlbumForTrack(t) {
  if (!t) return;
  const meta = await resolveTrackAlbumMeta(t);
  if (!meta || !meta.id || meta.nbTracks <= 1) {
    // Sencillo de 1 canción: no habilitar ni abrir ningún álbum ni fallback equivocado
    return;
  }
  if (appleMusicState.isOpen) closeAppleMusicModal({ fromHistory: true });
  openAlbumDetail(meta.id);
}

async function enrichPlaylistAlbumMetaInBackground(list) {
  if (!Array.isArray(list) || list.length === 0) return;
  const missing = list.map((t, idx) => ({ t, idx })).filter(({ t }) => t && !getCachedTrackAlbumMeta(t));
  for (let i = 0; i < missing.length; i += 4) {
    const batch = missing.slice(i, i + 4);
    await Promise.all(batch.map(async ({ t, idx }) => {
      const meta = await resolveTrackAlbumMeta(t);
      if (!meta || state.currentMode !== 'playlist') return;
      const cell = document.querySelector(`#playlistTracklist .playlist-row[data-index="${idx}"] .pl-col-album`);
      if (meta.nbTracks > 1 && meta.id) {
        t.albumId = meta.id;
        t.albumNbTracks = meta.nbTracks;
        if (cell) {
          cell.classList.add('album-clickable');
          cell.title = 'Ver álbum completo';
        }
      } else {
        if (cell) {
          cell.classList.remove('album-clickable');
          cell.removeAttribute('title');
        }
      }
    }));
  }
}

// Abrir Vista Detallada del Álbum con TODAS sus canciones y DESCARGA COMPLETA
async function openAlbumDetail(albumId, navOpts = {}) {
  const fromHistory = !!navOpts.fromHistory;
  if (appleMusicState.isOpen && !fromHistory) {
    closeAppleMusicModal({ fromHistory: true });
  }
  state.previousMode = state.currentMode || 'album_detail';
  if (!fromHistory) pushNavState({ view: 'album', albumId: String(albumId) });
  const artistDetailView = document.getElementById('artistDetailView');
  if (artistDetailView) artistDetailView.classList.add('hidden');
  if (homeSection) homeSection.classList.add('hidden');
  if (catalogSection) catalogSection.classList.add('hidden');
  const playlistSection = document.getElementById('playlistSection');
  if (playlistSection) playlistSection.classList.add('hidden');
  albumDetailView.classList.remove('hidden');
  window.scrollTo({ top: 120, behavior: 'smooth' });

  albumHeroContent.innerHTML = `
    <div style="text-align: center; width: 100%; padding: 3rem 0;">
      <div class="vice-spinner"><div class="inner-vi">VI</div></div>
      <p style="font-family: var(--font-mono); color: var(--vice-pink); margin-top: 1rem;">CARGANDO DISCOGRAFÍA Y TODAS LAS CANCIONES...</p>
    </div>
  `;
  destroyMotionSlot('albumHero', document.getElementById('albumHeroMotionVideo'));
  albumTracklist.innerHTML = '';

  try {
    let album = null;
    const cleanId = String(albumId).startsWith('deezer_') ? String(albumId).replace('deezer_', '') : albumId;

    // Si es de Deezer o numérico, obtener directo por JSONP (más rápido y sin bloqueos)
    if (String(albumId).startsWith('deezer_') || /^\d+$/.test(String(albumId))) {
      const dzData = await fetchDeezerJsonp(`/album/${cleanId}`);
      if (dzData && !dzData.error) {
        let albumArtistName = dzData.artist ? dzData.artist.name : 'Artista';
        if (dzData.contributors && Array.isArray(dzData.contributors) && dzData.contributors.length > 0) {
          const names = dzData.contributors.map(c => c.name).filter(Boolean);
          if (names.length > 0) albumArtistName = names.join(' x ');
        }

        album = {
          id: `deezer_${dzData.id}`,
          deezerId: dzData.id,
          title: dzData.title || 'Álbum',
          artist: albumArtistName,
          coverXl: dzData.cover_xl || dzData.cover_big || dzData.cover_medium,
          releaseDate: dzData.release_date || 'Oficial',
          label: dzData.label || 'Discográfica',
          nbTracks: dzData.nb_tracks || (dzData.tracks?.data?.length || 0),
          link: dzData.link || `https://www.deezer.com/album/${dzData.id}`,
          lucidaAlbumZipUrl: `https://lucida.to/?url=${encodeURIComponent(dzData.link || `https://www.deezer.com/album/${dzData.id}`)}`,
          tracks: (dzData.tracks?.data || []).map((t, idx) => {
            let trackArtist = t.artist ? t.artist.name : albumArtistName;
            if (dzData.contributors && dzData.contributors.length > 1) {
              trackArtist = albumArtistName;
            }
            trackArtist = getFullArtistCredits(trackArtist, t.title);
            return {
              position: t.track_position || idx + 1,
              id: `deezer_${t.id}`,
              title: t.title,
              artist: trackArtist,
              duration: t.duration || 0,
              preview: t.preview || null,
              link: t.link || `https://www.deezer.com/track/${t.id}`,
              lucidaUrl: `https://lucida.to/?url=${encodeURIComponent(t.link || `https://www.deezer.com/track/${t.id}`)}`
            };
          })
        };
      }
    }

    // Si no fue de Deezer o falló, consultar al backend
    if (!album) {
      try {
        const res = await fetch(`/api/album/${albumId}`);
        album = await res.json();
      } catch (_) {}
    }

    if (!album || album.error || !album.tracks || !Array.isArray(album.tracks) || album.tracks.length === 0) {
      albumHeroContent.innerHTML = `
        <div style="text-align: center; width: 100%; padding: 3rem 1rem;">
          <h3 style="color: var(--vice-pink); font-family: var(--font-display); margin-bottom: 0.8rem;">ÁLBUM O SENCILLO INDIVIDUAL</h3>
          <p style="color: var(--text-dim); font-size: 0.9rem; margin-bottom: 1.5rem;">Esta pista forma parte de un lanzamiento individual o su discografía está disponible en el perfil del artista.</p>
          <button class="vice-btn-primary" id="btnAlbumFallbackArtist" style="margin: 0 auto; display: inline-flex;">
            💿 EXPLORAR DISCOGRAFÍA DEL ARTISTA
          </button>
        </div>
      `;
      const btnFallback = document.getElementById('btnAlbumFallbackArtist');
      if (btnFallback) {
        btnFallback.addEventListener('click', () => {
          const t = state.contextTrack || state.currentTrack;
          if (t && t.artist) {
            openArtistProfile(t.artist);
          } else {
            switchViewMode('albums');
          }
        });
      }
      return;
    }

    state.currentAlbum = album;

    // Renderizar Hero del Álbum (con soporte de Carátula Animada Apple Motion cuando exista)
    albumHeroContent.innerHTML = `
      <div class="album-hero-cover-wrapper" id="albumHeroCoverBox">
        <img src="${album.coverXl}" alt="${album.title}" onerror="this.src='https://via.placeholder.com/500/1a0933/ff2a85?text=VICE'">
        <video id="albumHeroMotionVideo" class="album-hero-motion-video hidden" autoplay loop muted playsinline></video>
      </div>
      <div class="album-hero-meta">
        <span class="album-badge-type">DISCOGRAFÍA OFICIAL MASTER</span>
        <h2 class="album-hero-title">${album.title}</h2>
        <p class="album-hero-artist">Por <strong>${formatArtistPills(album.artist)}</strong></p>
        <div class="album-hero-details">
          <span>📅 Lanzamiento: ${album.releaseDate}</span>
          <span>💿 ${album.nbTracks} Canciones</span>
          <span>🏷️ ${album.label || 'Oficial'}</span>
        </div>
        <div class="album-hero-actions">
          <!-- BOTÓN PRINCIPAL: DESCARGAR ÁLBUM COMPLETO EN FLAC -->
          <button class="vice-btn-primary btn-download-full-album" style="background: linear-gradient(135deg, #00f0ff, #ff2a85); font-size: 0.95rem; padding: 0.9rem 1.8rem;">
            <span>📦 DESCARGAR ÁLBUM COMPLETO (FLAC .ZIP)</span>
          </button>
        </div>
      </div>
    `;

    // Acción: Descargar Álbum Completo (.ZIP en FLAC con Lucida)
    albumHeroContent.querySelector('.btn-download-full-album').addEventListener('click', () => {
      if (!isUserLoggedIn()) {
        openLoginModal(`Inicia sesión como VIP para descargar el álbum completo "${album.title}".`, () => {
          showToast(`📦 Abriendo descarga del álbum completo en ZIP / FLAC para: ${album.title}`);
          window.open(album.lucidaAlbumZipUrl, '_blank');
        });
        return;
      }
      showToast(`📦 Abriendo descarga del álbum completo en ZIP / FLAC para: ${album.title}`);
      window.open(album.lucidaAlbumZipUrl, '_blank');
    });

    // Activar carátula de video editorial Apple Motion sobre el álbum si está disponible
    const heroMotionVid = document.getElementById('albumHeroMotionVideo');
    if (heroMotionVid) {
      fetchMotionArtworkCached(album.artist, album.title, album.title).then(m => {
        if (m.hasMotion && m.videoUrl && state.currentAlbum && state.currentAlbum.id === album.id) {
          attachMotionStreamToVideo(heroMotionVid, m.videoUrl, 'albumHero', true);
        }
      });
    }

    const heroArtistLink = albumHeroContent.querySelector('.album-hero-artist');
    if (heroArtistLink) {
      heroArtistLink.addEventListener('click', (e) => {
        e.stopPropagation();
        openArtistProfile(album.artist);
      });
    }

    // Renderizar TODAS las canciones del álbum
    albumTracklist.innerHTML = '';
    prewarmTrackVideoIds(album.tracks.map(t => ({ ...t, artist: t.artist || album.artist })));

    album.tracks.forEach((track, index) => {
      const trackRow = document.createElement('div');
      const fullRowArtist = getFullArtistCredits(track.artist || album.artist, track.title);
      const trackObj = {
        title: track.title,
        artist: fullRowArtist,
        album: album.title,
        cover: album.coverXl,
        preview: track.preview,
        duration: track.duration,
        videoId: track.videoId || ''
      };
      const trackKey = getTrackKey(trackObj);
      const isSelected = state.selectedTracks.has(trackKey);
      trackRow.className = `album-track-item ${isSelected ? 'is-selected' : ''}`;

      const trackNum = (track.position || index + 1).toString().padStart(2, '0');
      const durationMin = formatTime(track.duration);

      trackRow.innerHTML = `
        <div class="track-number">
          <label class="custom-track-checkbox row-track-checkbox" title="Seleccionar canción">
            <input type="checkbox" class="track-select-cb" data-track-key="${trackKey}" ${isSelected ? 'checked' : ''}>
            <span class="cb-checkmark"></span>
          </label>
          <span>${trackNum}</span>
        </div>
        <div class="track-main-info">
          <h4 title="${track.title}">${track.title}</h4>
          <p>${formatArtistPills(fullRowArtist)}</p>
        </div>
        <div class="track-duration">${durationMin}</div>
        <div class="track-actions">
          <button class="btn-rank-action btn-album-full" title="Reproducir canción completa HD">
            ▶ <span>REPRODUCIR</span>
          </button>
          <button class="btn-track-more" title="Más opciones (Descargar MP3, FLAC, Cola)">
            <svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18">
              <circle cx="5" cy="12" r="2.2"></circle>
              <circle cx="12" cy="12" r="2.2"></circle>
              <circle cx="19" cy="12" r="2.2"></circle>
            </svg>
          </button>
        </div>
      `;

      // Pre-cargar ID al pasar el cursor / tocar fila
      trackRow.addEventListener('pointerenter', () => prewarmTrackVideoIds([trackObj]), { once: true });

      // Escuchar Canción Completa (Audio Oficial)
      trackRow.querySelector('.btn-album-full').addEventListener('click', (e) => {
        e.stopPropagation();
        playFullSong(fullRowArtist, track.title, album.coverXl, album.title, track.duration, track.preview, null, { albumId: album.id, albumNbTracks: album.tracks.length });
      });

      // Menú de 3 puntos: Descargas MP3/FLAC, añadir a cola, etc.
      trackRow.querySelector('.btn-track-more').addEventListener('click', (e) => {
        e.stopPropagation();
        openTrackContextMenu({
          title: track.title,
          artist: track.artist || album.artist,
          album: album.title,
          albumId: album.id,
          cover: album.coverXl,
          preview: track.preview,
          audioUrl: track.preview || track.audioUrl,
          lucidaUrl: track.lucidaUrl,
          releaseDate: album.releaseDate,
          position: track.position || (index + 1),
          totalTracks: album.tracks ? album.tracks.length : null,
          label: album.label
        }, e.currentTarget);
      });

      const cb = trackRow.querySelector('.track-select-cb');
      if (cb) {
        cb.addEventListener('click', e => e.stopPropagation());
        cb.addEventListener('change', e => {
          e.stopPropagation();
          toggleTrackSelection(trackObj, cb.checked, trackRow);
        });
      }

      albumTracklist.appendChild(trackRow);
    });

  } catch (err) {
    console.error('Error al abrir álbum:', err);
    albumHeroContent.innerHTML = `<p style="color: #ff2a85; padding: 2rem;">Error al cargar el álbum: ${err.message}</p>`;
  }
}

// Renderizar Pistas Sueltas CON BOTÓN PARA IR DIRECTO AL ÁLBUM COMPLETO
function renderTracks(tracks) {
  resultsCount.innerText = `${tracks.length} PISTAS IDENTIFICADAS`;

  if (tracks.length === 0) {
    resultsGrid.innerHTML = `<div style="grid-column: 1/-1; text-align: center; padding: 4rem;">No se encontraron canciones.</div>`;
    return;
  }

  prewarmTrackVideoIds(tracks);

  tracks.forEach(track => {
    const card = document.createElement('div');
    const trackKey = getTrackKey(track);
    const isSelected = state.selectedTracks.has(trackKey);
    card.className = `album-card track-card-modern ${isSelected ? 'is-selected' : ''}`;

    card.innerHTML = `
      <label class="custom-track-checkbox card-track-checkbox" title="Seleccionar canción">
        <input type="checkbox" class="track-select-cb" data-track-key="${trackKey}" ${isSelected ? 'checked' : ''}>
        <span class="cb-checkmark"></span>
      </label>

      <div class="album-cover-wrapper" title="Clic para escuchar canción">
        <img class="album-cover" src="${track.coverXl}" alt="${track.title}" loading="lazy" onerror="this.src='https://via.placeholder.com/400/1a0933/ff2a85?text=VICE'">
        <div class="cover-overlay-hint">
          <span>🎧 ESCUCHAR</span>
        </div>
        ${(track.album && track.albumId) ? `
          <button class="btn-card-album-link" data-album-id="${track.albumId}" title="Ver álbum completo: ${escapeHtml(track.album)}">
            💿 Ver Álbum
          </button>
        ` : (track.album ? `
          <span class="album-badge-tracks" style="background: rgba(0, 240, 255, 0.2); border: 1px solid var(--vice-cyan); color: var(--vice-cyan);">
            💿 ${track.album}
          </span>
        ` : '')}
      </div>

      <div class="album-info">
        <h3 class="album-title" title="${track.title}" style="cursor: pointer;">${track.title}</h3>
        <p class="album-artist">${formatArtistPills(track.artist)}</p>
        
        <div class="track-card-actions-single">
          <button class="btn-card-action btn-card-full btn-single-full" title="Reproducir canción completa HD">
            ▶ <span>REPRODUCIR</span>
          </button>
          <button class="btn-track-more btn-single-more" title="Más opciones (Descargar MP3 320, FLAC, Cola, Álbum)">
            <svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18">
              <circle cx="5" cy="12" r="2.2"></circle>
              <circle cx="12" cy="12" r="2.2"></circle>
              <circle cx="19" cy="12" r="2.2"></circle>
            </svg>
          </button>
        </div>
      </div>
    `;

    // Checkbox de multi-selección
    const cb = card.querySelector('.track-select-cb');
    if (cb) {
      cb.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', (e) => {
        e.stopPropagation();
        toggleTrackSelection(track, cb.checked, card);
      });
    }

    // Clic en la carátula: REPRODUCE LA CANCIÓN INDIVIDUAL
    card.querySelector('.album-cover-wrapper').addEventListener('click', (e) => {
      const albumBtn = e.target.closest('.btn-card-album-link');
      if (albumBtn && track.albumId) {
        e.stopPropagation();
        openAlbumDetail(track.albumId);
        return;
      }
      e.stopPropagation();
      playFullSong(track.artist, track.title, track.coverXl, track.album, track.duration, track.preview);
    });

    const albumBadgeBtn = card.querySelector('.btn-card-album-link');
    if (albumBadgeBtn && track.albumId) {
      albumBadgeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openAlbumDetail(track.albumId);
      });
    }

    card.querySelector('.album-title').addEventListener('click', (e) => {
      e.stopPropagation();
      playFullSong(track.artist, track.title, track.coverXl, track.album, track.duration, track.preview);
    });

    card.addEventListener('pointerenter', () => prewarmTrackVideoIds([track]), { once: true });

    card.querySelector('.btn-single-full').addEventListener('click', (e) => {
      e.stopPropagation();
      playFullSong(track.artist, track.title, track.coverXl, track.album, track.duration, track.preview);
    });

    const moreBtn = card.querySelector('.btn-single-more');
    if (moreBtn) {
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openTrackContextMenu({
          title: track.title,
          artist: track.artist,
          album: track.album,
          albumId: track.albumId,
          cover: track.coverXl,
          preview: track.preview,
          audioUrl: track.preview || track.audioUrl,
          lucidaUrl: track.lucidaUrl,
          releaseDate: track.releaseDate,
          label: track.genre || 'Vice Music'
        }, e.currentTarget);
      });
    }

    resultsGrid.appendChild(card);
  });
}

// ========================================================
// SISTEMA DE PERFIL DE ARTISTA (SPOTIFY / APPLE MUSIC STYLE)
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

function parseDurationSec(raw) {
  if (!raw) return 0;
  if (typeof raw === 'number') return raw;
  const str = String(raw).trim();
  if (str.includes(':')) {
    const parts = str.split(':').map(Number);
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return parseInt(str, 10) || 0;
}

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

// ========================================================
// ENRIQUECIMIENTO UNIVERSAL DE COLABORADORES (REMIXES Y FEATS)
// ========================================================
const CREDITS_CACHE_KEY = 'vice_artist_credits_v1';
const artistCreditsMemoryCache = new Map();
const artistCreditsCheckedKeys = new Set();
const artistCreditsInflight = new Map();

try {
  const rawCredits = JSON.parse(localStorage.getItem(CREDITS_CACHE_KEY) || '{}');
  if (rawCredits && typeof rawCredits === 'object') {
    for (const [k, v] of Object.entries(rawCredits)) {
      if (v && typeof v === 'string') artistCreditsMemoryCache.set(k, v);
    }
  }
} catch (_) {}

function hasMultiArtists(artistStr) {
  return /\s+(?:x|X|&|ft\.?|feat\.?|con)\s+|[,&]|\/|\bft\.|\bfeat\./i.test(artistStr || '');
}

function getCreditsCacheKey(artist, title) {
  const primary = (artist || '').split(/\s+(?:x|X|&|ft\.?|feat\.?|con)\s+|\s*[,&]\s*/i)[0].trim();
  const cleanTit = (title || '').replace(/\s*[\(\[](?:Official|Video|Audio|Visualizer|Lyric|Letra|Explicit).*?[\)\]]/gi, '').trim();
  return `${normalizeStr(primary)}:::${normalizeStr(cleanTit)}`;
}

function saveArtistCredits(rawArtist, title, resolvedArtist) {
  if (!resolvedArtist || !hasMultiArtists(resolvedArtist)) return;
  const k = getCreditsCacheKey(rawArtist, title);
  if (!k || k === ':::') return;
  artistCreditsMemoryCache.set(k, resolvedArtist.trim());
  try {
    const entries = Array.from(artistCreditsMemoryCache.entries()).slice(-300);
    localStorage.setItem(CREDITS_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch (_) {}
}

function getDisplayArtist(track) {
  if (!track) return '';
  const base = track.artist || '';
  if (hasMultiArtists(base)) return base;
  const cached = artistCreditsMemoryCache.get(getCreditsCacheKey(base, track.title || ''));
  return (cached && hasMultiArtists(cached)) ? cached : base;
}

async function enrichTrackArtistsAsync(track) {
  if (!track || !track.title || !track.artist) return null;
  if (hasMultiArtists(track.artist)) return track.artist;

  const k = getCreditsCacheKey(track.artist, track.title);
  if (artistCreditsMemoryCache.has(k)) {
    const hit = artistCreditsMemoryCache.get(k);
    applyEnrichedCreditsToUi(track, hit);
    return hit;
  }
  if (artistCreditsCheckedKeys.has(k)) return null;
  if (artistCreditsInflight.has(k)) return artistCreditsInflight.get(k);

  const work = (async () => {
    try {
      const cleanTit = (track.title || '').replace(/\s*[\(\[](?:Official|Video|Audio|Visualizer|Lyric|Letra|Explicit).*?[\)\]]/gi, '').trim();
      const sRes = await fetchDeezerJsonp(`/search?q=${encodeURIComponent(`${track.artist} ${cleanTit}`.trim())}&limit=5`);
      const list = Array.isArray(sRes?.data) ? sRes.data : [];
      if (list.length === 0) {
        artistCreditsCheckedKeys.add(k);
        return null;
      }
      const normTit = normalizeStr(cleanTit).replace(/\s*[\(\[].*?[\)\]]/g, '').trim();
      const normArt = normalizeStr(track.artist);
      const wantsRemix = /remix|rmx/i.test(track.title);
      const best = list.find(d => {
        const dt = normalizeStr(d.title || '');
        const da = normalizeStr(d.artist?.name || '');
        const artOk = da.includes(normArt) || normArt.includes(da);
        const titBase = dt.replace(/\s*[\(\[].*?[\)\]]/g, '').trim();
        const titOk = titBase === normTit || titBase.includes(normTit) || normTit.includes(titBase);
        if (!artOk || !titOk) return false;
        if (wantsRemix && !/remix|rmx/i.test(dt)) return false;
        if (track.duration > 30 && d.duration > 30 && Math.abs(d.duration - track.duration) > 15) return false;
        return true;
      }) || list[0];
      if (!best || !best.id) {
        artistCreditsCheckedKeys.add(k);
        return null;
      }
      const trk = await fetchDeezerJsonp(`/track/${best.id}`);
      const contribs = Array.isArray(trk?.contributors)
        ? trk.contributors.filter(c => !c.role || /main|featured/i.test(c.role)).map(c => (c.name || '').trim()).filter(Boolean)
        : [];
      const uniqueContribs = [];
      const seenC = new Set();
      for (const cn of contribs) {
        const nc = normalizeStr(cn);
        if (nc && !seenC.has(nc)) {
          seenC.add(nc);
          uniqueContribs.push(cn);
        }
      }
      artistCreditsCheckedKeys.add(k);
      if (uniqueContribs.length > 1) {
        const fullCredits = uniqueContribs.join(' x ');
        saveArtistCredits(track.artist, track.title, fullCredits);
        applyEnrichedCreditsToUi(track, fullCredits);
        return fullCredits;
      }
      return null;
    } catch (_) {
      return null;
    } finally {
      artistCreditsInflight.delete(k);
    }
  })();

  artistCreditsInflight.set(k, work);
  return work;
}

function applyEnrichedCreditsToUi(track, fullCredits) {
  if (!track || !fullCredits || !hasMultiArtists(fullCredits)) return;
  const k = getCreditsCacheKey(track.artist, track.title);
  if (state.currentTrack && getCreditsCacheKey(state.currentTrack.artist, state.currentTrack.title) === k) {
    if (normalizeStr(state.currentTrack.artist) !== normalizeStr(fullCredits)) {
      state.currentTrack.artist = fullCredits;
      if (playerArtist) playerArtist.innerHTML = formatArtistPills(fullCredits);
      if (amTrackArtist) amTrackArtist.innerHTML = formatArtistPills(fullCredits);
      const lyrArtEl = document.getElementById('amLyricsTrackArtist');
      if (lyrArtEl) lyrArtEl.textContent = fullCredits.replace(/\s+x\s+/gi, ', ');
      updateMediaSession(state.currentTrack);
    }
  }
  if (state.currentMode === 'playlist' && state.userPlaylist?.some(p => getCreditsCacheKey(p.artist, p.title) === k)) {
    clearTimeout(applyEnrichedCreditsToUi._plTimer);
    applyEnrichedCreditsToUi._plTimer = setTimeout(() => {
      if (state.currentMode === 'playlist') renderPlaylistTracklist();
    }, 120);
  }
}

async function enrichPlaylistCreditsInBackground(list) {
  if (!Array.isArray(list) || list.length === 0) return;
  const missing = list.filter(t => t && t.title && t.artist && !hasMultiArtists(getDisplayArtist(t)) && !artistCreditsCheckedKeys.has(getCreditsCacheKey(t.artist, t.title)));
  for (let i = 0; i < missing.length; i += 4) {
    await Promise.all(missing.slice(i, i + 4).map(t => enrichTrackArtistsAsync(t).catch(() => null)));
  }
}

function formatArtistPills(artistString) {
  if (!artistString) return '';
  const rawParts = artistString.split(/\s*(?:&amp;|&|,|\/|\\|\bft\.?|\bfeat\.?|\bcon\b)\s*|\s+[xX]\s+/i);
  const seen = new Set();
  const validPills = [];

  for (let i = 0; i < rawParts.length; i++) {
    const name = cleanArtistName(rawParts[i]);
    if (!name || name.length < 2 || /^(?:&|&amp;|,|[xX]|ft\.?|feat\.?|con|y|and)$/i.test(name)) continue;
    const norm = normalizeStr(name);
    if (!seen.has(norm)) {
      seen.add(norm);
      validPills.push(name);
    }
  }

  if (validPills.length === 0) return escapeHtml(artistString);

  return validPills.map((name, idx) => {
    const pill = `<span class="artist-clickable-pill" data-artist="${escapeHtml(name)}" title="Ver perfil de ${escapeHtml(name)}">${escapeHtml(name)}</span>`;
    if (idx === 0) return pill;
    return `<span class="artist-separator">x</span> ${pill}`;
  }).join(' ');
}

// Global delegate para clicks en pastillas de artistas individuales
document.addEventListener('click', (e) => {
  const pill = e.target.closest('.artist-clickable-pill');
  if (pill) {
    e.stopPropagation();
    e.preventDefault();
    const artist = pill.getAttribute('data-artist');
    if (artist) openArtistProfile(artist);
  }
});

// ========================================================
async function openArtistProfile(artistName, navOpts = {}) {
  if (!artistName) return;
  const fromHistory = !!navOpts.fromHistory;
  // Cerrar el reproductor fullscreen si estaba abierto para que el perfil sea visible de inmediato
  if (appleMusicState.isOpen && !fromHistory) {
    closeAppleMusicModal({ fromHistory: true });
  }
  const cleanName = artistName.split(/\s+(?:x|X|&|ft\.?|feat\.?|con)\s+|\s*[,&]\s*/i)[0].trim() || artistName.trim();

  state.previousMode = state.currentMode;
  if (!fromHistory) pushNavState({ view: 'artist', artistName: cleanName });

  const artistDetailView = document.getElementById('artistDetailView');
  const artistHeroContent = document.getElementById('artistHeroContent');
  const artistContentContainer = document.getElementById('artistContentContainer');
  const playlistSection = document.getElementById('playlistSection');

  if (homeSection) homeSection.classList.add('hidden');
  if (catalogSection) catalogSection.classList.add('hidden');
  if (albumDetailView) albumDetailView.classList.add('hidden');
  if (playlistSection) playlistSection.classList.add('hidden');
  if (artistDetailView) artistDetailView.classList.remove('hidden');

  window.scrollTo({ top: 120, behavior: 'smooth' });

  if (artistHeroContent) {
    artistHeroContent.innerHTML = `
      <div style="text-align: center; width: 100%; padding: 3rem 0;">
        <div class="vice-spinner"><div class="inner-vi">VI</div></div>
        <p style="font-family: var(--font-mono); color: var(--vice-pink); margin-top: 1rem;">CARGANDO PERFIL OFICIAL DE ${cleanName.toUpperCase()}...</p>
      </div>
    `;
  }
  if (artistContentContainer) artistContentContainer.innerHTML = '';

  try {
    const artistSearch = await fetchDeezerJsonp(`/search/artist?q=${encodeURIComponent(cleanName)}&limit=1`);
    const artistObj = (artistSearch && artistSearch.data && artistSearch.data.length > 0) ? artistSearch.data[0] : null;

    const artistId = artistObj ? artistObj.id : null;
    const artistPhoto = artistObj ? (artistObj.picture_xl || artistObj.picture_big) : 'https://via.placeholder.com/400/1a0933/ff2a85?text=VICE';
    const artistFans = artistObj ? (artistObj.nb_fan ? `${artistObj.nb_fan.toLocaleString()} seguidores` : 'Oficial') : 'Leonida State';

    if (artistHeroContent) {
      artistHeroContent.innerHTML = `
        <div class="artist-hero-card">
          <div class="artist-hero-backdrop" style="background-image: url('${artistPhoto}');"></div>
          <div class="artist-avatar-wrap">
            <img src="${artistPhoto}" alt="${cleanName}" class="artist-avatar-img" onerror="this.src='https://via.placeholder.com/400/1a0933/ff2a85?text=VICE'">
          </div>
          <div class="artist-hero-info">
            <div class="artist-badge-verified">
              <span>✓ ARTISTA VERIFICADO 🇨🇴</span>
            </div>
            <h2 class="artist-hero-name">${cleanName}</h2>
            <div class="artist-hero-stats">
              <span>👥 ${artistFans}</span>
              <span>📀 Audio Master Studio</span>
            </div>
          </div>
        </div>
      `;
    }

    setupArtistNavTabs(cleanName, artistId);
    switchArtistTab('top', cleanName, artistId);

  } catch (err) {
    console.error('Error cargando perfil de artista:', err);
    if (artistHeroContent) {
      artistHeroContent.innerHTML = `<p style="color: #ff2a85; padding: 2rem;">Error al cargar perfil de ${cleanName}: ${err.message}</p>`;
    }
  }
}

function setupArtistNavTabs(artistName, artistId) {
  const tabs = [
    { id: 'btnArtistTabTop', mode: 'top' },
    { id: 'btnArtistTabAlbums', mode: 'albums' },
    { id: 'btnArtistTabRemixes', mode: 'remixes' },
    { id: 'btnArtistTabAll', mode: 'all' }
  ];

  tabs.forEach(t => {
    const btn = document.getElementById(t.id);
    if (btn) {
      btn.onclick = () => {
        tabs.forEach(other => {
          const ob = document.getElementById(other.id);
          if (ob) ob.classList.remove('active');
        });
        btn.classList.add('active');
        switchArtistTab(t.mode, artistName, artistId);
      };
    }
  });

  const btnTop = document.getElementById('btnArtistTabTop');
  if (btnTop) btnTop.classList.add('active');
}

async function switchArtistTab(mode, artistName, artistId) {
  const artistContentContainer = document.getElementById('artistContentContainer');
  if (!artistContentContainer) return;

  artistContentContainer.innerHTML = `
    <div style="text-align: center; width: 100%; padding: 2.5rem 0;">
      <div class="vice-spinner"><div class="inner-vi">VI</div></div>
      <p style="font-family: var(--font-mono); color: var(--vice-cyan); margin-top: 1rem;">CARGANDO CONTENIDO...</p>
    </div>
  `;

  try {
    if (mode === 'top') {
      let tracksData = null;
      if (artistId) {
        tracksData = await fetchDeezerJsonp(`/artist/${artistId}/top?limit=10`);
      }
      if (!tracksData || !tracksData.data || tracksData.data.length === 0) {
        tracksData = await fetchDeezerJsonp(`/search?q=${encodeURIComponent(artistName)}&limit=10`);
      }

      const tracks = tracksData?.data || [];
      if (tracks.length === 0) {
        artistContentContainer.innerHTML = `<p style="padding: 2rem; color: var(--text-dim); text-align: center;">No se encontraron canciones destacadas.</p>`;
        return;
      }

      const wrapper = document.createElement('div');
      wrapper.className = 'top-ranking-wrapper';
      wrapper.innerHTML = `
        <h3 style="font-family: var(--font-logo); font-style: italic; font-size: 1.3rem; margin-bottom: 1rem; color: #fff;">
          🔥 CANCIONES MÁS POPULARES DE ${artistName.toUpperCase()}
        </h3>
        <div class="top-ranking-list"></div>
      `;
      const listEl = wrapper.querySelector('.top-ranking-list');

      tracks.forEach((track, index) => {
        const row = document.createElement('div');
        row.className = `ranking-row ${index === 0 ? 'rank-first' : ''}`;
        const rankStr = index < 9 ? `0${index + 1}` : `${index + 1}`;
        const cover = track.album ? (track.album.cover_xl || track.album.cover_big) : 'https://via.placeholder.com/80/1a0933/ff2a85?text=VI';
        const albumTitle = track.album ? track.album.title : 'Sencillo';
        const albumId = track.album ? `deezer_${track.album.id}` : null;
        const durationFormatted = formatTime(track.duration || 0);

        row.innerHTML = `
          <div class="ranking-num">${index === 0 ? '👑 01' : rankStr}</div>
          <div class="ranking-track-cell">
            <div class="ranking-thumb-wrap">
              <img src="${cover}" alt="${track.title}" class="ranking-thumb-img" loading="lazy">
              <div class="ranking-thumb-play">▶</div>
            </div>
            <div class="ranking-track-meta">
              <span class="ranking-track-title" title="${track.title}">${track.title}</span>
              <span class="ranking-track-artist">${formatArtistPills(
                Array.isArray(track.contributors) && track.contributors.length > 1
                  ? track.contributors.map(c => c.name).filter(Boolean).join(' x ')
                  : (track.artist ? (track.artist.name || track.artist) : artistName)
              )}</span>
            </div>
          </div>
          <div class="ranking-album-cell">
            <span class="ranking-album-link" title="${albumTitle}">${albumTitle}</span>
          </div>
          <div class="ranking-time-cell">${durationFormatted}</div>
          <div class="ranking-actions-cell">
            <button class="btn-rank-action btn-rank-full" title="Reproducir canción completa HD">▶ <span>REPRODUCIR</span></button>
            <button class="btn-track-more" title="Más opciones (Descargar MP3, FLAC, Cola)">
              <svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18">
                <circle cx="5" cy="12" r="2.2"></circle>
                <circle cx="12" cy="12" r="2.2"></circle>
                <circle cx="19" cy="12" r="2.2"></circle>
              </svg>
            </button>
          </div>
        `;

        const playArtistFull = () => {
          playFullSong(track.artist ? track.artist.name : artistName, track.title, cover, albumTitle, track.duration, track.preview);
        };

        row.addEventListener('pointerenter', () => prewarmTrackVideoIds([track]), { once: true });
        row.querySelector('.ranking-thumb-wrap').addEventListener('click', (e) => { e.stopPropagation(); playArtistFull(); });
        row.querySelector('.btn-rank-full').addEventListener('click', (e) => {
          e.stopPropagation();
          playArtistFull();
        });
        row.querySelector('.btn-track-more').addEventListener('click', (e) => {
          e.stopPropagation();
          openTrackContextMenu({
            title: track.title,
            artist: track.artist ? track.artist.name : artistName,
            cover: cover,
            album: albumTitle,
            preview: track.preview,
            audioUrl: track.preview,
            lucidaUrl: track.lucidaUrl
          }, e.currentTarget);
        });

        if (albumId) {
          const albLink = row.querySelector('.ranking-album-link');
          if (albLink) {
            albLink.style.cursor = 'pointer';
            albLink.addEventListener('click', (e) => {
              e.stopPropagation();
              openAlbumDetail(albumId);
            });
          }
        }

        listEl.appendChild(row);
      });

      artistContentContainer.innerHTML = '';
      artistContentContainer.appendChild(wrapper);
      prewarmTrackVideoIds(tracks.slice(0, 8));

    } else if (mode === 'albums') {
      const albData = await fetchDeezerJsonp(`/search/album?q=${encodeURIComponent(artistName)}&limit=25`);
      const albums = albData?.data || [];

      if (albums.length === 0) {
        artistContentContainer.innerHTML = `<p style="padding: 2rem; color: var(--text-dim); text-align: center;">No se encontraron álbumes registrados para este artista.</p>`;
        return;
      }

      const grid = document.createElement('div');
      grid.className = 'results-grid';
      let shownAlbums = 8;

      const renderArtistAlbumSlice = () => {
        grid.innerHTML = '';
        albums.slice(0, shownAlbums).forEach(a => {
          const card = document.createElement('div');
          card.className = 'album-card';
          const cover = a.cover_xl || a.cover_big || a.cover_medium;
          card.innerHTML = `
            <div class="album-cover-wrapper" title="Clic para ver discografía">
              <img src="${cover}" alt="${a.title}" class="album-cover-img" loading="lazy">
              <div class="cover-overlay-hint"><span>💿 ABRIR ÁLBUM</span></div>
            </div>
            <div class="album-info">
              <h4 class="album-title" title="${a.title}">${a.title}</h4>
              <p class="album-artist">${a.artist ? a.artist.name : artistName}</p>
              <div class="album-meta">
                <span class="album-tracks-count">${a.nb_tracks || '—'} canciones</span>
                <span class="album-type-badge">ÁLBUM</span>
              </div>
            </div>
          `;
          card.addEventListener('click', () => openAlbumDetail(`deezer_${a.id}`));
          grid.appendChild(card);
        });
      };
      renderArtistAlbumSlice();

      artistContentContainer.innerHTML = `
        <h3 style="font-family: var(--font-logo); font-style: italic; font-size: 1.3rem; margin-bottom: 0.5rem; color: #fff;">
          📀 DISCOGRAFÍA Y ÁLBUMES DE ${artistName.toUpperCase()}
        </h3>
      `;
      artistContentContainer.appendChild(grid);
      if (albums.length > shownAlbums) {
        const moreWrap = document.createElement('div');
        moreWrap.className = 'grid-show-more-wrap';
        const moreBtn = document.createElement('button');
        moreBtn.className = 'btn-show-more-grid';
        moreBtn.textContent = 'VER MÁS ÁLBUMES +';
        moreBtn.addEventListener('click', () => {
          shownAlbums += 8;
          renderArtistAlbumSlice();
          if (shownAlbums >= albums.length) moreWrap.remove();
        });
        moreWrap.appendChild(moreBtn);
        artistContentContainer.appendChild(moreWrap);
      }

    } else if (mode === 'remixes') {
      const remixData = await fetchDeezerJsonp(`/search?q=${encodeURIComponent(artistName + ' remix')}&limit=25`);
      const tracks = remixData?.data || [];

      if (tracks.length === 0) {
        artistContentContainer.innerHTML = `<p style="padding: 2rem; color: var(--text-dim); text-align: center;">No se encontraron remixes oficiales de este artista.</p>`;
        return;
      }

      renderArtistTrackCards(tracks, artistName, '🎛️ REMIXES OFICIALES DE', artistContentContainer);

    } else if (mode === 'all') {
      const allData = await fetchDeezerJsonp(`/search?q=${encodeURIComponent(artistName)}&limit=35`);
      const tracks = allData?.data || [];

      if (tracks.length === 0) {
        artistContentContainer.innerHTML = `<p style="padding: 2rem; color: var(--text-dim); text-align: center;">No se encontraron canciones.</p>`;
        return;
      }

      renderArtistTrackCards(tracks, artistName, '🎵 TODAS LAS CANCIONES DE', artistContentContainer);
    }

  } catch (tabErr) {
    console.error('Error al cambiar pestaña de artista:', tabErr);
    artistContentContainer.innerHTML = `<p style="padding: 2rem; color: var(--text-dim); text-align: center;">Error al cargar contenido.</p>`;
  }
}

function renderArtistTrackCards(tracks, artistName, titlePrefix, container) {
  container.innerHTML = `
    <h3 style="font-family: var(--font-logo); font-style: italic; font-size: 1.3rem; margin-bottom: 0.5rem; color: #fff;">
      ${titlePrefix} ${artistName.toUpperCase()}
    </h3>
  `;
  const grid = document.createElement('div');
  grid.className = 'results-grid';

  tracks.forEach(track => {
    const card = document.createElement('div');
    card.className = 'album-card track-card-modern';
    const cover = track.album ? (track.album.cover_xl || track.album.cover_big) : (track.artist ? track.artist.picture_xl : '');
    const albumTitle = track.album ? track.album.title : 'Sencillo';
    const albumId = track.album ? `deezer_${track.album.id}` : null;
    const fullTrackArtist = getFullArtistCredits(track.artist ? (track.artist.name || track.artist) : artistName, track.title);

    card.innerHTML = `
      <div class="album-cover-wrapper" title="Clic para escuchar o ver álbum">
        <img class="album-cover" src="${cover}" alt="${track.title}" loading="lazy">
        <div class="cover-overlay-hint"><span>${albumId ? '💿 VER ÁLBUM' : '▶ ESCUCHAR'}</span></div>
      </div>
      <div class="album-info">
        <h3 class="album-title" title="${track.title}">${track.title}</h3>
        <p class="album-artist">${formatArtistPills(fullTrackArtist)}</p>
        <div class="track-card-actions-single">
          <button class="btn-card-action btn-card-full btn-single-full" title="Reproducir canción completa HD">
            ▶ <span>REPRODUCIR</span>
          </button>
          <button class="btn-track-more btn-single-more" title="Más opciones (Descargar MP3 320, FLAC, Cola, Álbum)">
            <svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18">
              <circle cx="5" cy="12" r="2.2"></circle>
              <circle cx="12" cy="12" r="2.2"></circle>
              <circle cx="19" cy="12" r="2.2"></circle>
            </svg>
          </button>
        </div>
      </div>
    `;

    card.addEventListener('pointerenter', () => prewarmTrackVideoIds([{ ...track, artist: fullTrackArtist }]), { once: true });

    card.querySelector('.album-cover-wrapper').addEventListener('click', (e) => {
      e.stopPropagation();
      if (albumId) openAlbumDetail(albumId);
      else playFullSong(fullTrackArtist, track.title, cover, albumTitle, track.duration, track.preview);
    });

    card.querySelector('.btn-single-full').addEventListener('click', (e) => {
      e.stopPropagation();
      state.currentTrack = { id: track.id ? `deezer_${track.id}` : null, deezerId: track.id, title: track.title, artist: fullTrackArtist };
      playFullSong(fullTrackArtist, track.title, cover, albumTitle, track.duration, track.preview);
    });

    const moreBtn = card.querySelector('.btn-single-more');
    if (moreBtn) {
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openTrackContextMenu({
          title: track.title,
          artist: fullTrackArtist,
          album: albumTitle,
          albumId: albumId,
          cover: cover,
          preview: track.preview,
          audioUrl: track.preview,
          lucidaUrl: track.lucidaUrl
        }, e.currentTarget);
      });
    }

    grid.appendChild(card);
  });

  container.appendChild(grid);
}

// ========================================================
// SISTEMA OFICIAL MEDIA SESSION (Control Nativo Móvil, Pantalla de Bloqueo y Chrome)
// Oculta 100% cualquier rastro o procedencia de YouTube
// ========================================================
let mediaSessionActionsConfigured = false;

function setupMediaSessionActions() {
  if (mediaSessionActionsConfigured || !('mediaSession' in navigator)) return;
  mediaSessionActionsConfigured = true;

  const handlers = [
    ['play', () => {
      togglePlayPause();
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
    }],
    ['pause', () => {
      togglePlayPause();
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
    }],
    ['previoustrack', () => {
      playPreviousTrack();
    }],
    ['nexttrack', () => {
      playNextTrack();
    }],
    ['seekbackward', (details) => {
      seekDelta(-(details.seekOffset || 10));
    }],
    ['seekforward', (details) => {
      seekDelta(details.seekOffset || 10);
    }],
    ['seekto', (details) => {
      if (details.seekTime !== undefined) {
        if ((state.playbackSource === 'full_yt' || state.playbackSource === 'full') && ytPlayer && typeof ytPlayer.seekTo === 'function') {
          ytPlayer.seekTo(details.seekTime, true);
        } else if (state.audio) {
          state.audio.currentTime = details.seekTime;
        }
      }
    }]
  ];

  for (const [action, handler] of handlers) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch (e) {
      // Ignorar si el navegador no soporta alguna acción específica
    }
  }
}

function buildMediaArtworkArray(rawCover) {
  let coverUrl = (rawCover || '').trim();
  if (!coverUrl || coverUrl.includes('b4bb0e181bbcaae7')) {
    coverUrl = 'https://cdn-images.dzcdn.net/images/cover/11f74a8d83139d8fd211c0254f3c113c/1000x1000-000000-80-0-0.jpg';
  }
  if (coverUrl.startsWith('http://')) {
    coverUrl = coverUrl.replace('http://', 'https://');
  }

  // Generar resoluciones reales para iOS Lock Screen / Android SystemUI sin tamaños falsos
  if (coverUrl.includes('cdn-images.dzcdn.net/images/cover/') && /\/\d+x\d+/.test(coverUrl)) {
    const hd1000 = coverUrl.replace(/\/\d+x\d+/, '/1000x1000');
    const hd500 = coverUrl.replace(/\/\d+x\d+/, '/500x500');
    const hd250 = coverUrl.replace(/\/\d+x\d+/, '/250x250');
    return [
      { src: hd1000, sizes: '1000x1000', type: 'image/jpeg' },
      { src: hd500, sizes: '500x500', type: 'image/jpeg' },
      { src: hd250, sizes: '250x250', type: 'image/jpeg' }
    ];
  }
  if (coverUrl.includes('mzstatic.com') && /\/\d+x\d+/.test(coverUrl)) {
    const hd1000 = coverUrl.replace(/\/\d+x\d+[^/]*/, '/1000x1000bb.jpg');
    const hd500 = coverUrl.replace(/\/\d+x\d+[^/]*/, '/500x500bb.jpg');
    return [
      { src: hd1000, sizes: '1000x1000', type: 'image/jpeg' },
      { src: hd500, sizes: '500x500', type: 'image/jpeg' }
    ];
  }
  return [
    { src: coverUrl, sizes: '512x512', type: 'image/jpeg' }
  ];
}

function updateMediaSession(track) {
  if (!('mediaSession' in navigator)) return;
  try {
    const rawCover = (track && track.cover) || (state.currentTrack && state.currentTrack.cover) || (state.currentAlbum && state.currentAlbum.coverXl) || '';
    const artwork = buildMediaArtworkArray(rawCover);
    if (artwork[0] && artwork[0].src) {
      const preloadImg = new Image();
      preloadImg.src = artwork[0].src;
    }

    const title = (track && track.title) || (state.currentTrack && state.currentTrack.title) || 'Vice Music';
    const artist = (track && track.artist) || (state.currentTrack && state.currentTrack.artist) || 'Vice Music Official';
    const album = (track && track.album) || (state.currentAlbum && state.currentAlbum.title) || title;

    navigator.mediaSession.metadata = new MediaMetadata({
      title: title,
      artist: artist,
      album: album,
      artwork: artwork
    });

    navigator.mediaSession.playbackState = state.isPlaying ? 'playing' : 'paused';
    setupMediaSessionActions();
  } catch (err) {
    console.warn('[MediaSession] Error al sincronizar metadatos:', err.message);
  }
}

function updateMediaSessionPosition(position, duration) {
  if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
  try {
    if (duration > 0 && position >= 0 && position <= duration) {
      navigator.mediaSession.setPositionState({
        duration: duration,
        playbackRate: state.currentSpeed || 1,
        position: position
      });
    }
  } catch (e) {}
}

// ========================================================
// REPRODUCTOR UNIFICADO (100% CANCIÓN COMPLETA HD)
// ========================================================
let currentPlayRequestId = 0;

function loadTrack(track) {
  if (!track) return;
  playFullSong(
    track.artist || 'Artista',
    track.title || 'Pista',
    track.cover || null,
    track.album || null,
    track.duration || 0,
    track.audioUrl || track.preview || null,
    track.videoId || track.video_id || null
  );
}

function destroyAudioHls(audioEl) {
  if (!audioEl) return;
  if (audioEl._hlsInstance) {
    try { audioEl._hlsInstance.destroy(); } catch (_) {}
    audioEl._hlsInstance = null;
  }
}

function attachAudioStream(audioEl, streamInfo, onReady, onErr, options = {}) {
  if (!audioEl || !streamInfo) {
    if (onErr) onErr(new Error('Sin stream'));
    return;
  }
  destroyAudioHls(audioEl);
  if (audioEl._streamErrHandler) {
    audioEl.removeEventListener('error', audioEl._streamErrHandler);
    audioEl._streamErrHandler = null;
  }
  if (audioEl._streamCanPlayHandler) {
    audioEl.removeEventListener('canplay', audioEl._streamCanPlayHandler);
    audioEl._streamCanPlayHandler = null;
  }
  if (!options.keepAudioSession) {
    try { audioEl.pause(); } catch (_) {}
  }

  const hlsUrl = typeof streamInfo === 'string' ? (streamInfo.includes('.m3u8') ? streamInfo : null) : streamInfo.hlsUrl;
  const directUrl = typeof streamInfo === 'string' ? (streamInfo.includes('.m3u8') ? null : streamInfo) : (streamInfo.progUrl || null);
  const immediatePlay = !!options.immediate;

  if (hlsUrl && audioEl.canPlayType('application/vnd.apple.mpegurl')) {
    audioEl._streamErrHandler = (e) => { if (onErr) onErr(e); };
    audioEl.addEventListener('error', audioEl._streamErrHandler, { once: true });
    audioEl.src = hlsUrl;
    if (immediatePlay) {
      // iOS Safari / Brave WebKit requiere invocar play() de inmediato sin esperar canplay asíncrono
      if (onReady) onReady();
    } else {
      audioEl._streamCanPlayHandler = () => { if (onReady) onReady(); };
      audioEl.addEventListener('canplay', audioEl._streamCanPlayHandler, { once: true });
      audioEl.load();
    }
    return;
  }

  if (hlsUrl && window.Hls && Hls.isSupported()) {
    const hls = new Hls({ enableWorker: true, lowLatencyMode: false });
    audioEl._hlsInstance = hls;
    let settled = false;
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (!settled) {
        settled = true;
        if (onReady) onReady();
      }
    });
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (data && data.fatal) {
        if (directUrl && !settled) {
          settled = true;
          destroyAudioHls(audioEl);
          audioEl._streamErrHandler = (e) => { if (onErr) onErr(e); };
          audioEl.addEventListener('error', audioEl._streamErrHandler, { once: true });
          audioEl.src = directUrl;
          if (immediatePlay) {
            if (onReady) onReady();
          } else {
            audioEl._streamCanPlayHandler = () => { if (onReady) onReady(); };
            audioEl.addEventListener('canplay', audioEl._streamCanPlayHandler, { once: true });
            audioEl.load();
          }
          return;
        }
        destroyAudioHls(audioEl);
        if (!settled) {
          settled = true;
          if (onErr) onErr(new Error(data.details || 'HLS fatal'));
        }
      }
    });
    hls.loadSource(hlsUrl);
    hls.attachMedia(audioEl);
    return;
  }

  if (directUrl) {
    audioEl._streamErrHandler = (e) => { if (onErr) onErr(e); };
    audioEl.addEventListener('error', audioEl._streamErrHandler, { once: true });
    audioEl.src = directUrl;
    if (immediatePlay) {
      if (onReady) onReady();
    } else {
      audioEl._streamCanPlayHandler = () => { if (onReady) onReady(); };
      audioEl.addEventListener('canplay', audioEl._streamCanPlayHandler, { once: true });
      audioEl.load();
    }
    return;
  }

  if (onErr) onErr(new Error('Navegador sin soporte HLS/MP3'));
}

async function fetchScStreamFast(artist, title, duration = 0, timeoutMs = 2500) {
  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    const url = `/api/sc-stream?artist=${encodeURIComponent(artist || '')}&title=${encodeURIComponent(title || '')}&duration=${encodeURIComponent(parseDurationSec(duration || 0))}`;
    const res = await fetch(url, ctrl ? { signal: ctrl.signal } : {});
    if (timer) clearTimeout(timer);
    if (!res.ok) return { ok: false, scAudio: null };
    const d = await res.json();
    return { ok: true, scAudio: d && d.scAudio ? d.scAudio : null };
  } catch (_) {
    return { ok: false, scAudio: null };
  }
}

function primeAudioPlayback() {
  if (state.audio && (!state.audio.src || state.audio.src.startsWith('data:audio/wav'))) {
    state.audio.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
    try {
      const p = state.audio.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) {}
  }
}

// PRE-CARGAR LA SIGUIENTE CANCIÓN PARA TRANSICIÓN FLUIDA CON PANTALLA APAGADA
function prefetchNextTrack() {
  try {
    const nextTrack = (typeof getUpcomingTrack === 'function') ? getUpcomingTrack() : null;
    if (nextTrack && (!nextTrack.videoId || !nextTrack.scChecked) && !nextTrack._prefetching) {
      nextTrack._prefetching = true;
      const durParam = nextTrack.duration || 0;
      const nArtist = nextTrack.artist || '';
      const nTitle = nextTrack.title || '';
      if (nextTrack.cover) {
        const preImg = new Image();
        preImg.src = nextTrack.cover;
      }
      // Pre-calentar también carátula animada y letras de la siguiente canción para cambio instantáneo sin parpadeos
      fetchMotionArtworkCached(nArtist, nextTrack.album || nTitle, nTitle).catch(() => {});
      fetchLyricsDataFast(nArtist, nTitle, durParam).catch(() => {});
      fetch(`/api/fullaudio?q=${encodeURIComponent(nArtist + ' ' + nTitle)}&artist=${encodeURIComponent(nArtist)}&title=${encodeURIComponent(nTitle)}&duration=${encodeURIComponent(durParam)}`)
        .then(r => r.json())
        .then(d => {
          if (d) {
            if (d.videoId) nextTrack.videoId = d.videoId;
            if (d.resolvedArtist) nextTrack._resolvedArtist = d.resolvedArtist;
            if (d.scAudio) { nextTrack.scAudio = d.scAudio; nextTrack.scTs = Date.now(); }
            nextTrack.scChecked = true;
            const mk = `${normalizeStr(nArtist)}:::${normalizeStr(nTitle)}`;
            const cur = videoIdMemoryCache.get(mk) || { videoId: nextTrack.videoId || null, alternatives: [] };
            videoIdMemoryCache.set(mk, {
              ...cur,
              videoId: d.videoId || cur.videoId,
              scAudio: d.scAudio || cur.scAudio || null,
              scTs: d.scAudio ? Date.now() : (cur.scTs || 0),
              scChecked: true
            });
          }
        })
        .catch(() => {})
        .finally(() => { nextTrack._prefetching = false; });
    }
  } catch (_) {}
}

// Pre-cargar en segundo plano los videoId y streams nativos de pistas visibles para arranque instantáneo en móvil
async function prewarmTrackVideoIds(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) return;
  const targets = tracks.slice(0, 18);
  // Calentar primero el bloque inicial (pistas 0-1) con margen cómodo y luego en lotes de 4
  const chunks = [targets.slice(0, 2)];
  for (let i = 2; i < targets.length; i += 4) {
    chunks.push(targets.slice(i, i + 4));
  }
  for (const batch of chunks) {
    if (!batch.length) continue;
    await Promise.all(batch.map(async (t) => {
      try {
        const title = t.title || '';
        const artist = (t.artist && t.artist.name) ? t.artist.name : (t.artist || '');
        if (!title) return;
        const memKey = `${normalizeStr(artist)}:::${normalizeStr(title)}`;
        const dur = parseDurationSec(t.duration || 0);
        if (t.videoId || videoIdMemoryCache.has(memKey)) {
          const cached = videoIdMemoryCache.get(memKey);
          if (!t.videoId && cached && cached.videoId) t.videoId = cached.videoId;
          if (!t.scAudio && cached && cached.scAudio) t.scAudio = cached.scAudio;
          // Precargar stream nativo HTML5 Hi-Fi aunque ya tenga videoId (sin envenenar cache si hay timeout)
          if (!t.scAudio && (!cached || !cached.scChecked)) {
            const scRes = await fetchScStreamFast(artist, title, dur, 4000);
            if (scRes.ok) {
              const cur = videoIdMemoryCache.get(memKey) || { videoId: t.videoId, alternatives: [] };
              videoIdMemoryCache.set(memKey, { ...cur, scAudio: scRes.scAudio || null, scChecked: true });
              if (scRes.scAudio) {
                t.scAudio = scRes.scAudio;
                if (scRes.scAudio.duration > 30) t.duration = scRes.scAudio.duration;
              }
            }
          }
          return;
        }
        const res = await fetch(`/api/fullaudio?q=${encodeURIComponent(artist + ' ' + title)}&artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}&duration=${encodeURIComponent(dur)}`);
        if (!res.ok) return;
        const data = await res.json();
        if (data && (data.videoId || data.scAudio)) {
          if (data.videoId) t.videoId = data.videoId;
          if (data.scAudio) {
            t.scAudio = data.scAudio;
            if (data.scAudio.duration > 30) t.duration = data.scAudio.duration;
          }
          videoIdMemoryCache.set(memKey, {
            videoId: data.videoId || null,
            alternatives: Array.isArray(data.alternatives) ? data.alternatives : [],
            scAudio: data.scAudio || null,
            scTs: data.scAudio ? Date.now() : 0,
            scChecked: true
          });
        }
      } catch (_) {}
    }));
  }
}

// INICIAR REPRODUCCIÓN NATIVA HTML5 (Audio Hi-Fi SoundCloud o Stream Directo MP4/AAC -> funciona con pantalla apagada, background móvil y Crossfade 10s)
function startNativeStreamPlayback(scAudio, trackObj, requestId, options = {}) {
  if (!scAudio || (!scAudio.hlsUrl && !scAudio.progUrl) || !state.activeAudio) return false;
  if (requestId !== currentPlayRequestId) return true;

  const isLiveProxy = !!(scAudio.progUrl && scAudio.progUrl.startsWith('/api/stream-live'));
  if (ytPlayer && typeof ytPlayer.pauseVideo === 'function') {
    try { ytPlayer.pauseVideo(); } catch (_) {}
  }
  stopYtProgress();

  state.playbackSource = 'full_stream';
  trackObj._triedLiveFallback = isLiveProxy;
  if (scAudio.duration > 30) {
    const prevDur = Number(trackObj.duration || 0);
    trackObj.duration = scAudio.duration;
    if (state.currentTrack) state.currentTrack.duration = scAudio.duration;
    if (totalTimeLabel) totalTimeLabel.innerText = formatTime(scAudio.duration);
    // Si el stream real (ej: SoundCloud 227s) difiere >=5s de la duración de Deezer/letra cargada (ej: 234s), re-sincronizar letra exacta
    const refDur = Number(appleMusicState.lyricsMetaDur || prevDur || 0);
    if (refDur > 30 && Math.abs(scAudio.duration - refDur) >= 5 && appleMusicState.trackKey) {
      fetchAppleMusicLyrics(trackObj.artist, trackObj.title, scAudio.duration);
    }
  }
  if (playerModeBadge) {
    playerModeBadge.innerText = isLiveProxy ? '🎧 AUDIO COMPLETO NATIVO' : '🎧 AUDIO HI-FI OFICIAL';
    playerModeBadge.className = 'spec-pill gold';
  }

  ensurePlaybackAudioSession();
  const audioEl = state.activeAudio;
  const fadeInMs = Number(options.fadeInMs || 0);
  audioEl.volume = fadeInMs > 0 ? 0 : 1;
  audioEl.loop = false;
  audioEl.playbackRate = state.currentSpeed || 1;

  let stallTimer = null;
  let fallbackTriggered = false;
  const triggerFallbackOnce = (reason) => {
    if (fallbackTriggered || requestId !== currentPlayRequestId) return;
    fallbackTriggered = true;
    if (stallTimer) clearTimeout(stallTimer);
    if (isLiveProxy) serverStreamLiveDisabled = true;
    if (isLiveProxy && trackObj.videoId) {
      console.warn('[Native Live Fallback -> YT]', reason);
      startYtFallbackForTrack(trackObj, requestId);
    } else if (!isLiveProxy && trackObj.videoId && !trackObj._triedLiveFallback && !serverStreamLiveDisabled) {
      trackObj._triedLiveFallback = true;
      startNativeStreamPlayback({ progUrl: `/api/stream-live?v=${trackObj.videoId}`, duration: trackObj.duration || 0 }, trackObj, requestId, options);
    } else if (trackObj.videoId) {
      startYtFallbackForTrack(trackObj, requestId);
    } else {
      // Si SoundCloud falló (ej: URL firmada expirada) y no había videoId en caché, resolver YouTube oficial bajo demanda
      fetch(`/api/fullaudio?videoOnly=1&q=${encodeURIComponent((trackObj.artist || '') + ' ' + (trackObj.title || ''))}&artist=${encodeURIComponent(trackObj.artist || '')}&title=${encodeURIComponent(trackObj.title || '')}&duration=${encodeURIComponent(trackObj.duration || 0)}`)
        .then(r => r.json())
        .then(d => {
          if (requestId !== currentPlayRequestId || !d || !d.videoId) return;
          trackObj.videoId = d.videoId;
          trackObj.alternativeVideoIds = Array.isArray(d.alternatives) ? d.alternatives : [];
          startYtFallbackForTrack(trackObj, requestId);
        }).catch(() => {});
    }
  };

  if (isLiveProxy) {
    const onStarted = () => { if (stallTimer) clearTimeout(stallTimer); };
    audioEl.addEventListener('playing', onStarted, { once: true });
    stallTimer = setTimeout(() => {
      if (requestId === currentPlayRequestId && state.playbackSource === 'full_stream' && (audioEl.paused || audioEl.readyState < 2)) {
        audioEl.removeEventListener('playing', onStarted);
        triggerFallbackOnce('Timeout 5s en stream-live');
      }
    }, 5200);
  }

  attachAudioStream(
    audioEl,
    scAudio,
    () => {
      if (requestId !== currentPlayRequestId || fallbackTriggered) return;
      audioEl.volume = fadeInMs > 0 ? 0 : 1;
      audioEl.playbackRate = state.currentSpeed || 1;
      audioEl.play().then(() => {
        if (stallTimer) clearTimeout(stallTimer);
        if (requestId !== currentPlayRequestId || fallbackTriggered) return;
        if (fadeInMs > 0) runVolumeFadeInAudio(audioEl, fadeInMs);
        setPlayingState(true);
        updateMediaSession(trackObj);
        setTimeout(() => {
          if (requestId === currentPlayRequestId && state.currentTrack) updateMediaSession(state.currentTrack);
        }, 450);
        if (trackObj.duration > 30) updateMediaSessionPosition(0, trackObj.duration);
        setTimeout(prefetchNextTrack, 1200);
      }).catch((playErr) => {
        triggerFallbackOnce(playErr?.message || 'play blocked');
      });
    },
    (err) => {
      triggerFallbackOnce(err?.message || 'stream error');
    },
    { immediate: true, keepAudioSession: !!options.keepAudioSession }
  );
  return true;
}

function startYtFallbackForTrack(trackObj, requestId, options = {}) {
  if (requestId !== currentPlayRequestId || !trackObj || !trackObj.videoId) return;
  ensurePlaybackAudioSession();
  destroyAudioHls(state.activeAudio);
  if (state.activeAudio) {
    try { state.activeAudio.pause(); } catch (_) {}
  }
  state.playbackSource = 'full';
  if (playerModeBadge) {
    playerModeBadge.innerText = '🎧 CANCIÓN COMPLETA';
    playerModeBadge.className = 'spec-pill gold';
  }
  initYtPlayer();
  const fadeInMs = Number(options.fadeInMs || 0);
  if (ytPlayer && typeof ytPlayer.loadVideoById === 'function') {
    try {
      pendingFadeInMs = fadeInMs;
      if (typeof ytPlayer.unMute === 'function') ytPlayer.unMute();
      if (typeof ytPlayer.setVolume === 'function') ytPlayer.setVolume(fadeInMs > 0 ? 0 : 100);
      ytPlayer.loadVideoById(trackObj.videoId);
      ytPlayer.playVideo();
      if (typeof ytPlayer.setPlaybackRate === 'function') ytPlayer.setPlaybackRate(state.currentSpeed);
      setPlayingState(true);
      startYtProgress();
      updateMediaSession(trackObj);
      setTimeout(prefetchNextTrack, 2500);
      return;
    } catch (ytErr) {
      console.warn('[YT Fallback load error]', ytErr);
    }
  }
  ytPendingVideoId = trackObj.videoId;
  pendingFadeInMs = fadeInMs;
  setPlayingState(true);
}

// REPRODUCIR CANCIÓN 100% COMPLETA (RESPUESTA INSTANTÁNEA + METADATOS LIMPIOS HD)
async function playFullSong(artist, title, cover = null, album = null, duration = 0, preview = null, videoId = null, playOptions = {}) {
  const thisRequestId = ++currentPlayRequestId;
  ensurePlaybackAudioSession();
  cancelCrossfade();
  const fadeInMs = Number(playOptions?.fadeInMs || 0);

  // Conservar sesión de audio hardware en iOS/móvil al pasar a la siguiente pista nativa con pantalla apagada
  const willKeepIosNativeSession = IS_MOBILE_WEBKIT && state.playbackSource === 'full_stream';
  stopYtProgress();
  if (ytPlayer && typeof ytPlayer.pauseVideo === 'function') {
    try { ytPlayer.pauseVideo(); } catch (_) {}
  }
  destroyAudioHls(state.activeAudio);
  if (state.activeAudio && !willKeepIosNativeSession) {
    try {
      state.activeAudio.pause();
      state.activeAudio.currentTime = 0;
      state.activeAudio.loop = false;
    } catch (_) {}
  }

  let fullArtist = getFullArtistCredits(artist, title);
  if (state.currentAlbum && state.currentAlbum.artist) {
    const albArt = state.currentAlbum.artist;
    if ((albArt.includes('x') || albArt.includes('&') || albArt.includes('feat') || albArt.includes(',')) && 
        !fullArtist.includes('x') && !fullArtist.includes('&') && !fullArtist.includes('feat') && !fullArtist.includes(',')) {
      fullArtist = albArt;
    }
  }

  // Si no se pasó videoId directamente, buscar en memoria caché o en la playlist guardada (validando duración!)
  const callerDur = parseDurationSec(duration || 0);
  let resolvedVid = videoId;
  let resolvedScAudio = null;
  let scWasChecked = false;
  let cachedAlts = [];
  const memKey = `${normalizeStr(fullArtist)}:::${normalizeStr(title)}`;
  const rawMemKey = `${normalizeStr(artist || '')}:::${normalizeStr(title)}`;

  const isSameTrack = !!(state.currentTrack && normalizeStr(state.currentTrack.title) === normalizeStr(title));
  if (videoIdMemoryCache.has(memKey)) {
    const cached = videoIdMemoryCache.get(memKey);
    const cachedDur = cached.scAudio?.duration || 0;
    const durConflict = callerDur > 30 && cachedDur > 30 && Math.abs(cachedDur - callerDur) > 6;
    const scFresh = cached.scAudio && (!cached.scTs || (Date.now() - cached.scTs < SC_CACHE_TTL_MS));
    if (!durConflict) {
      if (!resolvedVid) resolvedVid = cached.videoId;
      resolvedScAudio = scFresh ? cached.scAudio : null;
      scWasChecked = !!cached.scChecked && (scFresh || !cached.scAudio);
      cachedAlts = [...(cached.alternatives || [])];
    }
  } else if (videoIdMemoryCache.has(rawMemKey)) {
    const cached = videoIdMemoryCache.get(rawMemKey);
    const cachedDur = cached.scAudio?.duration || 0;
    const durConflict = callerDur > 30 && cachedDur > 30 && Math.abs(cachedDur - callerDur) > 6;
    const scFresh = cached.scAudio && (!cached.scTs || (Date.now() - cached.scTs < SC_CACHE_TTL_MS));
    if (!durConflict) {
      if (!resolvedVid) resolvedVid = cached.videoId;
      resolvedScAudio = scFresh ? cached.scAudio : null;
      scWasChecked = !!cached.scChecked && (scFresh || !cached.scAudio);
      cachedAlts = [...(cached.alternatives || [])];
    }
  }
  if (state.userPlaylist && Array.isArray(state.userPlaylist)) {
    const normTitle = (title || '').trim().toLowerCase().replace(/\s*[\(\[].*?[\)\]]/gi, '').trim();
    const plMatch = state.userPlaylist.find(t => t.title && t.title.trim().toLowerCase().replace(/\s*[\(\[].*?[\)\]]/gi, '').trim() === normTitle);
    if (plMatch) {
      const hasDurConflict = callerDur > 30 && plMatch.duration > 30 && Math.abs(plMatch.duration - callerDur) > 6;
      if (!hasDurConflict) {
        if (!resolvedVid && (plMatch.videoId || plMatch.video_id)) resolvedVid = plMatch.videoId || plMatch.video_id;
        const plScFresh = plMatch.scAudio && plMatch.scTs && (Date.now() - plMatch.scTs < SC_CACHE_TTL_MS);
        if (!resolvedScAudio && plScFresh) { resolvedScAudio = plMatch.scAudio; scWasChecked = true; }
      }
    }
  }
  if (!resolvedVid && isSameTrack && state.currentTrack && state.currentTrack.videoId) {
    const curConflict = callerDur > 30 && state.currentTrack.duration > 30 && Math.abs(state.currentTrack.duration - callerDur) > 6;
    if (!curConflict) resolvedVid = state.currentTrack.videoId;
  }

  state.playbackSource = 'full';
  // Jamás heredar álbum ni albumId de un álbum abierto anteriormente (causaba que "Ojalá" abriera "Plastic Beach")
  const explicitAlbumId = playOptions?.albumId || null;
  const belongsToCurrentAlbum = !!(
    state.currentAlbum
    && Array.isArray(state.currentAlbum.tracks)
    && state.currentAlbum.tracks.some(tr => normalizeStr(tr.title) === normalizeStr(title))
    && (!album || normalizeStr(album) === normalizeStr(state.currentAlbum.title))
  );
  const trackAlbumTitle = album || (isSameTrack && state.currentTrack?.album) || (belongsToCurrentAlbum ? state.currentAlbum.title : '') || title;
  const trackAlbumId = explicitAlbumId || (isSameTrack && state.currentTrack?.albumId) || (belongsToCurrentAlbum ? state.currentAlbum.id : null);
  const trackAlbumNbTracks = Number(playOptions?.albumNbTracks || (isSameTrack && state.currentTrack?.albumNbTracks) || (belongsToCurrentAlbum ? state.currentAlbum.tracks.length : 0)) || 0;
  const trackObj = {
    title,
    artist: fullArtist,
    cover: cover || (isSameTrack && state.currentTrack?.cover) || (belongsToCurrentAlbum && state.currentAlbum?.coverXl) || 'https://via.placeholder.com/500/1a0933/ff2a85?text=VI',
    album: trackAlbumTitle,
    albumId: trackAlbumId,
    albumNbTracks: trackAlbumNbTracks,
    duration: parseDurationSec(duration || (isSameTrack && state.currentTrack?.duration) || 0),
    preview: preview || (isSameTrack && state.currentTrack?.preview) || '',
    videoId: resolvedVid || null
  };

  if (!state.history) state.history = [];
  if (state.history.length === 0 || state.history[state.history.length - 1].title !== title) {
    state.history.push({ artist: fullArtist, title, cover: trackObj.cover, album: trackObj.album, duration: trackObj.duration });
    if (state.history.length > 50) state.history.shift();
  }

  state.currentTrack = trackObj;

  playerTitle.innerText = title;
  playerArtist.innerHTML = formatArtistPills(fullArtist || 'Artista');
  if (trackObj.cover) {
    playerCover.src = trackObj.cover;
  }
  if (playerModeBadge) {
    playerModeBadge.innerText = '🎧 CANCIÓN COMPLETA';
    playerModeBadge.className = 'spec-pill gold';
  }

  const labelTextFull = (belongsToCurrentAlbum && state.currentAlbum && state.currentAlbum.label) || '';
  if (playerLabel) {
    if (labelTextFull) {
      playerLabel.innerText = '🏷️ ' + labelTextFull;
      playerLabel.style.display = 'inline-block';
    } else {
      playerLabel.style.display = 'none';
    }
  }
  currentTimeLabel.innerText = '00:00';
  const knownDur = trackObj.duration || 0;
  totalTimeLabel.innerText = knownDur > 0 ? formatTime(knownDur) : '00:00';
  progressFill.style.width = '0%';
  progressThumb.style.left = '0%';

  updateMediaSession(trackObj);
  updateAppleMusicTrackInfo(trackObj, { forceReset: !isSameTrack });

  // 1. REPRODUCCIÓN INMEDIATA: Priorizar stream nativo HTML5 Hi-Fi manteniendo la sesión iOS viva si viene de otra pista nativa
  if (resolvedScAudio) {
    trackObj.alternativeVideoIds = cachedAlts;
    trackObj.scAudio = resolvedScAudio;
    startNativeStreamPlayback(resolvedScAudio, trackObj, thisRequestId, { keepAudioSession: willKeepIosNativeSession, fadeInMs });
    return;
  }

  // Solo desbloquear WAV silencioso cuando no tenemos el stream nativo todavía
  if (!willKeepIosNativeSession) primeAudioPlayback();

  if (trackObj.videoId) {
    trackObj.alternativeVideoIds = cachedAlts;
    if (!scWasChecked) {
      const scRes = await fetchScStreamFast(fullArtist, title, trackObj.duration, 3200);
      if (thisRequestId !== currentPlayRequestId) return;
      if (scRes.ok) {
        const curMem = videoIdMemoryCache.get(memKey) || { videoId: trackObj.videoId, alternatives: cachedAlts };
        videoIdMemoryCache.set(memKey, { ...curMem, scAudio: scRes.scAudio || null, scTs: scRes.scAudio ? Date.now() : 0, scChecked: true });
        if (scRes.scAudio) {
          trackObj.scAudio = scRes.scAudio;
          startNativeStreamPlayback(scRes.scAudio, trackObj, thisRequestId, { keepAudioSession: willKeepIosNativeSession, fadeInMs });
          return;
        }
      }
    }
    if (!serverStreamLiveDisabled) {
      startNativeStreamPlayback({ progUrl: `/api/stream-live?v=${trackObj.videoId}`, duration: trackObj.duration || 0 }, trackObj, thisRequestId, { keepAudioSession: willKeepIosNativeSession, fadeInMs });
    } else {
      startYtFallbackForTrack(trackObj, thisRequestId, { fadeInMs });
    }
    return;
  }

  try {
    const durParam = trackObj.duration || 0;
    const res = await fetch(`/api/fullaudio?q=${encodeURIComponent(fullArtist + ' ' + title)}&artist=${encodeURIComponent(fullArtist || '')}&title=${encodeURIComponent(title || '')}&duration=${encodeURIComponent(durParam)}`);
    const data = await res.json();

    if (thisRequestId !== currentPlayRequestId) {
      console.log('[playFullSong] Solicitud antigua cancelada por una acción posterior');
      return;
    }

    if (data.resolvedArtist && hasMultiArtists(data.resolvedArtist)) {
      const cleanResolved = data.resolvedArtist.trim();
      saveArtistCredits(artist, title, cleanResolved);
      if (normalizeStr(cleanResolved) !== normalizeStr(state.currentTrack.artist)) {
        state.currentTrack.artist = cleanResolved;
        playerArtist.innerHTML = formatArtistPills(cleanResolved);
        if (amTrackArtist) amTrackArtist.innerHTML = formatArtistPills(cleanResolved);
        const lyrArtEl = document.getElementById('amLyricsTrackArtist');
        if (lyrArtEl) lyrArtEl.textContent = cleanResolved.replace(/\s+x\s+/gi, ', ');
        updateMediaSession(state.currentTrack);
      }
    }

    if (data.videoId || data.scAudio) {
      if (data.videoId) {
        state.currentTrack.videoId = data.videoId;
        trackObj.videoId = data.videoId;
      }
      state.currentTrack.videoTitle = data.videoTitle || '';
      trackObj.videoTitle = data.videoTitle || '';
      appleMusicState.lyricsTrackVideoTitle = data.videoTitle || '';
      state.currentTrack.alternativeVideoIds = Array.isArray(data.alternatives) ? [...data.alternatives] : [];
      if (data.scAudio) {
        trackObj.scAudio = data.scAudio;
        state.currentTrack.scAudio = data.scAudio;
      }
      const resolvedTrackDur = Number(data.scAudio?.duration || data.duration || 0);
      if (resolvedTrackDur > 30 && (!trackObj.duration || trackObj.duration <= 30)) {
        trackObj.duration = resolvedTrackDur;
        state.currentTrack.duration = resolvedTrackDur;
        totalTimeLabel.innerText = formatTime(resolvedTrackDur);
      }
      if (resolvedTrackDur > 30 && appleMusicState.lyricsMetaDur > 30 && Math.abs(resolvedTrackDur - appleMusicState.lyricsMetaDur) >= 6) {
        fetchAppleMusicLyrics(state.currentTrack.artist, state.currentTrack.title, resolvedTrackDur);
      }
      videoIdMemoryCache.set(memKey, {
        videoId: data.videoId || null,
        alternatives: state.currentTrack.alternativeVideoIds,
        scAudio: data.scAudio || null,
        scTs: data.scAudio ? Date.now() : 0,
        scChecked: true
      });

      // GUARDAR videoId Y DURACIÓN EN LA PLAYLIST (sin persistir URLs firmadas temporales scAudio que expiran!)
      if (state.userPlaylist && Array.isArray(state.userPlaylist)) {
        const pItem = state.userPlaylist.find(t => t.title && t.title.trim().toLowerCase() === title.trim().toLowerCase());
        if (pItem) {
          if (data.videoId) {
            pItem.videoId = data.videoId;
            pItem.video_id = data.videoId;
          }
          const resolvedDur = data.scAudio?.duration || data.duration || 0;
          if (resolvedDur > 30 && (!pItem.duration || pItem.duration <= 30)) {
            pItem.duration = resolvedDur;
            trackObj.duration = resolvedDur;
            totalTimeLabel.innerText = formatTime(resolvedDur);
          }
          const auth = typeof getAuthUser === 'function' ? getAuthUser() : null;
          const uName = auth ? auth.user : 'admin';
          try {
            const cleanForStorage = state.userPlaylist.map(({ scAudio, scTs, _prefetching, ...rest }) => rest);
            localStorage.setItem(`vice_playlist_${uName}`, JSON.stringify(cleanForStorage));
          } catch (_) {}
          renderPlaylistTracklist();
          if (data.videoId) {
            const cleanForServer = state.userPlaylist.map(({ scAudio, scTs, _prefetching, ...rest }) => rest);
            fetch('/api/playlist', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ user: uName, playlist: cleanForServer })
            }).catch(() => {});
          }
        }
      }

      if (data.streamLiveAvailable === false) {
        serverStreamLiveDisabled = true;
      }

      if (data.scAudio) {
        startNativeStreamPlayback(data.scAudio, trackObj, thisRequestId, { keepAudioSession: willKeepIosNativeSession, fadeInMs });
        return;
      }

      // Si stream-live nativo está disponible intentar HTML5 MP4; si Render está bloqueado por YT, pasar directo a YouTube oficial sin demora
      if (data.videoId) {
        if (!serverStreamLiveDisabled && data.streamLiveAvailable !== false) {
          startNativeStreamPlayback({ progUrl: `/api/stream-live?v=${data.videoId}`, duration: trackObj.duration || 0 }, trackObj, thisRequestId, { keepAudioSession: willKeepIosNativeSession, fadeInMs });
        } else {
          startYtFallbackForTrack(trackObj, thisRequestId, { fadeInMs });
        }
        return;
      }
    }
    showToast('❌ No se encontró el stream oficial para esta canción.');
  } catch (err) {
    console.error('Error al conectar con stream:', err);
    showToast('Error al sintonizar stream completo: ' + err.message);
  }
}

// ========================================================
// CONTROLADOR DE PROGRESO DE DESCARGA EN VIVO (BARRA NANO + WIDGET FLOTANTE)
// ========================================================
let isDownloadingMp3 = false;
let dlProgressTimer = null;
let dlHideTimeout = null;

function setDownloadProgress(percent, stepText, trackName) {
  if (dlHideTimeout) {
    clearTimeout(dlHideTimeout);
    dlHideTimeout = null;
  }
  const topBar = document.getElementById('topProgressBar');
  const topFill = document.getElementById('topProgressFill');
  const widget = document.getElementById('dlFloatingWidget');
  const widgetTrack = document.getElementById('dlWidgetTrack');
  const widgetPercent = document.getElementById('dlWidgetPercent');
  const widgetFill = document.getElementById('dlWidgetBarFill');
  const widgetStep = document.getElementById('dlWidgetStep');
  const queueBadge = document.getElementById('dlWidgetQueueBadge');

  if (topBar && topFill) {
    topBar.classList.add('active');
    topFill.style.width = `${percent}%`;
  }

  if (widget) {
    widget.classList.remove('hidden');
    if (widgetTrack && trackName) widgetTrack.innerText = trackName;
    if (widgetPercent) widgetPercent.innerText = `${Math.round(percent)}%`;
    if (widgetFill) widgetFill.style.width = `${percent}%`;
    if (widgetStep && stepText) widgetStep.innerText = stepText;
    if (queueBadge) {
      if (downloadQueue && downloadQueue.length > 0) {
        queueBadge.textContent = `+${downloadQueue.length} en espera`;
        queueBadge.classList.remove('hidden');
      } else {
        queueBadge.classList.add('hidden');
      }
    }
  }
}

function hideDownloadProgress() {
  if (dlProgressTimer) {
    clearInterval(dlProgressTimer);
    dlProgressTimer = null;
  }
  if (dlHideTimeout) {
    clearTimeout(dlHideTimeout);
    dlHideTimeout = null;
  }
  const topBar = document.getElementById('topProgressBar');
  const topFill = document.getElementById('topProgressFill');
  const widget = document.getElementById('dlFloatingWidget');

  if (topFill) topFill.style.width = '100%';
  if (widget) {
    const widgetPercent = document.getElementById('dlWidgetPercent');
    const widgetFill = document.getElementById('dlWidgetBarFill');
    const widgetStep = document.getElementById('dlWidgetStep');
    const queueBadge = document.getElementById('dlWidgetQueueBadge');
    if (widgetPercent) widgetPercent.innerText = '100%';
    if (widgetFill) widgetFill.style.width = '100%';
    if (widgetStep) widgetStep.innerText = '¡Descarga completada!';
    if (queueBadge) queueBadge.classList.add('hidden');
  }

  dlHideTimeout = setTimeout(() => {
    if (downloadQueue.length === 0 && !activeDownloadTrack) {
      if (topBar) topBar.classList.remove('active');
      if (widget) widget.classList.add('hidden');
      if (topFill) topFill.style.width = '0%';
    }
  }, 2200);
}

// ========================================================
// DESCARGAR AUDIO 320 KBPS CON METADATOS OFICIALES Y CARÁTULA HD 1000PX
// (100% EN LA MISMA PÁGINA, CON BARRA DE PROGRESO EN VIVO Y CONTROL ANTI-SPAM)
// ========================================================
async function executeSingleMp3Download(track) {
  if (!track || !track.title) return;
  const artist = track.artist || 'Desconocido';
  const title = track.title || 'Canción';
  const audioUrl = track.audioUrl || track.preview || null;
  const videoId = track.videoId || track.video_id || null;
  const extraMeta = track.extraMeta || {
    album: track.album,
    coverUrl: track.cover || track.coverXl,
    year: track.releaseDate || track.year
  };
  const triggerBtn = track.triggerBtn || null;
  const safeName = `${artist} - ${title}`.replace(/[^\w\s\-\.áéíóúñÁÉÍÓÚÑ]/g, '').trim() || 'cancion';
  const originalBtnHtml = triggerBtn ? triggerBtn.innerHTML : null;

  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.innerHTML = `<span>⏳ 320K...</span>`;
    triggerBtn.style.opacity = '0.7';
  }

  setDownloadProgress(10, 'Iniciando conexión con satélite de audio...', safeName);
  showToast(`⚡ Generando MP3 320 kbps: ${title}... Observa la barra de progreso.`);

  try {
    const albumName = extraMeta.album || (state.currentTrack ? state.currentTrack.album : '') || title;
    const albumArtistName = extraMeta.albumArtist || artist;
    const publisherName = extraMeta.publisher || extraMeta.label || '';
    const composerName = extraMeta.composer || '';
    const isrcCode = extraMeta.isrc || '';
    const releaseYear = extraMeta.year || (state.currentTrack ? state.currentTrack.releaseDate : '') || new Date().getFullYear();
    const exactReleaseDate = extraMeta.releaseDate || (state.currentTrack ? state.currentTrack.releaseDate : '') || '';
    const trackNumber = extraMeta.track || '';
    const totalTracksCount = extraMeta.totalTracks || '';
    const diskNumber = extraMeta.disk || '1';
    const musicGenre = extraMeta.genre || '';
    const coverTarget = extraMeta.coverUrl || track.cover || (state.currentTrack ? state.currentTrack.cover : '');
    const targetVideoId = videoId || (state.currentTrack && state.currentTrack.title === title ? state.currentTrack.videoId : '') || '';

    const trackDuration = track.duration || (extraMeta && extraMeta.duration) || (state.currentTrack && state.currentTrack.title === title ? state.currentTrack.duration : 0) || 0;
    const authUserObj = typeof getAuthUser === 'function' ? getAuthUser() : null;
    const authUserParam = (authUserObj && authUserObj.user) ? authUserObj.user : 'admin';

    const downloadApiUrl = `/api/download-mp3?q=${encodeURIComponent(artist + ' ' + title)}`
      + `&user=${encodeURIComponent(authUserParam)}`
      + `&videoId=${encodeURIComponent(targetVideoId)}`
      + `&title=${encodeURIComponent(title || '')}`
      + `&artist=${encodeURIComponent(artist || '')}`
      + `&duration=${encodeURIComponent(String(trackDuration))}`
      + `&albumArtist=${encodeURIComponent(albumArtistName || '')}`
      + `&album=${encodeURIComponent(albumName || '')}`
      + `&publisher=${encodeURIComponent(publisherName || '')}`
      + `&composer=${encodeURIComponent(composerName || '')}`
      + `&isrc=${encodeURIComponent(isrcCode || '')}`
      + `&year=${encodeURIComponent(String(releaseYear) || '')}`
      + `&releaseDate=${encodeURIComponent(String(exactReleaseDate) || '')}`
      + `&track=${encodeURIComponent(String(trackNumber) || '')}`
      + `&totalTracks=${encodeURIComponent(String(totalTracksCount) || '')}`
      + `&disk=${encodeURIComponent(String(diskNumber) || '')}`
      + `&genre=${encodeURIComponent(musicGenre || '')}`
      + `&cover=${encodeURIComponent(coverTarget || '')}`
      + `&filename=${encodeURIComponent(safeName)}`;

    setDownloadProgress(25, 'Extrayendo audio estéreo oficial y codificando a 320 kbps...', safeName);

    const response = await fetch(downloadApiUrl);
    if (!response.ok) {
      let errText = 'Error en el servidor (' + response.status + ')';
      let fallbackUrl = null;
      try {
        const errJson = await response.json();
        if (errJson && errJson.error) errText = errJson.error;
        if (errJson && errJson.fallbackUrl) fallbackUrl = errJson.fallbackUrl;
      } catch (_) {}
      const dlErr = new Error(errText);
      if (fallbackUrl) dlErr.fallbackUrl = fallbackUrl;
      throw dlErr;
    }

    setDownloadProgress(45, 'Transfiriendo archivo MP3 con carátula HD...', safeName);

    const reader = response.body.getReader();
    const chunks = [];
    let receivedBytes = 0;
    const contentLength = +(response.headers.get('Content-Length') || 0);

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      receivedBytes += value.length;
      const mb = (receivedBytes / 1048576).toFixed(1);
      let pct = 45;
      if (contentLength > 0) {
        pct = Math.min(98, 45 + Math.round((receivedBytes / contentLength) * 50));
      } else {
        pct = Math.min(96, 45 + Math.round(receivedBytes / 120000));
      }
      setDownloadProgress(pct, `Descargando audio oficial (${mb} MB)...`, safeName);
    }

    setDownloadProgress(99, 'Guardando archivo en tu dispositivo...', safeName);

    const blob = new Blob(chunks, { type: 'audio/mpeg' });
    const blobUrl = URL.createObjectURL(blob);
    const downloadAnchor = document.createElement('a');
    downloadAnchor.style.display = 'none';
    downloadAnchor.href = blobUrl;
    downloadAnchor.download = `${safeName}.mp3`;
    document.body.appendChild(downloadAnchor);
    try {
      downloadAnchor.click();
    } catch (_) {
      const clickEvt = new MouseEvent('click', { bubbles: true, cancelable: true, view: window });
      downloadAnchor.dispatchEvent(clickEvt);
    }

    setTimeout(() => {
      try {
        URL.revokeObjectURL(blobUrl);
        if (document.body.contains(downloadAnchor)) document.body.removeChild(downloadAnchor);
      } catch (_) {}
    }, 45000);

    setDownloadProgress(100, '¡Archivo descargado!', safeName);
    showToast(`✅ MP3 descargado: ${safeName}.mp3`);

    // Pausa para que el navegador complete la escritura del archivo
    await new Promise(r => setTimeout(r, 2200));
  } catch (err) {
    if (dlProgressTimer) {
      clearInterval(dlProgressTimer);
      dlProgressTimer = null;
    }
    // Si quedan canciones en cola, no ocultar el widget para mantener la experiencia fluida
    if (downloadQueue.length === 0) {
      const topBar = document.getElementById('topProgressBar');
      const widget = document.getElementById('dlFloatingWidget');
      if (topBar) topBar.classList.remove('active');
      if (widget) widget.classList.add('hidden');
    }

    console.error('[executeSingleMp3Download]', err);
    throw err;
  } finally {
    if (triggerBtn && originalBtnHtml !== null) {
      triggerBtn.disabled = false;
      triggerBtn.innerHTML = originalBtnHtml;
      triggerBtn.style.opacity = '1';
    }
  }
}

async function downloadMp3_320(artist, title, audioUrl = null, videoId = null, extraMeta = {}, triggerBtn = null) {
  const track = {
    title,
    artist,
    audioUrl,
    preview: audioUrl,
    duration: (extraMeta && extraMeta.duration) || (extraMeta && extraMeta.time) || 0,
    videoId: videoId || (extraMeta && extraMeta.videoId),
    video_id: videoId || (extraMeta && extraMeta.videoId),
    album: extraMeta && extraMeta.album,
    cover: (extraMeta && (extraMeta.coverUrl || extraMeta.cover)) || '',
    releaseDate: extraMeta && (extraMeta.year || extraMeta.releaseDate),
    extraMeta,
    triggerBtn
  };
  enqueueDownload(track);
}

let togglePlayThrottle = 0;

function togglePlayPause() {
  const now = Date.now();
  if (now - togglePlayThrottle < 300) return;
  togglePlayThrottle = now;

  if (state.playbackSource === 'full') {
    // Asegurar que state.audio esté silenciado y detenido
    if (state.audio) {
      try { state.audio.pause(); } catch (_) {}
    }
    if (!ytPlayer || typeof ytPlayer.getPlayerState !== 'function') return;
    const ytState = ytPlayer.getPlayerState();
    if (ytState === 1) { // está reproduciendo
      ytPlayer.pauseVideo();
      setPlayingState(false);
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
    } else {
      ytPlayer.playVideo();
      setPlayingState(true);
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
      if (state.currentTrack) updateMediaSession(state.currentTrack);
    }
  } else {
    // Asegurar que ytPlayer esté detenido
    if (ytPlayer && typeof ytPlayer.pauseVideo === 'function') {
      try { ytPlayer.pauseVideo(); } catch (_) {}
    }
    if (!state.audio.src && !state.audio._hlsInstance) return;
    if (state.audio.paused) {
      state.audio.play().then(() => {
        setPlayingState(true);
        if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
        if (state.currentTrack) updateMediaSession(state.currentTrack);
      }).catch(() => setPlayingState(false));
    } else {
      state.audio.pause();
      setPlayingState(false);
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
    }
  }
}

function seekDelta(seconds) {
  if (state.playbackSource === 'full') {
    if (!ytPlayer || typeof ytPlayer.getCurrentTime !== 'function') return;
    const cur = ytPlayer.getCurrentTime() || 0;
    const dur = ytPlayer.getDuration() || 0;
    const target = Math.max(0, Math.min(dur, cur + seconds));
    ytPlayer.seekTo(target, true);
    updateMediaSessionPosition(target, dur);
  } else {
    if (!state.audio.duration) return;
    state.audio.currentTime = Math.max(0, Math.min(state.audio.duration, state.audio.currentTime + seconds));
    updateMediaSessionPosition(state.audio.currentTime, state.audio.duration);
  }
}

// SALTAR A LA SIGUIENTE CANCIÓN (ÁLBUM, COLA, RANKING O ALEATORIA)
function playNextTrack() {
  // 1. Si hay canciones en la cola (secuencia programada de playlist o añadidas por el usuario)
  if (state.queue && state.queue.length > 0) {
    const nextItem = state.queue.shift();
    updateQueueBadge();
    renderQueueItems();

    // Sincronizar índice en Coverflow si la pista pertenece a la playlist
    const plIdx = (state.userPlaylist || []).findIndex(t => 
      (t.id && nextItem.id && t.id === nextItem.id) ||
      (t.title && nextItem.title && t.title.trim().toLowerCase() === nextItem.title.trim().toLowerCase())
    );
    if (plIdx !== -1) {
      state.activeCoverflowIndex = plIdx;
      renderCoverflow();
      renderPlaylistTracklist();
    }

    playPlaylistTrack(nextItem);
    return;
  }

  // 1.5 Si se está en Playlist Personal 3D: avanzar continuamente a la siguiente canción de la lista
  const curTitle = state.currentTrack ? state.currentTrack.title.trim().toLowerCase() : '';
  const isFromPlaylist = state.currentMode === 'playlist' || (state.userPlaylist && state.userPlaylist.length > 0 && state.userPlaylist.some(t => t.title && t.title.trim().toLowerCase() === curTitle));
  if ((isFromPlaylist || state.isShuffle) && state.userPlaylist && state.userPlaylist.length > 0) {
    const N = state.userPlaylist.length;
    let nextIdx;
    if (state.isShuffle) {
      if (!Array.isArray(state.playedShuffleIds)) state.playedShuffleIds = [];
      const unplayed = state.userPlaylist.filter(t => !state.playedShuffleIds.includes(t.id || t.title));
      if (unplayed.length > 0) {
        const randTrack = unplayed[Math.floor(Math.random() * unplayed.length)];
        nextIdx = state.userPlaylist.findIndex(t => (t.id && randTrack.id && t.id === randTrack.id) || (t.title === randTrack.title));
      } else {
        state.playedShuffleIds = [];
        nextIdx = Math.floor(Math.random() * N);
      }
    } else {
      let curIdx = state.userPlaylist.findIndex(t => 
        (t.id && state.currentTrack && t.id === state.currentTrack.id) ||
        (t.title && state.currentTrack && t.title.trim().toLowerCase() === curTitle)
      );
      if (curIdx === -1) curIdx = state.activeCoverflowIndex || 0;
      nextIdx = (curIdx + 1) % N; // Ciclo continuo sin fin: pasa a la siguiente y al terminar vuelve a la primera
    }
    state.activeCoverflowIndex = nextIdx;
    renderCoverflow();
    renderPlaylistTracklist();
    const nextTrack = state.userPlaylist[nextIdx];
    playPlaylistTrack(nextTrack);
    return;
  }

  // 2. Si se está reproduciendo dentro de un álbum oficial
  if (state.currentAlbum && Array.isArray(state.currentAlbum.tracks) && state.currentAlbum.tracks.length > 0) {
    const curTitle = state.currentTrack ? state.currentTrack.title.trim().toLowerCase() : '';
    const curIdx = state.currentAlbum.tracks.findIndex(t => t.title && t.title.trim().toLowerCase() === curTitle);
    if (curIdx !== -1 && curIdx + 1 < state.currentAlbum.tracks.length) {
      const nextTrack = state.currentAlbum.tracks[curIdx + 1];
      playFullSong(nextTrack.artist || state.currentAlbum.artist, nextTrack.title, state.currentAlbum.coverXl, state.currentAlbum.title, nextTrack.duration, nextTrack.preview, nextTrack.videoId, { albumId: state.currentAlbum.id, albumNbTracks: state.currentAlbum.tracks.length });
      return;
    }
  }

  // 3. Si se está reproduciendo del Top 10 Colombia
  if (state.rankingTracks && state.rankingTracks.length > 0) {
    const curTitle = state.currentTrack ? state.currentTrack.title.trim().toLowerCase() : '';
    const curIdx = state.rankingTracks.findIndex(t => t.title && t.title.trim().toLowerCase() === curTitle);
    if (curIdx !== -1 && curIdx + 1 < state.rankingTracks.length) {
      const nextTrack = state.rankingTracks[curIdx + 1];
      playFullSong(nextTrack.artist, nextTrack.title, nextTrack.coverXl || nextTrack.cover, nextTrack.album, nextTrack.duration, nextTrack.preview, nextTrack.videoId);
      return;
    }
  }

  // 4. Si se está en resultados de catálogo de pistas
  if (state.results && state.results.length > 0 && state.currentMode === 'tracks') {
    const curTitle = state.currentTrack ? state.currentTrack.title.trim().toLowerCase() : '';
    const curIdx = state.results.findIndex(t => t.title && t.title.trim().toLowerCase() === curTitle);
    if (curIdx !== -1 && curIdx + 1 < state.results.length) {
      const nextTrack = state.results[curIdx + 1];
      playFullSong(nextTrack.artist ? (nextTrack.artist.name || nextTrack.artist) : 'Artista', nextTrack.title, nextTrack.coverXl || nextTrack.cover, nextTrack.albumTitle, nextTrack.duration, nextTrack.preview, nextTrack.videoId);
      return;
    }
  }

  // 5. Fallback aleatorio inteligente: elegir una canción del catálogo o ranking
  const pool = (state.rankingTracks && state.rankingTracks.length > 0) 
    ? state.rankingTracks 
    : (state.results && state.results.length > 0 ? state.results : []);

  if (pool.length > 0) {
    const randomTrack = pool[Math.floor(Math.random() * pool.length)];
    const artist = randomTrack.artist ? (randomTrack.artist.name || randomTrack.artist) : 'Artista';
    const title = randomTrack.title;
    const cover = randomTrack.coverXl || randomTrack.cover;
    const album = randomTrack.album || randomTrack.albumTitle || 'Éxito';
    playFullSong(artist, title, cover, album);
    return;
  }
}

// RETROCEDER CANCIÓN (REINICIAR O IR A ANTERIOR)
function playPreviousTrack() {
  const isYtActive = (state.playbackSource === 'full' || state.playbackSource === 'full_yt') && ytPlayer && typeof ytPlayer.getCurrentTime === 'function';
  const cur = isYtActive
    ? (ytPlayer.getCurrentTime() || 0)
    : (state.audio ? state.audio.currentTime || 0 : 0);

  // Si la pista lleva más de 3 segundos, reiniciar al principio como en Spotify / Apple Music
  if (cur > 3) {
    if (isYtActive) {
      ytPlayer.seekTo(0, true);
    } else if (state.audio) {
      state.audio.currentTime = 0;
    }
    return;
  }

  // 1. Revisar historial
  if (state.history && state.history.length > 1) {
    state.history.pop(); // Pop canción actual
    const prevTrack = state.history.pop();
    if (prevTrack) {
      playFullSong(prevTrack.artist, prevTrack.title, prevTrack.cover, prevTrack.album, prevTrack.duration, prevTrack.preview);
      return;
    }
  }

  // 1.5 Si se está en Playlist Personal 3D o Shuffle
  const curTitle = state.currentTrack ? state.currentTrack.title.trim().toLowerCase() : '';
  const isFromPlaylist = state.currentMode === 'playlist' || (state.userPlaylist && state.userPlaylist.length > 0 && state.userPlaylist.some(t => t.title && t.title.trim().toLowerCase() === curTitle));
  if ((isFromPlaylist || state.isShuffle) && state.userPlaylist && state.userPlaylist.length > 0) {
    let prevIdx;
    if (state.isShuffle && Array.isArray(state.playedShuffleIds) && state.playedShuffleIds.length > 1) {
      state.playedShuffleIds.pop(); // Remove current
      const prevId = state.playedShuffleIds[state.playedShuffleIds.length - 1];
      prevIdx = state.userPlaylist.findIndex(t => (t.id || t.title) === prevId);
      if (prevIdx === -1) prevIdx = Math.max(0, state.activeCoverflowIndex - 1);
    } else {
      let curIdx = state.userPlaylist.findIndex(t => 
        (t.id && state.currentTrack && t.id === state.currentTrack.id) ||
        (t.title && state.currentTrack && t.title.trim().toLowerCase() === curTitle)
      );
      if (curIdx === -1) curIdx = state.activeCoverflowIndex || 0;
      prevIdx = Math.max(0, curIdx - 1);
    }
    state.activeCoverflowIndex = prevIdx;
    renderCoverflow();
    renderPlaylistTracklist();
    const prevTrack = state.userPlaylist[prevIdx];
    playPlaylistTrack(prevTrack);
    return;
  }

  // 2. Si estamos dentro de un álbum
  if (state.currentAlbum && Array.isArray(state.currentAlbum.tracks) && state.currentAlbum.tracks.length > 0) {
    const curTitle = state.currentTrack ? state.currentTrack.title.trim().toLowerCase() : '';
    const curIdx = state.currentAlbum.tracks.findIndex(t => t.title && t.title.trim().toLowerCase() === curTitle);
    if (curIdx > 0) {
      const prevTrack = state.currentAlbum.tracks[curIdx - 1];
      playFullSong(prevTrack.artist || state.currentAlbum.artist, prevTrack.title, state.currentAlbum.coverXl, state.currentAlbum.title, prevTrack.duration, prevTrack.preview, null, { albumId: state.currentAlbum.id, albumNbTracks: state.currentAlbum.tracks.length });
      return;
    }
  }

  // 3. Si estamos en Top 10
  if (state.rankingTracks && state.rankingTracks.length > 0) {
    const curTitle = state.currentTrack ? state.currentTrack.title.trim().toLowerCase() : '';
    const curIdx = state.rankingTracks.findIndex(t => t.title && t.title.trim().toLowerCase() === curTitle);
    if (curIdx > 0) {
      const prevTrack = state.rankingTracks[curIdx - 1];
      playFullSong(prevTrack.artist, prevTrack.title, prevTrack.coverXl || prevTrack.cover, prevTrack.album, prevTrack.duration, prevTrack.preview);
      return;
    }
  }

  // Fallback: reiniciar pista
  if (state.playbackSource === 'full' && ytPlayer && typeof ytPlayer.seekTo === 'function') {
    ytPlayer.seekTo(0, true);
  } else if (state.audio) {
    state.audio.currentTime = 0;
  }
}

// MENÚ CONTEXTUAL FLOTANTE ESTILO SPOTIFY (3 PUNTOS)
function openTrackContextMenu(trackData, triggerEl = null) {
  if (!trackData) return;
  state.contextTrack = trackData;
  if (!amMoreMenu) return;
  updateSmartDjUI();
  if (amMenuBtnAlbum) {
    const cachedAlb = getCachedTrackAlbumMeta(trackData);
    const knownMulti = (Number(trackData.albumNbTracks) > 1 && !!trackData.albumId) || (cachedAlb && cachedAlb.nbTracks > 1 && !!cachedAlb.id);
    amMenuBtnAlbum.classList.toggle('hidden', !knownMulti);
    if (!knownMulti && !cachedAlb) {
      resolveTrackAlbumMeta(trackData).then(meta => {
        if (state.contextTrack !== trackData || !amMenuBtnAlbum) return;
        if (meta && meta.nbTracks > 1 && meta.id) {
          trackData.albumId = meta.id;
          trackData.albumNbTracks = meta.nbTracks;
          amMenuBtnAlbum.classList.remove('hidden');
        } else {
          amMenuBtnAlbum.classList.add('hidden');
        }
      });
    }
  }

  // Bloquear scroll de fondo para que el menú permanezca completamente quieto
  document.body.style.overflow = 'hidden';

  const panel = document.getElementById('amMenuPanel');
  if (panel) {
    if (window.innerWidth <= 768) {
      // En móvil: fijar centrado en pantalla para que no se mueva ni se desplace al deslizar
      panel.style.position = 'fixed';
      panel.style.left = '50%';
      panel.style.top = '50%';
      panel.style.bottom = 'auto';
      panel.style.right = 'auto';
      panel.style.transform = 'translate(-50%, -50%)';
      panel.style.width = 'calc(100% - 36px)';
      panel.style.maxWidth = '320px';
      panel.style.maxHeight = '80vh';
      panel.style.overflowY = 'auto';
      panel.style.overscrollBehavior = 'contain';
    } else if (triggerEl) {
      const rect = triggerEl.getBoundingClientRect();
      const menuWidth = 250;

      let left = rect.right - menuWidth;
      if (left < 10) left = 10;
      if (left + menuWidth > window.innerWidth - 10) {
        left = window.innerWidth - menuWidth - 10;
      }
      panel.style.position = 'fixed';
      panel.style.left = `${Math.max(10, left)}px`;
      panel.style.right = 'auto';
      panel.style.transform = 'none';

      const spaceBelow = window.innerHeight - rect.bottom - 15;
      const spaceAbove = rect.top - 15;

      if (spaceBelow < 220 && spaceAbove > spaceBelow) {
        panel.style.top = 'auto';
        panel.style.bottom = `${Math.max(10, window.innerHeight - rect.top + 8)}px`;
        panel.style.maxHeight = `${Math.min(spaceAbove, window.innerHeight - 30)}px`;
      } else {
        panel.style.top = `${Math.max(10, rect.bottom + 8)}px`;
        panel.style.bottom = 'auto';
        panel.style.maxHeight = `${Math.min(spaceBelow, window.innerHeight - 30)}px`;
      }
      panel.style.overflowY = 'auto';
      panel.style.overscrollBehavior = 'contain';
    } else {
      panel.style.position = 'fixed';
      panel.style.bottom = '95px';
      panel.style.right = '25px';
      panel.style.left = 'auto';
      panel.style.top = 'auto';
      panel.style.maxHeight = 'calc(100vh - 120px)';
      panel.style.overflowY = 'auto';
      panel.style.overscrollBehavior = 'contain';
      panel.style.transform = 'none';
    }
  }

  amMoreMenu.classList.remove('hidden');
  if (appleMusicModal) appleMusicModal.classList.add('am-menu-open');
}

function openMoreMenu(triggerEl = null) {
  openTrackContextMenu(state.currentTrack, triggerEl);
}

function closeMoreMenu() {
  document.body.style.overflow = '';
  if (amMoreMenu) amMoreMenu.classList.add('hidden');
  if (appleMusicModal) appleMusicModal.classList.remove('am-menu-open');
}

// ========================================================
// MOTOR DUAL AUDIO & CROSSFADE DE 10 SEGUNDOS (v8.3.0)
// ========================================================
let crossfadeInterval = null;

function toggleCrossfade() {
  state.crossfadeEnabled = !state.crossfadeEnabled;
  state.smartDjEnabled = state.crossfadeEnabled;
  updateCrossfadeUI();
  trackAnalyticsEvent('crossfade_toggled', { enabled: state.crossfadeEnabled });
}

function toggleSmartDj() {
  toggleCrossfade();
}

function updateCrossfadeUI() {
  const badge = document.getElementById('amCrossfadeBadge') || amDjBadge;
  const btnBottom = document.getElementById('btnBottomCrossfade') || btnBottomDj;
  const tag = document.getElementById('amMenuCrossfadeTag') || amMenuDjTag;

  if (badge) {
    badge.style.display = state.crossfadeEnabled ? 'inline-flex' : 'none';
  }
  if (btnBottom) {
    if (state.crossfadeEnabled) btnBottom.classList.add('active');
    else btnBottom.classList.remove('active');
  }
  if (tag) {
    tag.innerText = state.crossfadeEnabled ? 'ON' : 'OFF';
    tag.style.background = state.crossfadeEnabled ? 'linear-gradient(135deg, #00f0ff, #00a8ff)' : 'rgba(255,255,255,0.2)';
    tag.style.color = state.crossfadeEnabled ? '#000' : '#fff';
  }
}

function updateSmartDjUI() {
  updateCrossfadeUI();
}

// Configurar los listeners en cada elemento de audio del Dual Engine
function setupAudioElementListeners(audioEl) {
  if (!audioEl) return;

  audioEl.addEventListener('loadedmetadata', () => {
    if (audioEl !== state.activeAudio) return;
    if (state.playbackSource === 'full_stream' && Number.isFinite(audioEl.duration) && audioEl.duration > 30) {
      const dur = Math.round(audioEl.duration);
      if (state.currentTrack) state.currentTrack.duration = dur;
      if (totalTimeLabel) totalTimeLabel.innerText = formatTime(dur);
      updateProgress();
      updateMediaSessionPosition(audioEl.currentTime || 0, dur);
    }
  });

  audioEl.addEventListener('timeupdate', () => {
    if (audioEl !== state.activeAudio) return; // Solo el audio activo actualiza barra y progreso
    if ((audioEl.src || '').startsWith('data:audio/wav')) return;
    // Si state.audio está activo y YouTube aún no está sonando, actualizar barra y progreso
    if (state.playbackSource === 'full_stream' || (!audioEl.paused && state.playbackSource !== 'full' && (!ytPlayer || typeof ytPlayer.getPlayerState !== 'function' || ytPlayer.getPlayerState() !== 1))) {
      updateProgress();
      checkAndTriggerCrossfade();
    }
  });

  audioEl.addEventListener('ended', () => {
    if (audioEl !== state.activeAudio) return;
    // Ignorar fin de WAV silencioso utilizado para desbloquear audio en móviles
    if (!audioEl.src || audioEl.src.startsWith('data:audio/wav') || state.playbackSource === 'full') return;
    // Si YouTube ya está reproduciendo activamente, no interrumpir
    if (ytPlayer && typeof ytPlayer.getPlayerState === 'function' && ytPlayer.getPlayerState() === 1) {
      return;
    }
    if (state.isCrossfading) {
      const fadeNativeReady = state.nextQueuedMode === 'native' && state.fadeAudio && (state.fadeAudio.src || state.fadeAudio._hlsInstance) && !state.fadeAudio.paused;
      const fadeYtReady = state.nextQueuedMode === 'yt_dual' && ytFadePlayer && ytFadeIsPlaying;
      if (fadeNativeReady || fadeYtReady) {
        completeCrossfade();
      } else {
        cancelCrossfade();
        playNextTrack();
      }
    } else {
      playNextTrack();
    }
  });

  audioEl.addEventListener('playing', () => {
    if (audioEl !== state.activeAudio) return;
    if ((audioEl.src || '').startsWith('data:audio/wav')) return;
    setPlayingState(true);
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
    if (state.currentTrack) updateMediaSession(state.currentTrack);
  });

  audioEl.addEventListener('play', () => {
    if (audioEl !== state.activeAudio) return;
    if ((audioEl.src || '').startsWith('data:audio/wav')) return;
    setPlayingState(true);
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
    if (state.currentTrack) updateMediaSession(state.currentTrack);
  });

  audioEl.addEventListener('pause', () => {
    if (audioEl !== state.activeAudio) return;
    if ((audioEl.src || '').startsWith('data:audio/wav')) return;
    if (!state.isCrossfading && state.playbackSource === 'full_stream') {
      if (!ytPlayer || typeof ytPlayer.getPlayerState !== 'function' || ytPlayer.getPlayerState() !== 1) {
        setPlayingState(false);
        if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
      }
    }
  });

  audioEl.addEventListener('error', () => {
    if (audioEl !== state.activeAudio) return;
    if (state.playbackSource === 'full_stream' && state.currentTrack && state.currentTrack.videoId) {
      console.warn('[Stream Live Error] Reintentando vía YouTube...');
      startYtFallbackForTrack(state.currentTrack, currentPlayRequestId);
    }
  });
}

// Mantener metadatos, posición, video y lienzo de bordes vivos al volver a la pestaña
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopLyricsSyncTicker();
    stopAmbientCanvasLoop();
  } else {
    resumeMotionArtworkAndEdges();
    if (appleMusicState.isOpen && appleMusicState.activeTab === 'lyrics' && state.isPlaying) {
      startLyricsSyncTicker();
    }
    // Si la canción terminó mientras la pestaña/pantalla estaba suspendida y el navegador pausó el evento, avanzar de inmediato
    if (state.currentTrack) {
      const ytEnded = (state.playbackSource === 'full' || state.playbackSource === 'full_yt') && ytPlayer && typeof ytPlayer.getPlayerState === 'function' && ytPlayer.getPlayerState() === 0;
      const audioEnded = state.playbackSource === 'full_stream' && state.activeAudio && state.activeAudio.ended && !(state.activeAudio.src || '').startsWith('data:audio/wav');
      if (ytEnded || audioEnded) {
        cancelCrossfade();
        playNextTrack();
        return;
      }
    }
  }
  if (state.currentTrack && state.isPlaying) {
    updateMediaSession(state.currentTrack);
    if (state.playbackSource === 'full_stream' && state.activeAudio && Number.isFinite(state.activeAudio.duration) && state.activeAudio.duration > 30) {
      updateMediaSessionPosition(state.activeAudio.currentTime || 0, state.activeAudio.duration);
    }
  }
});

function runVolumeFadeInAudio(audioEl, ms = 3000) {
  if (!audioEl) return;
  if (fadeInInterval) { clearInterval(fadeInInterval); fadeInInterval = null; }
  const startTs = Date.now();
  audioEl.volume = 0;
  fadeInInterval = setInterval(() => {
    if (audioEl !== state.activeAudio || state.isCrossfading) {
      clearInterval(fadeInInterval);
      fadeInInterval = null;
      return;
    }
    const progress = Math.min(1, (Date.now() - startTs) / ms);
    audioEl.volume = progress;
    if (progress >= 1) {
      audioEl.volume = 1;
      clearInterval(fadeInInterval);
      fadeInInterval = null;
    }
  }, 80);
}

function runVolumeFadeInYt(player, ms = 3000) {
  if (!player || typeof player.setVolume !== 'function') return;
  if (fadeInInterval) { clearInterval(fadeInInterval); fadeInInterval = null; }
  const startTs = Date.now();
  try { player.setVolume(0); } catch (_) {}
  fadeInInterval = setInterval(() => {
    if (player !== ytPlayer || state.isCrossfading) {
      clearInterval(fadeInInterval);
      fadeInInterval = null;
      return;
    }
    const progress = Math.min(1, (Date.now() - startTs) / ms);
    try { player.setVolume(Math.round(progress * 100)); } catch (_) {}
    if (progress >= 1) {
      try { player.setVolume(100); } catch (_) {}
      clearInterval(fadeInInterval);
      fadeInInterval = null;
    }
  }, 80);
}

function cancelCrossfade() {
  if (crossfadeInterval) {
    clearInterval(crossfadeInterval);
    crossfadeInterval = null;
  }
  if (fadeInInterval) {
    clearInterval(fadeInInterval);
    fadeInInterval = null;
  }
  pendingFadeInMs = 0;
  state.isCrossfading = false;
  state.isPreloadingNext = false;
  state.nextQueuedTrack = null;
  state.nextQueuedMode = null;
  state.upcomingShuffleTrack = null;
  ytFadeIsPlaying = false;
  if (state.activeAudio) {
    try { state.activeAudio.volume = 1; } catch (_) {}
  }
  destroyAudioHls(state.fadeAudio);
  if (state.fadeAudio) {
    try {
      state.fadeAudio.pause();
      state.fadeAudio.removeAttribute('src');
      state.fadeAudio.volume = 1;
    } catch (_) {}
  }
  if (ytPlayer && typeof ytPlayer.setVolume === 'function') {
    try { ytPlayer.setVolume(100); } catch (_) {}
  }
  if (ytFadePlayer && typeof ytFadePlayer.pauseVideo === 'function') {
    try {
      ytFadePlayer.pauseVideo();
      ytFadePlayer.setVolume(100);
    } catch (_) {}
  }
}

function getUpcomingTrack() {
  if (state.queue && state.queue.length > 0) {
    return state.queue[0];
  }
  const curTitle = state.currentTrack ? (state.currentTrack.title || '').trim().toLowerCase() : '';
  const isFromPlaylist = state.currentMode === 'playlist' || (state.userPlaylist && state.userPlaylist.length > 0 && state.userPlaylist.some(t => t.title && t.title.trim().toLowerCase() === curTitle));
  if ((isFromPlaylist || state.isShuffle) && state.userPlaylist && state.userPlaylist.length > 0) {
    if (state.isShuffle) {
      if (state.upcomingShuffleTrack) return state.upcomingShuffleTrack;
      const played = Array.isArray(state.playedShuffleIds) ? state.playedShuffleIds : [];
      const unplayed = state.userPlaylist.filter(t => !played.includes(t.id || t.title));
      const pool = unplayed.length > 0 ? unplayed : state.userPlaylist;
      state.upcomingShuffleTrack = pool[Math.floor(Math.random() * pool.length)];
      return state.upcomingShuffleTrack;
    }
    let curIdx = state.userPlaylist.findIndex(t =>
      (t.id && state.currentTrack && t.id === state.currentTrack.id) ||
      (t.title && curTitle && t.title.trim().toLowerCase() === curTitle)
    );
    if (curIdx === -1) curIdx = state.activeCoverflowIndex || 0;
    return state.userPlaylist[(curIdx + 1) % state.userPlaylist.length];
  }
  if (state.currentAlbum && Array.isArray(state.currentAlbum.tracks) && state.currentAlbum.tracks.length > 0) {
    const curIdx = state.currentAlbum.tracks.findIndex(t => t.title && t.title.trim().toLowerCase() === curTitle);
    if (curIdx !== -1 && curIdx + 1 < state.currentAlbum.tracks.length) {
      const nt = state.currentAlbum.tracks[curIdx + 1];
      return { ...nt, artist: nt.artist || state.currentAlbum.artist, cover: state.currentAlbum.coverXl || nt.cover, album: state.currentAlbum.title };
    }
  }
  if (state.rankingTracks && state.rankingTracks.length > 0) {
    const curIdx = state.rankingTracks.findIndex(t => t.title && t.title.trim().toLowerCase() === curTitle);
    if (curIdx !== -1 && curIdx + 1 < state.rankingTracks.length) {
      return state.rankingTracks[curIdx + 1];
    }
  }
  if (state.results && state.results.length > 0 && state.currentMode === 'tracks') {
    const curIdx = state.results.findIndex(t => t.title && t.title.trim().toLowerCase() === curTitle);
    if (curIdx !== -1 && curIdx + 1 < state.results.length) {
      const nt = state.results[curIdx + 1];
      return { ...nt, artist: nt.artist ? (nt.artist.name || nt.artist) : 'Artista', cover: nt.coverXl || nt.cover, album: nt.albumTitle || nt.album };
    }
  }
  return null;
}

async function resolveTrackStreamDescriptor(track) {
  if (!track) return null;
  const memKey = `${normalizeStr(track.artist || '')}:::${normalizeStr(track.title || '')}`;
  const cached = videoIdMemoryCache.get(memKey);
  if (track.scAudio && (track.scAudio.hlsUrl || track.scAudio.progUrl)) {
    return { kind: 'native', stream: track.scAudio };
  }
  if (cached && cached.scAudio && (cached.scAudio.hlsUrl || cached.scAudio.progUrl) && (!cached.scTs || Date.now() - cached.scTs < SC_CACHE_TTL_MS)) {
    return { kind: 'native', stream: cached.scAudio };
  }
  const existingVid = track.videoId || track.video_id || cached?.videoId || null;
  if (!cached || !cached.scChecked || !existingVid) {
    try {
      const durParam = track.duration || 0;
      const res = await fetch(`/api/fullaudio?q=${encodeURIComponent((track.artist || '') + ' ' + (track.title || ''))}&artist=${encodeURIComponent(track.artist || '')}&title=${encodeURIComponent(track.title || '')}&duration=${encodeURIComponent(durParam)}`);
      const data = await res.json();
      if (data && data.streamLiveAvailable === false) serverStreamLiveDisabled = true;
      if (data && data.videoId) {
        track.videoId = data.videoId;
        track.alternativeVideoIds = Array.isArray(data.alternatives) ? data.alternatives : [];
      }
      if (data && data.scAudio) {
        track.scAudio = data.scAudio;
        videoIdMemoryCache.set(memKey, { ...(cached || {}), videoId: track.videoId || null, scAudio: data.scAudio, scTs: Date.now(), scChecked: true });
        return { kind: 'native', stream: data.scAudio };
      }
      videoIdMemoryCache.set(memKey, { ...(cached || {}), videoId: track.videoId || null, scAudio: null, scChecked: true });
    } catch (_) {}
  }
  const finalVid = track.videoId || track.video_id || videoIdMemoryCache.get(memKey)?.videoId || null;
  if (finalVid) {
    if (!serverStreamLiveDisabled) {
      return { kind: 'native', stream: `/api/stream-live?v=${finalVid}` };
    }
    return { kind: 'yt', videoId: finalVid };
  }
  return null;
}

function checkAndTriggerCrossfade() {
  // Permitir crossfade en PC y en móvil con pantalla encendida; solo proteger segundo plano iOS para evitar corte de sesión
  if (!state.crossfadeEnabled || (IS_MOBILE_WEBKIT && document.hidden)) return;
  if (state.isCrossfading) return;

  let dur = 0;
  let cur = 0;
  if ((state.playbackSource === 'full' || state.playbackSource === 'full_yt') && ytPlayer && typeof ytPlayer.getDuration === 'function') {
    dur = ytPlayer.getDuration() || 0;
    cur = ytPlayer.getCurrentTime() || 0;
  } else if (state.activeAudio && Number.isFinite(state.activeAudio.duration)) {
    dur = state.activeAudio.duration;
    cur = state.activeAudio.currentTime || 0;
  }
  if (!dur || dur <= 16) return;
  const remaining = dur - cur;

  // 1. Pre-cargar siguiente canción cuando falten <= 18s (margen para iframe dual y HLS)
  if (remaining <= 18 && remaining > 1 && !state.isPreloadingNext && !state.nextQueuedTrack) {
    const upcoming = getUpcomingTrack();
    if (upcoming) {
      state.isPreloadingNext = true;
      resolveTrackStreamDescriptor(upcoming).then(desc => {
        if (!state.isPreloadingNext) return;
        if (!desc) {
          state.isPreloadingNext = false;
          return;
        }
        if (desc.kind === 'native' && state.fadeAudio) {
          state.fadeAudio.volume = 0;
          state.fadeAudio.playbackRate = state.currentSpeed || 1;
          attachAudioStream(
            state.fadeAudio,
            desc.stream,
            () => {
              state.nextQueuedTrack = upcoming;
              state.nextQueuedMode = 'native';
              console.log('[Crossfade 10s] Native listo:', upcoming.title);
            },
            () => {
              destroyAudioHls(state.fadeAudio);
              state.fadeAudio.removeAttribute('src');
              // Si falló el proxy /api/stream-live, usar transición suave fade-out -> fade-in con YouTube
              if (typeof desc.stream === 'string' && desc.stream.startsWith('/api/stream-live')) {
                serverStreamLiveDisabled = true;
              }
              if (upcoming.videoId || upcoming.video_id) {
                state.nextQueuedTrack = upcoming;
                state.nextQueuedMode = 'yt_fade';
              } else {
                state.nextQueuedTrack = null;
                state.nextQueuedMode = null;
              }
              state.isPreloadingNext = false;
            }
          );
          return;
        }
        if (desc.kind === 'yt' && desc.videoId) {
          upcoming.videoId = desc.videoId;
          if (!IS_MOBILE_WEBKIT) {
            initYtFadePlayer();
            if (ytFadePlayer && ytFadeReady && typeof ytFadePlayer.cueVideoById === 'function') {
              try {
                ytFadePlayer.mute();
                ytFadePlayer.setVolume(0);
                ytFadePlayer.cueVideoById(desc.videoId);
                state.nextQueuedTrack = upcoming;
                state.nextQueuedMode = 'yt_dual';
                console.log('[Crossfade 10s] Dual-YT listo:', upcoming.title);
                return;
              } catch (_) {}
            }
          }
          // Móvil o segundo iframe aún no listo: transición audible fade-out -> fade-in
          state.nextQueuedTrack = upcoming;
          state.nextQueuedMode = 'yt_fade';
          console.log('[Crossfade] Transición suave YT preparada:', upcoming.title);
          return;
        }
        state.isPreloadingNext = false;
      }).catch(() => {
        state.isPreloadingNext = false;
      });
    }
  }

  // 2. Disparar la transición según el modo listo
  const triggerAt = Math.min(state.crossfadeSec || 10, 10);
  if (!state.nextQueuedTrack) return;

  if (state.nextQueuedMode === 'native') {
    if (remaining <= triggerAt && remaining > 0.8 && state.fadeAudio && (state.fadeAudio.src || state.fadeAudio._hlsInstance) && state.fadeAudio.readyState >= 2) {
      start10sCrossfade();
    }
  } else if (state.nextQueuedMode === 'yt_dual') {
    if (remaining <= Math.min(11, triggerAt + 1) && remaining > 1.2 && ytFadePlayer && ytFadeReady) {
      startDualYtCrossfade();
    }
  } else if (state.nextQueuedMode === 'yt_fade') {
    if (remaining <= 5.5 && remaining > 0.6) {
      startSoftFadeTransition(remaining);
    }
  }
}

function startSoftFadeTransition(remainingSec) {
  if (state.isCrossfading) return;
  const nextTrack = state.nextQueuedTrack;
  if (!nextTrack) return;
  // Si la pestaña está en segundo plano, saltar fade de temporizador para evitar que Chrome/Brave pause el avance
  if (document.hidden) {
    const target = nextTrack;
    const wasQueueFirst = state.queue && state.queue[0] === target;
    cancelCrossfade();
    if (wasQueueFirst) {
      state.queue.shift();
      updateQueueBadge();
      renderQueueItems();
    }
    playFullSong(target.artist, target.title, target.coverXl || target.cover, target.album || target.albumTitle, target.duration, target.preview, target.videoId || target.video_id);
    return;
  }
  state.isCrossfading = true;
  const isYt = (state.playbackSource === 'full' || state.playbackSource === 'full_yt') && ytPlayer && typeof ytPlayer.setVolume === 'function';
  const fadeMs = Math.max(1200, Math.min(4800, Math.round((remainingSec - 0.5) * 1000)));
  const startTs = Date.now();

  if (crossfadeInterval) clearInterval(crossfadeInterval);
  crossfadeInterval = setInterval(() => {
    const progress = Math.min(1, (Date.now() - startTs) / fadeMs);
    if (isYt) {
      try { ytPlayer.setVolume(Math.round(Math.max(0, 100 * (1 - progress)))); } catch (_) {}
    } else if (state.activeAudio) {
      state.activeAudio.volume = Math.max(0, 1 - progress);
    }
    if (progress >= 1) {
      clearInterval(crossfadeInterval);
      crossfadeInterval = null;
      const target = nextTrack;
      const wasQueueFirst = state.queue && state.queue[0] === target;
      // Pausar la pista saliente ANTES de restaurar volumen para evitar golpe de volumen al final
      if (isYt) {
        try { ytPlayer.pauseVideo(); } catch (_) {}
      } else if (state.activeAudio) {
        try { state.activeAudio.pause(); } catch (_) {}
      }
      cancelCrossfade();
      if (wasQueueFirst) {
        state.queue.shift();
        updateQueueBadge();
        renderQueueItems();
      }
      if (state.currentMode === 'playlist' && state.userPlaylist) {
        const idx = state.userPlaylist.findIndex(t => (t.id && target.id && t.id === target.id) || (t.title === target.title && t.artist === target.artist));
        if (idx !== -1) {
          state.activeCoverflowIndex = idx;
          renderCoverflow();
          renderPlaylistTracklist();
        }
      }
      playFullSong(target.artist, target.title, target.coverXl || target.cover, target.album || target.albumTitle, target.duration, target.preview, target.videoId || target.video_id, { fadeInMs: 3200 });
    }
  }, 100);
}

function startDualYtCrossfade() {
  if (state.isCrossfading) return;
  const nextTrack = state.nextQueuedTrack;
  const outYt = ytPlayer;
  const inYt = ytFadePlayer;
  if (!nextTrack || !inYt || !outYt) return;

  state.isCrossfading = true;
  ytFadeIsPlaying = false;
  try {
    inYt.unMute();
    inYt.setVolume(0);
    inYt.playVideo();
  } catch (_) {
    state.isCrossfading = false;
    state.nextQueuedMode = 'yt_fade';
    return;
  }

  const waitStartTs = Date.now();
  const waitStart = setInterval(() => {
    if (!state.isCrossfading) {
      clearInterval(waitStart);
      return;
    }
    if (ytFadeIsPlaying) {
      clearInterval(waitStart);
      const fadeStartTs = Date.now();
      const fadeMs = 10000;
      if (crossfadeInterval) clearInterval(crossfadeInterval);
      crossfadeInterval = setInterval(() => {
        const progress = Math.min(1, (Date.now() - fadeStartTs) / fadeMs);
        try { outYt.setVolume(Math.round(Math.max(0, 100 * (1 - progress)))); } catch (_) {}
        try { inYt.setVolume(Math.round(Math.min(100, 100 * progress))); } catch (_) {}
        if (progress >= 1) {
          clearInterval(crossfadeInterval);
          crossfadeInterval = null;
          completeCrossfade();
        }
      }, 100);
    } else if (Date.now() - waitStartTs >= 3600) {
      clearInterval(waitStart);
      try { inYt.pauseVideo(); } catch (_) {}
      state.isCrossfading = false;
      state.nextQueuedMode = 'yt_fade';
      startSoftFadeTransition(5);
    }
  }, 120);
}

function start10sCrossfade() {
  if (state.isCrossfading) return;
  state.isCrossfading = true;
  const nextTrack = state.nextQueuedTrack;
  console.log('[Dual Audio Engine] Iniciando Crossfade de 10s continuo hacia:', nextTrack ? nextTrack.title : 'Siguiente tema');

  trackAnalyticsEvent('crossfade_started', {
    from: state.currentTrack ? state.currentTrack.title : '',
    to: nextTrack ? nextTrack.title : '',
    duration: 10
  });

  const isYt = (state.playbackSource === 'full' || state.playbackSource === 'full_yt') && ytPlayer && typeof ytPlayer.setVolume === 'function';

  state.fadeAudio.volume = 0;
  state.fadeAudio.play().then(() => {
    const fadeStartTs = Date.now();
    const fadeMs = 10000;
    if (crossfadeInterval) clearInterval(crossfadeInterval);

    crossfadeInterval = setInterval(() => {
      const progress = Math.min(1, (Date.now() - fadeStartTs) / fadeMs);

      if (isYt) {
        try { ytPlayer.setVolume(Math.round(Math.max(0, 100 * (1 - progress)))); } catch (_) {}
      } else if (state.activeAudio) {
        state.activeAudio.volume = Math.max(0, 1 - progress);
      }

      if (state.fadeAudio) {
        state.fadeAudio.volume = Math.min(1, progress);
      }

      if (progress >= 1) {
        clearInterval(crossfadeInterval);
        crossfadeInterval = null;
        completeCrossfade();
      }
    }, 100);
  }).catch(err => {
    console.warn('[Dual Audio Crossfade play error]', err);
    state.isCrossfading = false;
    if (nextTrack && (nextTrack.videoId || nextTrack.video_id)) {
      state.nextQueuedMode = 'yt_fade';
    }
  });
}

function completeCrossfade() {
  if (crossfadeInterval) {
    clearInterval(crossfadeInterval);
    crossfadeInterval = null;
  }

  const mode = state.nextQueuedMode || 'native';
  const newTrack = state.nextQueuedTrack;

  if (mode === 'yt_dual' && ytFadePlayer) {
    const oldYt = ytPlayer;
    if (oldYt && typeof oldYt.pauseVideo === 'function') {
      try { oldYt.pauseVideo(); oldYt.setVolume(100); } catch (_) {}
    }
    if (state.activeAudio) {
      try { state.activeAudio.pause(); state.activeAudio.currentTime = 0; state.activeAudio.volume = 1; } catch (_) {}
    }
    ytPlayer = ytFadePlayer;
    ytFadePlayer = oldYt;
    ytFadeIsPlaying = false;
    try { ytPlayer.unMute(); ytPlayer.setVolume(100); } catch (_) {}
    state.playbackSource = 'full';
    startYtProgress();
  } else {
    if (ytPlayer && typeof ytPlayer.pauseVideo === 'function') {
      try { ytPlayer.pauseVideo(); ytPlayer.setVolume(100); } catch (_) {}
      stopYtProgress();
    }
    if (state.activeAudio) {
      try { state.activeAudio.pause(); state.activeAudio.currentTime = 0; state.activeAudio.volume = 1; } catch (_) {}
    }
    const temp = state.activeAudio;
    state.activeAudio = state.fadeAudio;
    state.fadeAudio = temp;
    state.activeAudio.volume = 1;
    state.playbackSource = 'full_stream';
  }

  state.isCrossfading = false;
  state.isPreloadingNext = false;
  state.nextQueuedTrack = null;
  state.nextQueuedMode = null;
  state.upcomingShuffleTrack = null;

  if (newTrack) {
    state.currentTrack = newTrack;
    if (playerTitle) playerTitle.innerText = newTrack.title || 'Canción';
    if (playerArtist) playerArtist.innerHTML = formatArtistPills(newTrack.artist || 'Artista');
    const cov = newTrack.coverXl || newTrack.cover;
    if (cov && playerCover) playerCover.src = cov;
    if (playerAlbum) playerAlbum.innerText = newTrack.album || newTrack.albumTitle || 'Álbum Oficial';
    updateMediaSession(newTrack);
    updateAppleMusicTrackInfo(newTrack, { forceReset: true });
    updateAppleMusicProgress(0, newTrack.duration || 0);
    if (appleMusicModal) {
      appleMusicModal.classList.toggle('am-pointer-inside', appleMusicModal.matches(':hover'));
    }

    if (state.queue && state.queue.length > 0 && state.queue[0] === newTrack) {
      state.queue.shift();
      updateQueueBadge();
      renderQueueItems();
    }
    if (state.currentMode === 'playlist' && state.userPlaylist) {
      const idx = state.userPlaylist.findIndex(t => (t.id && newTrack.id && t.id === newTrack.id) || (t.title === newTrack.title && t.artist === newTrack.artist));
      if (idx !== -1) {
        state.activeCoverflowIndex = idx;
        if (typeof updateCoverflowClasses === 'function') updateCoverflowClasses();
        if (typeof renderPlaylistTracklist === 'function') renderPlaylistTracklist();
      }
    }
    trackAnalyticsEvent('song_played', {
      title: newTrack.title,
      artist: newTrack.artist,
      source: mode === 'yt_dual' ? 'crossfade_dual_yt' : 'crossfade_10s'
    });
  }
}

function formatSpeedLabel(speed) {
  const num = Number(speed) || 1;
  return `${parseFloat(num.toFixed(2))}x`;
}

function updateSpeedPopoverUi(speed) {
  const valEl = document.getElementById('speedPopoverValue');
  const rangeEl = document.getElementById('speedPopoverRange');
  const pop = document.getElementById('speedPopover');
  const label = formatSpeedLabel(speed);
  if (valEl) valEl.textContent = label;
  if (rangeEl) {
    rangeEl.value = String(speed);
    const pct = Math.max(0, Math.min(100, ((speed - 0.5) / 1.5) * 100));
    rangeEl.style.setProperty('--speed-pct', `${pct}%`);
  }
  if (pop) {
    pop.querySelectorAll('.speed-popover-ticks button').forEach(btn => {
      const btnSpeedVal = Number(btn.getAttribute('data-speed'));
      btn.classList.toggle('active', Math.abs(btnSpeedVal - speed) < 0.025);
    });
  }
}

function applyPlaybackSpeed(rawSpeed) {
  const clamped = Math.max(0.5, Math.min(2, Math.round((Number(rawSpeed) || 1) * 20) / 20));
  state.currentSpeed = clamped;
  const label = formatSpeedLabel(clamped);

  if (speedLabel) speedLabel.innerText = label;
  if (amBtnSpeed) amBtnSpeed.innerText = label;
  updateSpeedPopoverUi(clamped);

  // Aplicar a YouTube (elige la tasa soportada más cercana dentro del iframe)
  if ((state.playbackSource === 'full' || state.playbackSource === 'full_yt') && ytPlayer && typeof ytPlayer.setPlaybackRate === 'function') {
    let targetYtRate = clamped;
    try {
      const avail = typeof ytPlayer.getAvailablePlaybackRates === 'function' ? ytPlayer.getAvailablePlaybackRates() : null;
      const rates = (Array.isArray(avail) && avail.length > 0) ? avail : [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
      targetYtRate = rates.reduce((best, r) => Math.abs(r - clamped) < Math.abs(best - clamped) ? r : best, rates[0]);
    } catch (_) {}
    try { ytPlayer.setPlaybackRate(targetYtRate); } catch (_) {}
  }

  // Aplicar exacto al Audio HTML5 (activo y fade)
  if (state.activeAudio) state.activeAudio.playbackRate = clamped;
  if (state.fadeAudio) state.fadeAudio.playbackRate = clamped;
  if (typeof resetLyricsClockAnchor === 'function') {
    resetLyricsClockAnchor(getCurrentMediaTimeRaw());
  }
}

function openSpeedPopover(anchorEl) {
  const pop = document.getElementById('speedPopover');
  if (!pop || !anchorEl) return;
  updateSpeedPopoverUi(state.currentSpeed || 1);
  pop.classList.remove('hidden');

  const rect = anchorEl.getBoundingClientRect();
  const popW = pop.offsetWidth || 296;
  const popH = pop.offsetHeight || 116;
  let left = rect.left + rect.width / 2 - popW / 2;
  left = Math.max(12, Math.min(window.innerWidth - popW - 12, left));
  let top = rect.top - popH - 14;
  if (top < 12) top = Math.min(window.innerHeight - popH - 12, rect.bottom + 12);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function closeSpeedPopover() {
  const pop = document.getElementById('speedPopover');
  if (pop) pop.classList.add('hidden');
}

function bindSpeedLongPress(btn) {
  if (!btn || btn._speedLongPressBound) return;
  btn._speedLongPressBound = true;
  let holdTimer = null;
  let startX = 0;
  let startY = 0;

  const clearHold = () => {
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
  };

  btn.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    startX = e.clientX;
    startY = e.clientY;
    btn._suppressNextClick = false;
    clearHold();
    holdTimer = setTimeout(() => {
      holdTimer = null;
      btn._suppressNextClick = true;
      openSpeedPopover(btn);
    }, 320);
  });

  btn.addEventListener('pointermove', (e) => {
    if (!holdTimer) return;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 12) clearHold();
  });

  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => {
    btn.addEventListener(ev, clearHold);
  });

  btn.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    clearHold();
    openSpeedPopover(btn);
  });
}

function initSpeedPopoverEvents() {
  const pop = document.getElementById('speedPopover');
  const rangeEl = document.getElementById('speedPopoverRange');
  const resetBtn = document.getElementById('speedPopoverReset');
  if (!pop || pop._eventsBound) return;
  pop._eventsBound = true;

  if (rangeEl) {
    rangeEl.addEventListener('input', () => applyPlaybackSpeed(rangeEl.value));
  }
  if (resetBtn) {
    resetBtn.addEventListener('click', () => applyPlaybackSpeed(1));
  }
  pop.querySelectorAll('.speed-popover-ticks button').forEach(btn => {
    btn.addEventListener('click', () => {
      applyPlaybackSpeed(btn.getAttribute('data-speed'));
    });
  });

  document.addEventListener('pointerdown', (e) => {
    if (pop.classList.contains('hidden')) return;
    if (e.target.closest('#speedPopover') || e.target.closest('#btnSpeed') || e.target.closest('#amBtnSpeed')) return;
    closeSpeedPopover();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSpeedPopover();
  });
}

// Alternar velocidad (tap corto: 1x -> 1.25x -> 1.5x -> 2x)
function cyclePlaybackSpeed() {
  const speeds = [1, 1.25, 1.5, 2];
  const currentIndex = speeds.indexOf(state.currentSpeed);
  const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % speeds.length;
  applyPlaybackSpeed(speeds[nextIndex]);
}

function setPlayingState(playing) {
  state.isPlaying = playing;
  if (typeof updateDockPlayState === 'function') {
    updateDockPlayState(playing);
  }
  if (playing) {
    iconPlay.classList.add('hidden');
    iconPause.classList.remove('hidden');
    if (waveIndicator) waveIndicator.classList.add('playing');
    if (amIconPlay) amIconPlay.classList.add('hidden');
    if (amIconPause) amIconPause.classList.remove('hidden');
    if (amCoverCard) amCoverCard.classList.add('playing');
    if (amCoverGlow) amCoverGlow.classList.add('playing');
    if (amCoverImg) amCoverImg.classList.add('auto-moving');
    if (amMotionVideo) {
      amMotionVideo.classList.add('auto-moving');
      if (!amMotionVideo.classList.contains('hidden')) {
        amMotionVideo.play().catch(() => {});
      }
    }
    if (amHeroMotionVideo && !amHeroMotionVideo.classList.contains('hidden')) {
      amHeroMotionVideo.play().catch(() => {});
      if (appleMusicState.isOpen && appleMusicModal && appleMusicModal.classList.contains('has-motion-fullscreen')) {
        startAmbientCanvasLoop();
      }
    }
    if (appleMusicState.isOpen && appleMusicState.activeTab === 'lyrics' && lyricsSyncRafId === null) {
      startLyricsSyncTicker();
    }
  } else {
    iconPlay.classList.remove('hidden');
    iconPause.classList.add('hidden');
    if (waveIndicator) waveIndicator.classList.remove('playing');
    if (amIconPlay) amIconPlay.classList.remove('hidden');
    if (amIconPause) amIconPause.classList.add('hidden');
    if (amCoverCard) amCoverCard.classList.remove('playing');
    if (amCoverGlow) amCoverGlow.classList.remove('playing');
    if (amCoverImg) amCoverImg.classList.remove('auto-moving');
    if (amMotionVideo) {
      amMotionVideo.classList.remove('auto-moving');
      amMotionVideo.pause();
    }
    stopAmbientCanvasLoop();
    stopLyricsSyncTicker();
    if (amHeroMotionVideo) {
      amHeroMotionVideo.pause();
    }
  }
}

let lastNativeCurLabel = '';
let lastNativeDurLabel = '';

function updateProgress() {
  const current = (Number.isFinite(state.audio.currentTime) && state.audio.currentTime > 0) ? state.audio.currentTime : 0;
  let total = (Number.isFinite(state.audio.duration) && state.audio.duration > 0) ? state.audio.duration : 0;
  if (!total && state.currentTrack && state.currentTrack.duration) {
    total = state.currentTrack.duration;
  }

  const curFmt = formatTime(current);
  const durFmt = total > 0 ? formatTime(total) : '00:00';
  if (curFmt !== lastNativeCurLabel) {
    lastNativeCurLabel = curFmt;
    currentTimeLabel.innerText = curFmt;
  }
  if (durFmt !== lastNativeDurLabel) {
    lastNativeDurLabel = durFmt;
    totalTimeLabel.innerText = durFmt;
  }

  if (total > 0) {
    const percent = Math.min(100, Math.max(0, (current / total) * 100));
    progressFill.style.width = `${percent}%`;
    progressThumb.style.left = `${percent}%`;
    const nowTs = Date.now();
    if (nowTs - lastMediaPosPushTs >= 1500) {
      lastMediaPosPushTs = nowTs;
      updateMediaSessionPosition(current, total);
    }
  }

  updateAppleMusicProgress(current, total);
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || isNaN(seconds) || seconds <= 0) return '00:00';
  const min = Math.floor(seconds / 60);
  const sec = Math.floor(seconds % 60);
  return `${min.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
}

function downloadFile(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.target = '_blank';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

let toastTimeout = null;
function showToast(message, options = {}) {
  if (!toastText || !toastNotification) return;
  if (toastTimeout) {
    clearTimeout(toastTimeout);
    toastTimeout = null;
  }
  toastText.textContent = message;
  const oldAction = toastNotification.querySelector('.toast-action-btn');
  if (oldAction) oldAction.remove();
  if (options && options.actionUrl && /^https?:\/\//i.test(options.actionUrl)) {
    const a = document.createElement('a');
    a.className = 'toast-action-btn';
    a.href = options.actionUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = options.actionLabel || 'ABRIR ENLACE';
    toastNotification.appendChild(a);
  }
  toastNotification.classList.remove('hidden');
  const ms = Number(options?.durationMs) || 4000;
  toastTimeout = setTimeout(() => toastNotification.classList.add('hidden'), ms);
}

// TOAST NOTIFICACIÓN ESQUINA SUPERIOR DERECHA
let trtTimeout = null;
function showTopRightToast(title, subtitle = '', iconType = 'success') {
  const toast = document.getElementById('topRightToast');
  const tTitle = document.getElementById('trtTitle');
  const tSub = document.getElementById('trtSubtitle');
  const tIcon = document.getElementById('trtIcon');
  const tIconWrap = document.getElementById('trtIconWrap');
  if (!toast) return;

  if (trtTimeout) {
    clearTimeout(trtTimeout);
    trtTimeout = null;
  }

  if (tTitle) tTitle.textContent = title;
  if (tSub) tSub.textContent = subtitle || '';

  let iconChar = '✓';
  let iconColor = 'var(--vice-cyan)';
  let borderColor = 'rgba(0, 240, 255, 0.45)';

  if (iconType === 'heart' || iconType === 'playlist') {
    iconChar = '❤️';
    iconColor = 'var(--vice-pink)';
    borderColor = 'rgba(255, 42, 133, 0.55)';
  } else if (iconType === 'shuffle') {
    iconChar = '🔀';
    iconColor = 'var(--vice-cyan)';
    borderColor = 'rgba(0, 240, 255, 0.6)';
  } else if (iconType === 'delete') {
    iconChar = '🗑️';
    iconColor = 'var(--vice-pink)';
    borderColor = 'rgba(255, 42, 133, 0.6)';
  } else if (iconType === 'dj') {
    iconChar = '🎛️';
    iconColor = '#ffb800';
    borderColor = 'rgba(255, 184, 0, 0.55)';
  } else if (iconType === 'info') {
    iconChar = 'ℹ️';
    iconColor = '#9d4edd';
    borderColor = 'rgba(157, 78, 221, 0.55)';
  }

  if (tIcon) tIcon.textContent = iconChar;
  if (tIconWrap) {
    tIconWrap.style.color = iconColor;
    tIconWrap.style.borderColor = iconColor;
  }
  toast.style.borderColor = borderColor;

  toast.classList.remove('hidden', 'trt-exit');

  trtTimeout = setTimeout(() => {
    toast.classList.add('trt-exit');
    setTimeout(() => {
      toast.classList.add('hidden');
      toast.classList.remove('trt-exit');
    }, 320);
  }, 3200);
}

// MODAL DE CONFIRMACIÓN DE ELIMINACIÓN DE PLAYLIST
let pendingTrackToDelete = null;

function showDeleteConfirmModal(track) {
  if (!track) return;
  pendingTrackToDelete = track;
  const modal = document.getElementById('deleteConfirmModal');
  const desc = document.getElementById('deleteModalDesc');
  if (desc) {
    desc.innerHTML = `¿Estás seguro de que deseas eliminar "<strong>${escapeHtml(track.title)}</strong>" de tu Playlist 3D?`;
  }
  if (modal) modal.classList.remove('hidden');
}

function hideDeleteConfirmModal() {
  pendingTrackToDelete = null;
  const modal = document.getElementById('deleteConfirmModal');
  if (modal) modal.classList.add('hidden');
}

function setupDeleteConfirmHandlers() {
  const backdrop = document.getElementById('deleteModalBackdrop');
  const btnCancel = document.getElementById('btnCancelDelete');
  const btnConfirm = document.getElementById('btnConfirmDelete');

  if (btnCancel) {
    btnCancel.onclick = hideDeleteConfirmModal;
  }
  if (backdrop) {
    backdrop.onclick = hideDeleteConfirmModal;
  }
  if (btnConfirm) {
    btnConfirm.onclick = () => {
      if (pendingTrackToDelete) {
        const track = pendingTrackToDelete;
        hideDeleteConfirmModal();
        removeFromUserPlaylist(track);
      } else {
        hideDeleteConfirmModal();
      }
    };
  }
}

// DETENER CUALQUIER REPRODUCCIÓN EN CURSO
function stopCurrentPlayback() {
  try {
    if (state.audio) {
      state.audio.pause();
      state.audio.currentTime = 0;
    }
  } catch (e) {}
  try {
    if (ytPlayer && typeof ytPlayer.stopVideo === 'function') {
      ytPlayer.stopVideo();
    } else if (ytPlayer && typeof ytPlayer.pauseVideo === 'function') {
      ytPlayer.pauseVideo();
    }
  } catch (e) {}
  stopYtProgress();
  setPlayingState(false);
  updateDockPlayState(false);
}

// MODAL DE CONFIRMACIÓN DE DESCARGA MP3
let pendingTrackToDownload = null;

function confirmDownloadSong(track) {
  if (!track || !track.title) {
    showTopRightToast('Descarga no disponible', 'No hay canción seleccionada', 'info');
    return;
  }
  pendingTrackToDownload = track;
  const modal = document.getElementById('downloadConfirmModal');
  const desc = document.getElementById('downloadModalDesc');
  if (desc) {
    desc.innerHTML = `¿Deseas descargar "<strong>${escapeHtml(track.title)}</strong>" (${escapeHtml(track.artist || 'Artista')}) en máxima calidad <strong>MP3 320 kbps</strong> oficial?`;
  }
  if (modal) modal.classList.remove('hidden');
}

function hideDownloadConfirmModal() {
  pendingTrackToDownload = null;
  const modal = document.getElementById('downloadConfirmModal');
  if (modal) modal.classList.add('hidden');
}

function setupDownloadConfirmHandlers() {
  const backdrop = document.getElementById('downloadModalBackdrop');
  const btnCancel = document.getElementById('btnCancelDownload');
  const btnConfirm = document.getElementById('btnConfirmDownload');

  if (btnCancel) btnCancel.onclick = hideDownloadConfirmModal;
  if (backdrop) backdrop.onclick = hideDownloadConfirmModal;
  if (btnConfirm) {
    btnConfirm.onclick = () => {
      if (pendingTrackToDownload) {
        const t = pendingTrackToDownload;
        hideDownloadConfirmModal();
        downloadMp3_320(t.artist, t.title, t.audioUrl || t.preview, t.videoId || t.video_id, {
          album: t.album,
          coverUrl: t.cover,
          year: t.releaseDate
        });
      } else {
        hideDownloadConfirmModal();
      }
    };
  }
}

// GESTOR DE COLA DE REPRODUCCIÓN (QUEUE MANAGER)
function updateQueueBadge() {
  const count = (state.queue && state.queue.length) || 0;
  const dockBadge = document.getElementById('dockQueueBadge');
  const playerBadge = document.getElementById('playerQueueBadge');
  const menuBadge = document.getElementById('amMenuQueueTag');
  const modalBadge = document.getElementById('queueBadgeCount');

  if (dockBadge) {
    dockBadge.textContent = count;
    dockBadge.classList.toggle('hidden', count === 0);
  }
  if (playerBadge) {
    playerBadge.textContent = count;
    playerBadge.classList.toggle('hidden', count === 0);
  }
  if (menuBadge) menuBadge.textContent = count;
  if (modalBadge) modalBadge.textContent = count;
}

function openQueueModal() {
  renderQueueItems();
  const modal = document.getElementById('queueModal');
  if (modal) modal.classList.remove('hidden');
}

function closeQueueModal() {
  const modal = document.getElementById('queueModal');
  if (modal) modal.classList.add('hidden');
}

function renderQueueItems() {
  const container = document.getElementById('queueListContainer');
  if (!container) return;
  updateQueueBadge();

  if (!state.queue || state.queue.length === 0) {
    container.innerHTML = `
      <div class="queue-empty-box">
        <div class="queue-empty-icon">📑</div>
        <div class="queue-empty-title">Tu cola de reproducción está vacía</div>
        <div class="queue-empty-desc">Usa el menú de 3 puntos (···) en cualquier canción y selecciona "Añadir a la cola" para programar qué escuchar a continuación.</div>
      </div>
    `;
    return;
  }

  let html = '';
  state.queue.forEach((item, idx) => {
    const cover = item.cover || 'https://via.placeholder.com/60/1a0933/ff2a85?text=VI';
    html += `
      <div class="queue-item" data-index="${idx}">
        <div class="queue-item-idx">${idx + 1}</div>
        <img src="${escapeHtml(cover)}" class="queue-item-cover" alt="Cover" />
        <div class="queue-item-meta">
          <div class="queue-item-title">${escapeHtml(item.title)}</div>
          <div class="queue-item-artist">${escapeHtml(item.artist || 'Artista')}</div>
        </div>
        <div class="queue-item-actions">
          ${idx > 0 ? `<button class="btn-q-act btn-q-up" title="Subir prioridad (escuchar antes)" data-index="${idx}">▲</button>` : ''}
          ${idx < state.queue.length - 1 ? `<button class="btn-q-act btn-q-down" title="Bajar prioridad" data-index="${idx}">▼</button>` : ''}
          <button class="btn-q-act btn-q-play" title="Reproducir ahora" data-index="${idx}">▶</button>
          <button class="btn-q-act btn-q-del" title="Quitar de la cola" data-index="${idx}">✕</button>
        </div>
      </div>
    `;
  });
  container.innerHTML = html;

  container.querySelectorAll('.btn-q-up').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const i = parseInt(btn.getAttribute('data-index'), 10);
      if (i > 0) {
        const temp = state.queue[i];
        state.queue[i] = state.queue[i - 1];
        state.queue[i - 1] = temp;
        renderQueueItems();
      }
    });
  });

  container.querySelectorAll('.btn-q-down').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const i = parseInt(btn.getAttribute('data-index'), 10);
      if (i < state.queue.length - 1) {
        const temp = state.queue[i];
        state.queue[i] = state.queue[i + 1];
        state.queue[i + 1] = temp;
        renderQueueItems();
      }
    });
  });

  container.querySelectorAll('.btn-q-play').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const i = parseInt(btn.getAttribute('data-index'), 10);
      const track = state.queue.splice(i, 1)[0];
      closeQueueModal();
      playFullSong(track.artist, track.title, track.cover, track.album, track.duration, track.preview);
      updateQueueBadge();
    });
  });

  container.querySelectorAll('.btn-q-del').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const i = parseInt(btn.getAttribute('data-index'), 10);
      state.queue.splice(i, 1);
      renderQueueItems();
    });
  });
}

function setupQueueHandlers() {
  const btnDockQueue = document.getElementById('btnDockQueue');
  const btnPlayerQueue = document.getElementById('btnPlayerQueue');
  const btnCloseQueue = document.getElementById('btnCloseQueueModal');
  const backdropQueue = document.getElementById('queueModalBackdrop');
  const btnClearQueue = document.getElementById('btnClearQueue');
  const btnMenuViewQueue = document.getElementById('amMenuBtnViewQueue');

  if (btnDockQueue) btnDockQueue.addEventListener('click', openQueueModal);
  if (btnPlayerQueue) btnPlayerQueue.addEventListener('click', openQueueModal);
  if (btnMenuViewQueue) {
    btnMenuViewQueue.addEventListener('click', () => {
      closeMoreMenu();
      openQueueModal();
    });
  }
  if (btnCloseQueue) btnCloseQueue.addEventListener('click', closeQueueModal);
  if (backdropQueue) backdropQueue.addEventListener('click', closeQueueModal);
  if (btnClearQueue) {
    btnClearQueue.addEventListener('click', () => {
      if (!state.queue || state.queue.length === 0) {
        return;
      }
      if (confirm('¿Estás seguro de que deseas vaciar toda la cola de reproducción?')) {
        state.queue = [];
        renderQueueItems();
      }
    });
  }
}

// ========================================================
// CARGADOR HOME // TOP 10 COLOMBIA & LANZAMIENTOS (SPOTIFY / APPLE STYLE)
// ========================================================
async function loadHomeContent() {
  const topRankingList = document.getElementById('topRankingList');
  const homeTrendingGrid = document.getElementById('homeTrendingGrid');
  if (!topRankingList) return;

  try {
    let tracks = [];
    let albums = [];
    let artists = [];
    let countryName = 'COLOMBIA';

    // 1. Probar backend Render (detecta automáticamente el país desde el que se conecta el usuario)
    try {
      const res = await fetch('/api/top-colombia');
      const data = await res.json();
      if (data && data.success && Array.isArray(data.tracks) && data.tracks.length > 0) {
        tracks = data.tracks;
        artists = data.artists || [];
        albums = data.albums || [];
        if (data.countryName) countryName = data.countryName;
      }
    } catch (e) {
      console.warn('Backend top-colombia no respondió, intentando JSONP:', e.message);
    }

    const formatCountryTitle = (str) => String(str || 'Colombia')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .map((w, i) => (i > 0 && /^(de|del|la|las|los|y|e)$/.test(w)) ? w : (w.charAt(0).toUpperCase() + w.slice(1)))
      .join(' ');
    const countrySpan = document.getElementById('homeCountryName');
    const artCountrySpan = document.getElementById('homeArtistsCountryName');
    const albCountrySpan = document.getElementById('homeAlbumsCountryName');
    if (countrySpan) countrySpan.textContent = formatCountryTitle(countryName);
    if (artCountrySpan) artCountrySpan.textContent = countryName;
    if (albCountrySpan) albCountrySpan.textContent = countryName;

    // Asegurar que nunca se filtren artistas ajenos al chart de Colombia
    if (countryName === 'COLOMBIA' && artists) {
      artists = artists.filter(a => !/^(v|drake|linkin park|taylor swift|noah kahan|mariah carey)$/i.test((a.name || '').trim()));
    }

    // Intentar obtener artistas de Colombia directamente vía JSONP desde el navegador
    if (!artists || artists.length === 0) {
      try {
        const artChart = await fetchDeezerJsonp('/chart/73/artists');
        if (artChart && Array.isArray(artChart.data) && artChart.data.length > 0) {
          artists = artChart.data.slice(0, 10).map((a, idx) => ({
            rank: idx + 1,
            id: a.id,
            name: a.name,
            picture: a.picture_xl || a.picture_big || a.picture_medium,
            link: a.link,
            type: 'artist'
          }));
        }
      } catch (_) {}
    }

    // 2. Fallback JSONP directo con playlist oficial Deezer Top Colombia (1116188451)
    if (tracks.length === 0) {
      const dzData = await fetchDeezerJsonp('/playlist/1116188451');
      if (dzData && dzData.tracks && Array.isArray(dzData.tracks.data)) {
        tracks = dzData.tracks.data.slice(0, 10).map((t, idx) => ({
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
        }));
      }
    }

    // Guardar tracks/álbumes/país en state para navegación y descubrimiento variado
    state.homeCountryName = countryName;
    state.homeAlbums = albums;
    state.rankingTracks = tracks;
    prewarmTrackVideoIds(tracks);

    // Renderizar Ranking Top 10
    topRankingList.innerHTML = '';
    if (tracks.length === 0) {
      topRankingList.innerHTML = '<p style="padding: 2.5rem; color: var(--text-dim); text-align: center; font-family: var(--font-mono);">Conectando con el satélite de audio... Vuelve a intentarlo en unos instantes.</p>';
    } else {
      tracks.forEach((track, index) => {
        const trackObj = {
          title: track.title,
          artist: track.artist,
          album: track.album,
          albumId: track.albumId,
          cover: track.coverXl,
          preview: track.preview,
          duration: track.duration,
          videoId: track.videoId || ''
        };
        const trackKey = getTrackKey(trackObj);
        const isSelected = state.selectedTracks.has(trackKey);

        const row = document.createElement('div');
        row.className = `ranking-row ${index === 0 ? 'rank-first' : ''} ${isSelected ? 'is-selected' : ''}`;
        
        const rankNumStr = track.rank < 10 ? `0${track.rank}` : `${track.rank}`;
        const durationFormatted = formatTime(track.duration);

        row.innerHTML = `
          <div class="ranking-num">
            <label class="custom-track-checkbox row-track-checkbox" title="Seleccionar canción">
              <input type="checkbox" class="track-select-cb" data-track-key="${trackKey}" ${isSelected ? 'checked' : ''}>
              <span class="cb-checkmark"></span>
            </label>
            <span>${index === 0 ? '👑 01' : rankNumStr}</span>
          </div>

          <div class="ranking-track-cell">
            <div class="ranking-thumb-wrap">
              <img src="${track.coverXl || 'https://via.placeholder.com/80/1a0933/ff2a85?text=VI'}" alt="${track.title}" class="ranking-thumb-img" loading="lazy">
              <div class="ranking-thumb-play">▶</div>
            </div>
            <div class="ranking-track-meta">
              <span class="ranking-track-title" title="${track.title}">${track.title}</span>
              <span class="ranking-track-artist">${formatArtistPills(track.artist)}</span>
            </div>
          </div>

          <div class="ranking-album-cell">
            <a href="javascript:void(0)" class="ranking-album-link" title="${track.album}">${track.album}</a>
          </div>

          <div class="ranking-time-cell">
            ${durationFormatted}
          </div>

          <div class="ranking-actions-cell">
            <button class="btn-rank-action btn-rank-full" title="Reproducir canción completa HD">
              ▶ <span>REPRODUCIR</span>
            </button>
            <button class="btn-track-more" title="Más opciones (Descargar MP3, FLAC, Cola)">
              <svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18">
                <circle cx="5" cy="12" r="2.2"></circle>
                <circle cx="12" cy="12" r="2.2"></circle>
                <circle cx="19" cy="12" r="2.2"></circle>
              </svg>
            </button>
          </div>
        `;

        const playTopFull = () => {
          playFullSong(track.artist, track.title, track.coverXl, track.album, track.duration, track.preview);
        };

        row.addEventListener('pointerenter', () => prewarmTrackVideoIds([track]), { once: true });

        row.querySelector('.ranking-thumb-wrap').addEventListener('click', (e) => {
          e.stopPropagation();
          playTopFull();
        });

        row.querySelector('.btn-rank-full').addEventListener('click', (e) => {
          e.stopPropagation();
          playTopFull();
        });

        row.querySelector('.btn-track-more').addEventListener('click', (e) => {
          e.stopPropagation();
          openTrackContextMenu({
            title: track.title,
            artist: track.artist,
            cover: track.coverXl,
            album: track.album,
            albumId: track.albumId,
            preview: track.preview,
            audioUrl: track.preview,
            duration: track.duration,
            lucidaUrl: track.lucidaUrl
          }, e.currentTarget);
        });

        const artistLink = row.querySelector('.ranking-track-artist');
        if (artistLink) {
          artistLink.addEventListener('click', (e) => {
            e.stopPropagation();
            openArtistProfile(track.artist);
          });
        }

        const albumLink = row.querySelector('.ranking-album-link');
        if (albumLink && track.albumId) {
          albumLink.addEventListener('click', (e) => {
            e.stopPropagation();
            openAlbumDetail(track.albumId);
          });
        }

        const cb = row.querySelector('.track-select-cb');
        if (cb) {
          cb.addEventListener('click', e => e.stopPropagation());
          cb.addEventListener('change', e => {
            e.stopPropagation();
            toggleTrackSelection(trackObj, cb.checked, row);
          });
        }

        topRankingList.appendChild(row);
      });
    }

    // Renderizar Artistas Más Escuchados (8 balanceados en fila inicial + botón "VER MÁS ARTISTAS +")
    const homeArtistsGrid = document.getElementById('homeArtistsGrid');
    const btnShowMoreArtists = document.getElementById('btnShowMoreArtists');
    if (homeArtistsGrid) {
      const fallbackArtists = [
        { name: 'Ryan Castro', picture: 'https://cdn-images.dzcdn.net/images/artist/85e4705e8cab0354605581abd89c703d/500x500-000000-80-0-0.jpg', rank: 1 },
        { name: 'KAROL G', picture: 'https://cdn-images.dzcdn.net/images/artist/5b0aab23f8d2856951a92f3a9faf70e3/500x500-000000-80-0-0.jpg', rank: 2 },
        { name: 'Feid', picture: 'https://cdn-images.dzcdn.net/images/artist/e629c93e03b3c225d8d52a42bae71537/500x500-000000-80-0-0.jpg', rank: 3 },
        { name: 'Bad Bunny', picture: 'https://cdn-images.dzcdn.net/images/artist/044a3f315b041864887a8dd8709e6926/500x500-000000-80-0-0.jpg', rank: 4 },
        { name: 'Diomedes Diaz', picture: 'https://cdn-images.dzcdn.net/images/artist/fd9922415127264b9708992d5b0908a4/500x500-000000-80-0-0.jpg', rank: 5 },
        { name: 'Silvestre Dangond', picture: 'https://cdn-images.dzcdn.net/images/artist/615aa8dceb24854b2cfdbe6339067242/500x500-000000-80-0-0.jpg', rank: 6 },
        { name: 'Beele', picture: 'https://cdn-images.dzcdn.net/images/artist/517e60ed50f56034769b7e845a71e35c/500x500-000000-80-0-0.jpg', rank: 7 },
        { name: 'Shakira', picture: 'https://cdn-images.dzcdn.net/images/artist/69c569506a8ff6ab0edfecbd1adf94b0/500x500-000000-80-0-0.jpg', rank: 8 },
        { name: 'J Balvin', picture: 'https://cdn-images.dzcdn.net/images/artist/325eaa46bc25052d0e3d549d60cc8225/500x500-000000-80-0-0.jpg', rank: 9 },
        { name: 'Blessd', picture: 'https://cdn-images.dzcdn.net/images/artist/69b88c2b62f4380bce18095beb96527c/500x500-000000-80-0-0.jpg', rank: 10 },
        { name: 'Maluma', picture: 'https://cdn-images.dzcdn.net/images/artist/69defce1be19bb2abf80cb7b1d936cdc/500x500-000000-80-0-0.jpg', rank: 11 },
        { name: 'Don Omar', picture: 'https://cdn-images.dzcdn.net/images/artist/3edb52cebe741e547363a093e26d4655/500x500-000000-80-0-0.jpg', rank: 12 }
      ];
      let topArtists = (artists && Array.isArray(artists) && artists.length > 0) ? [...artists] : [...fallbackArtists];
      // Blindar fotos de Blessd / Maluma y evitar avatares vacíos de Deezer (/artist// o hash roto)
      topArtists = topArtists.map(a => {
        const nm = (a.name || '').trim().toLowerCase();
        if (nm === 'blessd' && (!a.picture || a.picture.includes('23fc8c0353fa282b7db5b6a71eec8bce') || a.picture.includes('/artist//'))) {
          return { ...a, id: 106632, picture: 'https://cdn-images.dzcdn.net/images/artist/69b88c2b62f4380bce18095beb96527c/500x500-000000-80-0-0.jpg' };
        }
        if (nm === 'maluma' && (!a.picture || a.picture.includes('88eb26f3fc30dfed7059d709876bcff2') || a.picture.includes('/artist//'))) {
          return { ...a, id: 1424602, picture: 'https://cdn-images.dzcdn.net/images/artist/69defce1be19bb2abf80cb7b1d936cdc/500x500-000000-80-0-0.jpg' };
        }
        return a;
      });
      for (const fb of fallbackArtists) {
        if (!topArtists.some(x => (x.name || '').trim().toLowerCase() === fb.name.toLowerCase())) {
          topArtists.push({ ...fb, rank: topArtists.length + 1 });
        }
      }

      let renderedArtistsCount = 0;
      let visibleArtistsCount = 8;
      homeArtistsGrid.innerHTML = '';
      const renderArtistsSlice = () => {
        topArtists.slice(renderedArtistsCount, visibleArtistsCount).forEach(art => {
          let safePic = (!art.picture || art.picture.includes('/artist//') || art.picture.includes('23fc8c0353fa282b7db5b6a71eec8bce') || art.picture.includes('88eb26f3fc30dfed7059d709876bcff2'))
            ? `https://via.placeholder.com/150/1a0933/00f0ff?text=${encodeURIComponent(art.name[0])}`
            : art.picture;
          if (safePic.includes('dzcdn.net/images/artist/') && safePic.includes('/1000x1000-')) {
            safePic = safePic.replace('/1000x1000-', '/500x500-');
          }
          const artCard = document.createElement('div');
          artCard.className = 'artist-bubble-card';
          artCard.title = `Ver discografía completa de ${art.name}`;
          artCard.innerHTML = `
            <div class="artist-bubble-avatar-wrap">
              <img class="artist-bubble-avatar" src="${safePic}" alt="${art.name}" decoding="async" onerror="this.src='https://via.placeholder.com/150/1a0933/00f0ff?text=${encodeURIComponent(art.name[0])}'">
              <span class="artist-bubble-rank">#${art.rank}</span>
            </div>
            <span class="artist-bubble-name">${escapeHtml(art.name)}</span>
            <span class="artist-bubble-sub">TOP ARTIST</span>
          `;
          artCard.addEventListener('click', () => openArtistProfile(art.name));
          homeArtistsGrid.appendChild(artCard);
        });
        renderedArtistsCount = Math.min(visibleArtistsCount, topArtists.length);
        if (btnShowMoreArtists) {
          if (visibleArtistsCount < topArtists.length) {
            btnShowMoreArtists.classList.remove('hidden');
            btnShowMoreArtists.onclick = () => {
              visibleArtistsCount = Math.min(topArtists.length, visibleArtistsCount + 8);
              renderArtistsSlice();
            };
          } else {
            btnShowMoreArtists.classList.add('hidden');
          }
        }
      };
      renderArtistsSlice();
    }

    // Auto-actualización periódica en vivo del Top 10 y Artistas (cada 5 minutos)
    if (!window._topChartsIntervalSet) {
      window._topChartsIntervalSet = true;
      setInterval(() => {
        if (state.currentMode === 'home') {
          console.log('[Live Charts] Refrescando charts en vivo...');
          loadHomeContent();
        }
      }, 5 * 60 * 1000);
    }

    // Renderizar Álbumes destacados (8 balanceados + botón "VER MÁS ÁLBUMES +")
    const btnShowMoreAlbums = document.getElementById('btnShowMoreAlbums');
    if (homeTrendingGrid) {
      if (!albums || albums.length === 0) {
        const [dzBlessd, dzFeid, dzKarol] = await Promise.all([
          fetchDeezerJsonp('/search/album?q=Blessd+SUPERSTAR&limit=3'),
          fetchDeezerJsonp('/search/album?q=Feid+FERXXO&limit=3'),
          fetchDeezerJsonp('/search/album?q=Karol+G&limit=3')
        ]);
        const combo = [
          ...(dzBlessd?.data || []),
          ...(dzFeid?.data || []),
          ...(dzKarol?.data || [])
        ];
        albums = combo.map(a => ({
          id: `deezer_${a.id}`,
          deezerId: a.id,
          title: a.title,
          artist: a.artist ? a.artist.name : 'Artista',
          coverXl: a.cover_xl || a.cover_big || a.cover_medium,
          nbTracks: a.nb_tracks || '—'
        }));
      }

      let renderedAlbumsCount = 0;
      let visibleAlbumsCount = 8;
      homeTrendingGrid.innerHTML = '';
      const renderHomeAlbumsSlice = () => {
        albums.slice(renderedAlbumsCount, visibleAlbumsCount).forEach(album => {
          const card = document.createElement('div');
          card.className = 'album-card';
          card.innerHTML = `
            <div class="album-cover-wrapper" title="Clic para ver discografía">
              <img src="${album.coverXl || 'https://via.placeholder.com/300/1a0933/ff2a85?text=VI'}" alt="${album.title}" class="album-cover-img" decoding="async">
              <div class="album-hover-overlay">
                <span class="btn-open-album-hint">VER DISCOGRAFÍA</span>
              </div>
            </div>
            <div class="album-info">
              <h4 class="album-title" title="${album.title}">${album.title}</h4>
              <p class="album-artist">${formatArtistPills(album.artist)}</p>
              <div class="album-meta">
                <span class="album-tracks-count">${album.nbTracks} canciones</span>
                <span class="album-type-badge">ÁLBUM</span>
              </div>
            </div>
          `;
          card.addEventListener('click', (e) => {
            if (e.target.closest('.artist-clickable-pill') || e.target.closest('.artist-clickable')) return;
            openAlbumDetail(album.id);
          });
          homeTrendingGrid.appendChild(card);
        });
        renderedAlbumsCount = Math.min(visibleAlbumsCount, albums.length);
        if (btnShowMoreAlbums) {
          if (visibleAlbumsCount < albums.length) {
            btnShowMoreAlbums.classList.remove('hidden');
            btnShowMoreAlbums.onclick = () => {
              visibleAlbumsCount = Math.min(albums.length, visibleAlbumsCount + 8);
              renderHomeAlbumsSlice();
            };
          } else {
            btnShowMoreAlbums.classList.add('hidden');
          }
        }
      };
      renderHomeAlbumsSlice();
    }

  } catch (err) {
    console.error('Error cargando Home Content:', err);
  }
}

let cachedVizGrad = null;
function startVisualizer() {
  if (!vCtx) return;

  function draw() {
    if (document.hidden || appleMusicState.isOpen) {
      setTimeout(() => requestAnimationFrame(draw), 500);
      return;
    }
    if (!state.isPlaying) {
      vCtx.clearRect(0, 0, visualizerCanvas.width, visualizerCanvas.height);
      setTimeout(() => requestAnimationFrame(draw), 400);
      return;
    }
    vCtx.clearRect(0, 0, visualizerCanvas.width, visualizerCanvas.height);
    if (!cachedVizGrad) {
      cachedVizGrad = vCtx.createLinearGradient(0, 0, 0, visualizerCanvas.height);
      cachedVizGrad.addColorStop(0, '#ff2a85');
      cachedVizGrad.addColorStop(1, '#00f0ff');
    }
    vCtx.fillStyle = cachedVizGrad;

    const numBars = 16;
    const barWidth = 4;
    const spacing = 4;
    const t = Date.now() * (state.currentSpeed || 1);

    for (let i = 0; i < numBars; i++) {
      const wave = Math.sin(t / 140 + i * 0.7) * 14 + Math.cos(t / 200 + i) * 6;
      const height = Math.max(3, Math.min(visualizerCanvas.height - 4, 16 + wave));
      const x = i * (barWidth + spacing) + 4;
      const y = visualizerCanvas.height - height;
      vCtx.fillRect(x, y, barWidth, height);
    }

    requestAnimationFrame(draw);
  }

  draw();
}

// ========================================================
// CONTROLADOR APPLE MUSIC // MOVING COVER & LIVE LYRICS
// ========================================================

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function updateClockIndicator() {
  const amClockTime = document.getElementById('amClockTime');
  if (!amClockTime) return;
  const now = new Date();
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  amClockTime.innerText = `${hours}:${minutes}`;
}

function openAppleMusicModal(navOpts = {}) {
  if (!appleMusicModal) return;
  if (!state.currentTrack) {
    showToast('⚠️ Reproduce primero una canción para abrir la interfaz Apple Music.');
    return;
  }

  const fromHistory = !!navOpts.fromHistory;
  appleMusicState.isOpen = true;
  if (!fromHistory) pushNavState({ view: 'player' });
  appleMusicModal.classList.remove('hidden');
  appleMusicModal.classList.toggle('am-pointer-inside', appleMusicModal.matches(':hover'));
  document.body.style.overflow = 'hidden';

  updateClockIndicator();

  // Sincronizar metadatos y carátula
  updateAppleMusicTrackInfo(state.currentTrack);

  // Sincronizar estado de reproducción y vinilo
  setPlayingState(state.isPlaying);

  // Sincronizar velocidad
  if (amBtnSpeed) {
    amBtnSpeed.innerText = formatSpeedLabel(state.currentSpeed || 1);
  }

  // Sincronizar Smart DJ UI
  updateSmartDjUI();

  // Sincronizar progreso actual (incluyendo full_yt)
  const isYtMode = (state.playbackSource === 'full' || state.playbackSource === 'full_yt') && ytPlayer && typeof ytPlayer.getCurrentTime === 'function';
  const cur = isYtMode
    ? (ytPlayer.getCurrentTime() || 0)
    : (state.audio ? state.audio.currentTime || 0 : 0);
  const dur = isYtMode
    ? (ytPlayer.getDuration() || state.currentTrack.duration || 0)
    : (state.audio ? (state.audio.duration || state.currentTrack.duration || 0) : (state.currentTrack.duration || 0));
  updateAppleMusicProgress(cur, dur);
  resumeMotionArtworkAndEdges();
  if (appleMusicState.activeTab === 'lyrics') startLyricsSyncTicker();
}

function closeAppleMusicModal(navOpts = {}) {
  if (!appleMusicModal) return;
  closeMoreMenu();
  stopAmbientCanvasLoop();
  stopLyricsSyncTicker();
  appleMusicState.isOpen = false;
  appleMusicModal.classList.add('hidden');
  appleMusicModal.classList.remove('am-pointer-inside');
  document.body.style.overflow = '';
}

function centerActiveLyricLine(activeEl, behavior = 'smooth') {
  if (!activeEl || !amLyricsContainer) return;
  const cRect = amLyricsContainer.getBoundingClientRect();
  const eRect = activeEl.getBoundingClientRect();
  if (!cRect.height) return;
  const rawTarget = amLyricsContainer.scrollTop + (eRect.top - cRect.top) - (cRect.height / 2) + (eRect.height / 2);
  const maxScroll = Math.max(0, amLyricsContainer.scrollHeight - amLyricsContainer.clientHeight);
  const targetTop = Math.max(0, Math.min(maxScroll, rawTarget));
  const jumpLarge = Math.abs(targetTop - amLyricsContainer.scrollTop) > cRect.height * 1.1;
  amLyricsContainer.scrollTo({ top: targetTop, behavior: (behavior === 'instant' || jumpLarge) ? 'instant' : 'smooth' });
}

function switchAppleMusicTab(tab) {
  appleMusicState.activeTab = tab;
  if (tab === 'cover') {
    stopLyricsSyncTicker();
    if (btnAmTabCover) btnAmTabCover.classList.add('active');
    if (btnAmTabLyrics) btnAmTabLyrics.classList.remove('active');
    if (amCoverSection) amCoverSection.classList.remove('hidden');
    if (amLyricsSection) amLyricsSection.classList.add('hidden');
    if (appleMusicModal) appleMusicModal.classList.remove('am-tab-lyrics-open');
  } else {
    if (btnAmTabLyrics) btnAmTabLyrics.classList.add('active');
    if (btnAmTabCover) btnAmTabCover.classList.remove('active');
    if (amLyricsSection) amLyricsSection.classList.remove('hidden');
    if (amCoverSection) amCoverSection.classList.add('hidden');
    if (appleMusicModal) appleMusicModal.classList.add('am-tab-lyrics-open');
    
    // Si aún no se han cargado letras para la pista actual, cargarlas
    if (state.currentTrack && (!appleMusicState.lyrics || appleMusicState.lyrics.length === 0)) {
      fetchAppleMusicLyrics(state.currentTrack.artist, state.currentTrack.title, state.currentTrack.duration || 0);
    } else if (appleMusicState.activeLyricIndex >= 0 && appleMusicState.lyrics[appleMusicState.activeLyricIndex]?.el && amLyricsContainer) {
      const activeEl = appleMusicState.lyrics[appleMusicState.activeLyricIndex].el;
      requestAnimationFrame(() => centerActiveLyricLine(activeEl, 'instant'));
    }
    startLyricsSyncTicker();
  }
}

function updateAppleMusicTrackInfo(track, options = {}) {
  if (!track) return;

  const displayArt = getDisplayArtist(track);
  if (amTrackTitle) amTrackTitle.innerText = track.title || 'Pista de Audio';
  if (amTrackArtist) amTrackArtist.innerHTML = formatArtistPills(displayArt || 'Artista');
  if (playerArtist && state.currentTrack && normalizeStr(state.currentTrack.title) === normalizeStr(track.title || '')) {
    playerArtist.innerHTML = formatArtistPills(displayArt || 'Artista');
  }
  if (amTrackAlbum) {
    amTrackAlbum.innerText = track.album || 'Single';
    syncAmAlbumLinkForTrack(track);
  }
  if (!hasMultiArtists(displayArt)) {
    enrichTrackArtistsAsync(track);
  }

  const coverUrl = track.cover || (state.currentAlbum && state.currentAlbum.coverXl) || 'https://via.placeholder.com/500/1a0933/ff2a85?text=VI';

  if (amCoverImg && amCoverImg.src !== coverUrl) amCoverImg.src = coverUrl;
  const lyrMiniCover = document.getElementById('amLyricsTrackCover');
  const lyrMiniTitle = document.getElementById('amLyricsTrackTitle');
  const lyrMiniArtist = document.getElementById('amLyricsTrackArtist');
  if (lyrMiniCover && lyrMiniCover.src !== coverUrl) lyrMiniCover.src = coverUrl;
  if (lyrMiniTitle) lyrMiniTitle.textContent = track.title || 'Pista de Audio';
  if (lyrMiniArtist) lyrMiniArtist.textContent = (displayArt || 'Artista').replace(/\s+x\s+/gi, ', ');
  if (amCoverGlow) {
    amCoverGlow.style.backgroundImage = `url('${coverUrl}')`;
  }
  if (amAmbientBg) {
    amAmbientBg.style.backgroundImage = `radial-gradient(circle at 50% 35%, rgba(255, 42, 133, 0.42) 0%, rgba(0, 240, 255, 0.32) 40%, rgba(10, 4, 18, 0.95) 85%), url('${coverUrl}')`;
  }

  // Si cambia la pista (o forceReset), limpiar INMEDIATAMENTE videos/letras anteriores para evitar flashes o restos de la canción pasada
  const trackKey = `${normalizeStr(track.artist || '')}::${normalizeStr(track.album || '')}::${normalizeStr(track.title || '')}`;
  if (options.forceReset || appleMusicState.trackKey !== trackKey) {
    appleMusicState.trackKey = trackKey;
    appleMusicState.currentMotion = null;
    appleMusicState.lyrics = [];
    appleMusicState.lyricsMetaDur = 0;
    appleMusicState.lyricsTrackVideoTitle = track.videoTitle || '';
    appleMusicState.manualOffsetSec = Number(lyricsManualOffsets[trackKey]) || 0;
    appleMusicState.activeLyricIndex = -1;
    updateLyricsOffsetUi();
    resetLyricsClockAnchor(getCurrentMediaTimeRaw());
    resetMotionArtworkUI();
    fetchAppleMusicLyrics(track.artist, track.title, track.duration || 0);
    fetchMotionArtwork(track.artist, track.album, track.title);
  }
}

async function fetchMotionArtwork(artist, album, title) {
  const reqId = ++motionRequestId;
  if (!amHeroMotionVideo && !amMotionVideo) return;

  try {
    const data = await fetchMotionArtworkCached(artist, album, title);
    // Cancelar si el usuario ya cambió de canción mientras respondía el servidor
    if (reqId !== motionRequestId) return;
    if (data && data.hasMotion && data.videoUrl) {
      appleMusicState.currentMotion = data;
      applyMotionStreamsForViewport(data, reqId);
      return;
    }
  } catch (err) {
    console.warn('Error cargando motion artwork:', err.message);
  }

  if (reqId !== motionRequestId) return;
  appleMusicState.currentMotion = null;
  resetMotionArtworkUI();
  if (amCoverImg) {
    amCoverImg.style.opacity = '1';
    amCoverImg.classList.add('auto-moving');
  }
}

let lastAmCurLabel = '';
let lastAmDurLabel = '';

function updateAppleMusicProgress(current, total) {
  const safeCurrent = (Number.isFinite(current) && current > 0) ? current : 0;
  let safeTotal = (Number.isFinite(total) && total > 0) ? total : 0;
  if (!safeTotal && state.currentTrack && state.currentTrack.duration) {
    safeTotal = state.currentTrack.duration;
  }

  const curFmt = formatTime(safeCurrent);
  const durFmt = safeTotal > 0 ? formatTime(safeTotal) : '00:00';
  if (amTimeCurrent && curFmt !== lastAmCurLabel) {
    lastAmCurLabel = curFmt;
    amTimeCurrent.innerText = curFmt;
  }
  if (amTimeTotal && durFmt !== lastAmDurLabel) {
    lastAmDurLabel = durFmt;
    amTimeTotal.innerText = durFmt;
  }

  if (safeTotal > 0 && amProgressFill) {
    const percent = Math.min(100, Math.max(0, (safeCurrent / safeTotal) * 100));
    amProgressFill.style.width = `${percent}%`;
    if (amProgressThumb) amProgressThumb.style.left = `${percent}%`;
  }

  // Solo sincronizar DOM de letras cuando la pestaña LETRAS está abierta y pausada (en reproducción manda el rAF a 60 fps)
  if (appleMusicState.isOpen && appleMusicState.activeTab === 'lyrics' && lyricsSyncRafId === null) {
    updateLyricsSync(safeCurrent);
  }
}

function parseLrc(lrcText) {
  if (!lrcText || typeof lrcText !== 'string') return [];
  const lines = lrcText.split('\n');
  const result = [];
  const timeRegex = /\[(\d{2}):(\d{2}(?:\.\d{1,3})?)\]/g;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let match;
    const timestamps = [];
    while ((match = timeRegex.exec(trimmed)) !== null) {
      const min = parseInt(match[1], 10);
      const sec = parseFloat(match[2]);
      timestamps.push(min * 60 + sec);
    }

    const text = trimmed.replace(/\[\d{2}:\d{2}(?:\.\d{1,3})?\]/g, '').trim();
    if (timestamps.length > 0) {
      for (const t of timestamps) {
        result.push({ time: t, text: text || '♪' });
      }
    }
  }

  result.sort((a, b) => a.time - b.time);
  return result;
}

function seekToTimestamp(targetTime) {
  if ((state.playbackSource === 'full' || state.playbackSource === 'full_yt') && ytPlayer && typeof ytPlayer.seekTo === 'function') {
    ytPlayer.seekTo(targetTime, true);
    updateMediaSessionPosition(targetTime, ytPlayer.getDuration() || 0);
  } else if (state.audio) {
    state.audio.currentTime = targetTime;
    updateMediaSessionPosition(targetTime, state.audio.duration || 0);
  }
  resetLyricsClockAnchor(targetTime);
  updateLyricsSync(targetTime);
}

async function fetchLyricsDataFast(artist, title, duration = 0) {
  const cleanTitle = (title || '')
    .replace(/\s*[\(\[](?:Official|Video|Audio|Visualizer|Lyric|Letra|Explicit|Version|Radio Version|Original|En Vivo|Live|uy_como|premium_remix|sirena_besarico_costeña).*?[\)\]]/gi, '')
    .replace(/\s*-\s*(?:Official|Video|Visualizer).*$/gi, '')
    .replace(/\.{2,}/g, ' ')
    .replace(/\s*feat\..*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  const cleanArtist = (artist || '').split(/\s*(?:,|&|\/|\bx\b|\bft\.?|\bfeat\.?)\s*/i)[0].trim();
  const normArtistAscii = normalizeStr(cleanArtist);
  const targetDur = Math.round(Number(duration) || 0);
  const cacheKey = `${normArtistAscii}:::${normalizeStr(cleanTitle)}:::${targetDur > 30 ? targetDur : 0}`;
  if (lyricsMemoryCache.has(cacheKey)) {
    return lyricsMemoryCache.get(cacheKey);
  }

  let lyricsData = null;
  const hasIntroGapDefect = (lrc) => {
    if (!lrc) return false;
    const lines = parseLrc(lrc);
    return lines.length >= 2 && (lines[1].time - lines[0].time) >= 7.5 && lines[0].time < 4;
  };
  try {
    const durQuery = targetDur > 30 ? `&duration=${encodeURIComponent(targetDur)}` : '';
    const getUrl = `https://lrclib.net/api/get?artist_name=${encodeURIComponent(cleanArtist)}&track_name=${encodeURIComponent(cleanTitle)}${durQuery}`;
    const res = await fetch(getUrl);
    if (res.ok) {
      const data = await res.json();
      if (data && (data.syncedLyrics || data.plainLyrics)) {
        lyricsData = data;
      }
    }
  } catch (err) {
    console.warn('LrcLib get error:', err.message);
  }

  // Si no hay letra o la versión devuelta tiene hueco de intro (>7.5s) o desfase de duración (>6s), buscar versión de estudio exacta (probando también artista normalizado sin ø/tildes)
  const getDurMismatch = lyricsData && targetDur > 30 && Number.isFinite(lyricsData.duration) && Math.abs(lyricsData.duration - targetDur) > 6;
  if (!lyricsData || !lyricsData.syncedLyrics || hasIntroGapDefect(lyricsData.syncedLyrics) || getDurMismatch) {
    const qCandidates = [`${cleanArtist} ${cleanTitle}`];
    if (normArtistAscii && normArtistAscii !== cleanArtist.toLowerCase()) {
      qCandidates.push(`${normArtistAscii} ${cleanTitle}`);
    }
    const shortTitle = cleanTitle.split(/\s+/).slice(0, 3).join(' ');
    if (shortTitle && shortTitle !== cleanTitle) {
      qCandidates.push(`${normArtistAscii || cleanArtist} ${shortTitle}`);
    }
    const normArt = normArtistAscii;
    const normTit = normalizeStr(cleanTitle);
    const wantsLive = /live|en vivo/i.test(title || '');
    for (const sq of qCandidates) {
      try {
        const searchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(sq)}`;
        const sRes = await fetch(searchUrl);
        if (!sRes.ok) continue;
        const arr = await sRes.json();
        if (Array.isArray(arr) && arr.length > 0) {
          const scored = arr
            .filter(x => x && (x.syncedLyrics || x.plainLyrics))
            .map(x => {
              let sc = 0;
              const xa = normalizeStr(x.artistName || '');
              const xt = normalizeStr(x.trackName || '');
              if (xa.includes(normArt) || normArt.includes(xa) || xa.replace(/(.)\1+/g, '$1') === normArt.replace(/(.)\1+/g, '$1')) sc += 200;
              if (xt === normTit) sc += 200;
              else if (xt.includes(normTit) || normTit.includes(xt)) sc += 120;
              if (x.syncedLyrics) sc += 160;
              if (hasIntroGapDefect(x.syncedLyrics)) sc -= 180;
              if (!wantsLive && /live|en vivo|paused|karaoke|slowed/i.test(xt)) sc -= 350;
              if (targetDur > 30 && Number.isFinite(x.duration)) {
                const diff = Math.abs(x.duration - targetDur);
                if (diff <= 3) sc += 260;
                else if (diff <= 7) sc += 120;
                else if (diff <= 12) sc += 20;
                else sc -= 300;
              }
              return { x, sc };
            })
            .sort((a, b) => b.sc - a.sc);
          if (scored[0]?.x && (!lyricsData || getDurMismatch || scored[0].sc > 340 || !hasIntroGapDefect(scored[0].x.syncedLyrics))) {
            lyricsData = scored[0].x;
            if (lyricsData.syncedLyrics && !hasIntroGapDefect(lyricsData.syncedLyrics)) break;
          }
        }
      } catch (err) {
        console.warn('LrcLib search error:', err.message);
      }
    }
  }

  lyricsMemoryCache.set(cacheKey, lyricsData);
  return lyricsData;
}

async function fetchAppleMusicLyrics(artist, title, duration = 0) {
  if (!amLyricsContainer) return;
  const reqId = ++lyricsRequestId;

  amLyricsContainer.innerHTML = `
    <div class="am-lyrics-loader">
      <div class="vice-spinner"><div class="inner-vi">VI</div></div>
      <p>Sincronizando letra en vivo de <strong>${escapeHtml(title)}</strong>...</p>
    </div>
  `;
  if (amLyricsBadge) {
    amLyricsBadge.innerText = 'BUSCANDO...';
    amLyricsBadge.className = 'am-lyrics-badge';
  }

  const lyricsData = await fetchLyricsDataFast(artist, title, duration);
  if (reqId !== lyricsRequestId) return; // Evita pisar letras de la canción actual con una respuesta atrasada
  appleMusicState.lyricsMetaDur = Number(lyricsData?.duration) || 0;
  renderLyrics(lyricsData, title, artist);
}

function renderLyrics(data, title, artist) {
  if (!amLyricsContainer) return;
  amLyricsContainer.innerHTML = '';
  appleMusicState.lyrics = [];
  appleMusicState.activeLyricIndex = -1;

  if (!data || (!data.syncedLyrics && !data.plainLyrics)) {
    if (amLyricsBadge) {
      amLyricsBadge.innerText = 'INSTRUMENTAL';
      amLyricsBadge.className = 'am-lyrics-badge';
    }
    amLyricsContainer.innerHTML = `
      <div class="am-lyrics-empty">
        <div style="font-size: 2.8rem; margin-bottom: 0.8rem; opacity: 0.6;">🎵</div>
        <p style="font-size: 1.15rem; font-weight: 700; color: #fff;">Letra no disponible aún</p>
        <p style="font-size: 0.85rem; color: var(--text-dim); margin-top: 0.4rem; max-width: 320px; line-height: 1.5;">
          Disfruta la melodía de <strong>${escapeHtml(title)}</strong> por <strong>${escapeHtml(artist)}</strong>.
        </p>
      </div>
    `;
    return;
  }

  if (data.syncedLyrics && data.syncedLyrics.trim().length > 0) {
    if (amLyricsBadge) {
      amLyricsBadge.innerText = 'SINCRONIZADA';
      amLyricsBadge.className = 'am-lyrics-badge live';
    }

    const parsed = parseLrc(data.syncedLyrics);
    if (parsed.length === 0) {
      renderPlainLyrics(data.plainLyrics || data.syncedLyrics);
      return;
    }

    const frag = document.createDocumentFragment();

    parsed.forEach((item, idx) => {
      const p = document.createElement('p');
      p.className = 'am-lyric-line';
      p.dataset.time = item.time;
      p.dataset.idx = idx;
      p.textContent = item.text;
      p.title = `Saltar al segundo ${formatTime(item.time)}`;

      frag.appendChild(p);
      appleMusicState.lyrics.push({
        time: item.time,
        text: item.text,
        el: p
      });
    });

    if (!amLyricsContainer._delegatedSeek) {
      amLyricsContainer._delegatedSeek = true;
      amLyricsContainer.addEventListener('click', (e) => {
        const lineEl = e.target.closest('.am-lyric-line[data-time]');
        if (!lineEl) return;
        const t = parseFloat(lineEl.dataset.time);
        if (Number.isFinite(t)) seekToTimestamp(t);
      });
    }

    amLyricsContainer.appendChild(frag);
    updateLyricsOffsetUi();

    const cur = getCurrentMediaTimeRaw();
    resetLyricsClockAnchor(cur);
    updateLyricsSync(cur);
    if (appleMusicState.isOpen && appleMusicState.activeTab === 'lyrics') {
      startLyricsSyncTicker();
    }
    return;
  }

  if (data.plainLyrics) {
    renderPlainLyrics(data.plainLyrics);
  }
}

function renderPlainLyrics(plainText) {
  if (!amLyricsContainer) return;
  if (amLyricsBadge) {
    amLyricsBadge.innerText = 'TEXTO COMPLETO';
    amLyricsBadge.className = 'am-lyrics-badge';
  }

  const lines = plainText.split('\n');
  const frag = document.createDocumentFragment();

  lines.forEach(line => {
    const p = document.createElement('p');
    p.className = 'am-lyric-line plain';
    p.innerText = line.trim() || ' ';
    frag.appendChild(p);
  });

  amLyricsContainer.appendChild(frag);
}

function updateLyricsSync(currentTime) {
  if (!appleMusicState.lyrics || appleMusicState.lyrics.length === 0) return;

  // Compensar intro SOLO cuando está confirmado que YouTube reproduce un video musical con intro/skit (evita atrasar audios oficiales/Topic)
  let introOffset = 0;
  if ((state.playbackSource === 'full' || state.playbackSource === 'full_yt') && ytPlayer && typeof ytPlayer.getDuration === 'function') {
    const vTitle = appleMusicState.lyricsTrackVideoTitle || state.currentTrack?.videoTitle || '';
    const isLikelyMusicVideo = /video oficial|official video|official music video|music video/i.test(vTitle)
      && !/audio|lyric|letra|topic|visualizer/i.test(vTitle);
    if (isLikelyMusicVideo) {
      const ytDur = ytPlayer.getDuration() || 0;
      const metaDur = appleMusicState.lyricsMetaDur || state.currentTrack?.duration || 0;
      const firstLine = appleMusicState.lyrics[0]?.time ?? 0;
      if (ytDur > 60 && metaDur > 60 && firstLine < 4) {
        const diff = ytDur - metaDur;
        if (diff >= 5 && diff <= 25) {
          introOffset = diff;
        }
      }
    }
  }

  let activeIdx = -1;
  const manualOffset = Number(appleMusicState.manualOffsetSec) || 0;
  const offsetTime = Math.max(0, currentTime - introOffset + manualOffset + 0.14);

  // Búsqueda binaria rápida (O(log n)) para cambiar de verso sin recorrer toda la lista cada frame
  const list = appleMusicState.lyrics;
  let lo = 0, hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (offsetTime >= list[mid].time) {
      activeIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (activeIdx !== appleMusicState.activeLyricIndex) {
    const prevIdx = appleMusicState.activeLyricIndex;
    if (prevIdx >= 0 && list[prevIdx]?.el) {
      list[prevIdx].el.classList.remove('active');
    }
    // Marcar líneas pasadas vs futuras solo en el rango modificado
    if (activeIdx > prevIdx) {
      for (let i = Math.max(0, prevIdx); i < activeIdx; i++) {
        list[i].el?.classList.add('past');
      }
    } else {
      for (let i = Math.max(0, activeIdx); i <= Math.min(list.length - 1, prevIdx); i++) {
        list[i].el?.classList.remove('past');
      }
    }

    appleMusicState.activeLyricIndex = activeIdx;

    if (activeIdx >= 0 && list[activeIdx]?.el) {
      const activeEl = list[activeIdx].el;
      activeEl.classList.remove('past');
      activeEl.classList.add('active');
      // Centrar exacto relativo al viewport interno de letras (independiente de offsetParent o padding)
      if (appleMusicState.isOpen && appleMusicState.activeTab === 'lyrics' && amLyricsContainer) {
        centerActiveLyricLine(activeEl, 'smooth');
      }
    }
  }
}

// ========================================================
// SISTEMA DE PLAYLIST PRIVADA & 3D COVERFLOW (APPLE STYLE)
// ========================================================

function toggleAuthMode() {
  state.authMode = state.authMode === 'login' ? 'register' : 'login';
  const modalTitle = document.querySelector('#loginModal .login-modal-title');
  const modalSubtitle = document.getElementById('loginModalSubtitle');
  const btnText = document.getElementById('loginBtnText');
  const toggleBtn = document.getElementById('btnToggleAuthMode');
  const alertEl = document.getElementById('loginAlert');
  const accessCodeGroup = document.getElementById('loginAccessCodeGroup');
  const accessCodeInput = document.getElementById('loginAccessCode');
  if (alertEl) alertEl.classList.add('hidden');

  if (state.authMode === 'register') {
    if (modalTitle) modalTitle.innerHTML = '✨ CREAR CUENTA VIP GRATIS ✨';
    if (modalSubtitle) modalSubtitle.textContent = 'Crea tu usuario para sincronizar tu Playlist 3D y disfrutar descargas a 320 kbps.';
    if (btnText) btnText.textContent = 'REGISTRARME GRATIS';
    if (toggleBtn) toggleBtn.innerHTML = '¿Ya tienes cuenta? <strong style="color: var(--vice-cyan);">Inicia sesión aquí</strong>';
    if (accessCodeGroup) accessCodeGroup.classList.remove('hidden');
    if (accessCodeInput) {
      accessCodeInput.required = true;
      accessCodeInput.value = '';
    }
  } else {
    if (modalTitle) modalTitle.innerHTML = '👑 ACCESO VIP VICE MUSIC 👑';
    if (modalSubtitle) modalSubtitle.textContent = 'Accede con tu cuenta VIP para descargar MP3 a 320 kbps y discografías completas.';
    if (btnText) btnText.textContent = 'INGRESAR AL SISTEMA';
    if (toggleBtn) toggleBtn.innerHTML = '¿No tienes cuenta? <strong style="color: var(--vice-cyan);">Regístrate gratis aquí</strong>';
    if (accessCodeGroup) accessCodeGroup.classList.add('hidden');
    if (accessCodeInput) {
      accessCodeInput.required = false;
      accessCodeInput.value = '';
    }
  }
}

function startPlaylistPlayback(startIndex, isShuffle = false) {
  if (!state.userPlaylist || state.userPlaylist.length === 0) {
    showToast('Tu Playlist 3D está vacía. Añade canciones primero.');
    showTopRightToast('Playlist Vacía', 'Añade canciones primero para reproducir', 'info');
    return;
  }
  const N = state.userPlaylist.length;
  state.isShuffle = isShuffle;

  const btnDockShuffle = document.getElementById('btnDockShuffle');
  const btnPlaylistShuffle = document.getElementById('btnPlaylistShuffle');
  if (btnDockShuffle) btnDockShuffle.classList.toggle('shuffle-active', isShuffle);
  if (btnPlaylistShuffle) btnPlaylistShuffle.classList.toggle('shuffle-active', isShuffle);

  if (isShuffle) {
    // Escoger canción aleatoria de inicio
    const randIdx = Math.floor(Math.random() * N);
    const chosenTrack = state.userPlaylist[randIdx];

    // Mezclar el resto sin repeticiones en el pool de la cola
    const remainder = state.userPlaylist.filter((_, idx) => idx !== randIdx);
    for (let i = remainder.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [remainder[i], remainder[j]] = [remainder[j], remainder[i]];
    }

    state.queue = remainder.map(t => ({
      id: t.id,
      artist: t.artist,
      title: t.title,
      cover: t.cover,
      album: t.album,
      duration: t.duration,
      preview: t.preview,
      videoId: t.videoId || t.video_id
    }));

    state.activeCoverflowIndex = randIdx;
    renderCoverflow();
    renderPlaylistTracklist();
    updateQueueBadge();
    renderQueueItems();

    playPlaylistTrack(chosenTrack);
  } else {
    // Modo Secuencial Circular:
    // Arranca en startIndex, avanza hacia abajo, y al llegar al final se devuelve a la de arriba (0)
    // hasta llegar a startIndex - 1 (todas las canciones suenan exactamente 1 vez sin repetirse)
    const chosenTrack = state.userPlaylist[startIndex];
    const newQueue = [];
    for (let step = 1; step < N; step++) {
      const idx = (startIndex + step) % N;
      const t = state.userPlaylist[idx];
      newQueue.push({
        id: t.id,
        artist: t.artist,
        title: t.title,
        cover: t.cover,
        album: t.album,
        duration: t.duration,
        preview: t.preview,
        videoId: t.videoId || t.video_id
      });
    }

    state.queue = newQueue;
    state.activeCoverflowIndex = startIndex;
    renderCoverflow();
    renderPlaylistTracklist();
    updateQueueBadge();
    renderQueueItems();

    playPlaylistTrack(chosenTrack);
  }
}

function toggleShuffleMode() {
  if (!state.userPlaylist || state.userPlaylist.length === 0) {
    showToast('Tu Playlist 3D está vacía. Añade canciones primero.');
    showTopRightToast('Playlist Vacía', 'Añade canciones primero para activar aleatorio', 'info');
    return;
  }
  const nextShuffle = !state.isShuffle;
  startPlaylistPlayback(state.activeCoverflowIndex || 0, nextShuffle);
}

function setupPlaylistControls() {
  setupDeleteConfirmHandlers();
  const btnCoverflowPrev = document.getElementById('btnCoverflowPrev');
  const btnCoverflowNext = document.getElementById('btnCoverflowNext');
  const btnDockPrev = document.getElementById('btnDockPrev');
  const btnDockPlay = document.getElementById('btnDockPlay');
  const btnDockNext = document.getElementById('btnDockNext');
  const btnDockShuffle = document.getElementById('btnDockShuffle');
  const btnDockRemove = document.getElementById('btnDockRemove');
  const btnDockMore = document.getElementById('btnDockMore');
  const dockTrackCenter = document.getElementById('dockTrackCenter');
  const btnToggleAuthMode = document.getElementById('btnToggleAuthMode');
  const btnPlaylistShuffle = document.getElementById('btnPlaylistShuffle');
  const btnPlaylistPlayAll = document.getElementById('btnPlaylistPlayAll');

  if (btnToggleAuthMode) {
    btnToggleAuthMode.addEventListener('click', toggleAuthMode);
  }

  if (btnDockShuffle) {
    btnDockShuffle.addEventListener('click', toggleShuffleMode);
  }
  if (btnPlaylistShuffle) {
    btnPlaylistShuffle.addEventListener('click', toggleShuffleMode);
  }

  if (btnPlaylistPlayAll) {
    btnPlaylistPlayAll.addEventListener('click', () => {
      startPlaylistPlayback(0, false);
    });
  }

  if (btnCoverflowPrev) {
    btnCoverflowPrev.addEventListener('click', () => {
      playPreviousTrack();
    });
  }

  if (btnCoverflowNext) {
    btnCoverflowNext.addEventListener('click', () => {
      playNextTrack();
    });
  }

  if (btnDockPrev) {
    btnDockPrev.addEventListener('click', () => {
      playPreviousTrack();
    });
  }

  if (btnDockNext) {
    btnDockNext.addEventListener('click', () => {
      playNextTrack();
    });
  }

  if (btnDockPlay) {
    btnDockPlay.addEventListener('click', () => {
      if (!state.userPlaylist || state.userPlaylist.length === 0) {
        showToast('Agrega canciones a tu Playlist 3D primero.');
        return;
      }
      const activeTrack = state.userPlaylist[state.activeCoverflowIndex];
      if (!activeTrack) return;

      if (state.isPlaying) {
        togglePlayPause();
      } else {
        if (!state.currentTrack || state.currentTrack.title !== activeTrack.title) {
          playPlaylistTrack(activeTrack);
        } else {
          togglePlayPause();
        }
      }
    });
  }

  if (dockTrackCenter) {
    dockTrackCenter.addEventListener('click', () => {
      if (!state.userPlaylist || state.userPlaylist.length === 0) return;
      const activeTrack = state.userPlaylist[state.activeCoverflowIndex];
      if (activeTrack) {
        playPlaylistTrack(activeTrack);
      }
    });
  }

  if (btnDockRemove) {
    btnDockRemove.addEventListener('click', () => {
      if (!state.userPlaylist || state.userPlaylist.length === 0) return;
      const activeTrack = state.userPlaylist[state.activeCoverflowIndex];
      if (activeTrack) {
        showDeleteConfirmModal(activeTrack);
      }
    });
  }

  if (btnDockMore) {
    btnDockMore.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!state.userPlaylist || state.userPlaylist.length === 0) return;
      const activeTrack = state.userPlaylist[state.activeCoverflowIndex];
      if (activeTrack) {
        state.contextTrack = activeTrack;
        openTrackContextMenu(activeTrack, btnDockMore);
      }
    });
  }

  window.addEventListener('keydown', (e) => {
    if (state.currentMode !== 'playlist') return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (e.key === 'ArrowLeft') {
      if (btnCoverflowPrev) btnCoverflowPrev.click();
    } else if (e.key === 'ArrowRight') {
      if (btnCoverflowNext) btnCoverflowNext.click();
    }
  });
}

function updateDockPlayState(isPlaying) {
  const dockIconPlay = document.getElementById('dockIconPlay');
  const dockIconPause = document.getElementById('dockIconPause');
  const dockWave = document.getElementById('dockWaveIndicator');

  if (dockIconPlay && dockIconPause) {
    if (isPlaying) {
      dockIconPlay.classList.add('hidden');
      dockIconPause.classList.remove('hidden');
    } else {
      dockIconPlay.classList.remove('hidden');
      dockIconPause.classList.add('hidden');
    }
  }

  if (dockWave) {
    if (isPlaying) {
      dockWave.classList.add('active');
    } else {
      dockWave.classList.remove('active');
    }
  }
}

function updatePlaylistBadge() {
  const badge = document.getElementById('playlistBadgeCount');
  if (badge) {
    const count = (state.userPlaylist || []).length;
    badge.textContent = count;
    badge.style.display = count > 0 ? 'inline-flex' : 'none';
  }
}

async function loadUserPlaylist() {
  const user = getAuthUser();
  const ownerTitle = document.getElementById('playlistOwnerTitle');
  const ownerSub = document.getElementById('playlistOwnerSub');

  if (!user) {
    if (ownerTitle) ownerTitle.textContent = 'MI PLAYLIST 3D';
    if (ownerSub) ownerSub.textContent = 'Inicia sesión con tu cuenta VIP para acceder y guardar tus canciones.';
    state.userPlaylist = [];
    updatePlaylistBadge();
    renderCoverflow();
    renderPlaylistTracklist();
    return;
  }

  const username = user.user;
  if (ownerTitle) {
    ownerTitle.textContent = `PLAYLIST 3D DE ${username.toUpperCase()}`;
  }
  if (ownerSub) {
    ownerSub.textContent = `Colección sincronizada de ${username}. Desliza en 3D para reproducir.`;
  }

  // 1. Obtener canciones y mapa de eliminaciones con timestamp en este navegador
  const savedUserKey = `vice_playlist_${username}`;
  const deletedTsKey = `vice_deleted_ts_${username}`;
  let localTracks = [];
  let localDelMap = {};
  try {
    const saved = localStorage.getItem(savedUserKey);
    if (saved) localTracks = JSON.parse(saved);
    if (!Array.isArray(localTracks)) localTracks = [];
  } catch (_) {}
  try {
    const delTsRaw = localStorage.getItem(deletedTsKey);
    if (delTsRaw) localDelMap = JSON.parse(delTsRaw) || {};
  } catch (_) {
    localDelMap = {};
  }

  function getSongKey(t) {
    if (!t) return '';
    return (t.title || '').toLowerCase().replace(/\s*[\(\[].*?[\)\]]/gi, '').trim();
  }

  // 2. Consultar servidor sin caché (incluye deletedMap del servidor)
  let serverLoaded = false;
  let serverTracks = [];
  let serverDelMap = {};
  try {
    const res = await fetch(`/api/playlist?user=${encodeURIComponent(username)}&_t=${Date.now()}`, {
      cache: 'no-store'
    });
    if (res.ok) {
      const data = await res.json();
      const list = (data && data.success && (data.tracks || data.playlist)) ? (data.tracks || data.playlist) : null;
      if (Array.isArray(list)) {
        serverTracks = list;
        serverDelMap = (data && data.deletedMap) ? data.deletedMap : {};
        serverLoaded = true;
      }
    }
  } catch (err) {
    console.warn('No se pudo contactar al servidor para playlist (modo offline):', err);
  }

  // 3. SINCRONIZACIÓN REAL ENTRE DISPOSITIVOS (PC <-> CELULAR):
  // Prioriza el orden y catálogo del servidor, respeta eliminaciones recientes y conserva adiciones nuevas locales.
  const mergedMap = new Map();
  const tracksToUpload = [];
  const deletionsToSync = [];

  if (serverLoaded) {
    // A) Incorporar primero las pistas del servidor en su orden oficial
    for (const t of serverTracks) {
      const k = getSongKey(t);
      if (!k) continue;
      const srvTs = Number(t.updatedAt) || 0;
      const locDelTs = Number(localDelMap[k]) || 0;
      if (locDelTs > 0 && locDelTs > srvTs) {
        // Este dispositivo eliminó la canción DESPUÉS de su última actualización en servidor
        deletionsToSync.push(t);
        continue;
      }
      if (locDelTs > 0) {
        delete localDelMap[k]; // Limpiar tombstone obsoleto cuando PC/servidor la volvió a añadir
      }
      mergedMap.set(k, { ...t });
    }

    // B) Incorporar pistas locales que aún no estén en el servidor (solo si no fueron borradas en el servidor después)
    for (const t of localTracks) {
      const k = getSongKey(t);
      if (!k) continue;
      if (mergedMap.has(k)) {
        const srv = mergedMap.get(k);
        mergedMap.set(k, {
          ...t,
          ...srv,
          cover: (srv.cover && !srv.cover.includes('b4bb0e181bbcaae7')) ? srv.cover : t.cover,
          videoId: (srv.title === 'No Te Hagas' && t.videoId === 'v6ymqJGcAtI' && srv.videoId) ? srv.videoId : (srv.videoId || srv.video_id || t.videoId || t.video_id),
          video_id: (srv.title === 'No Te Hagas' && t.video_id === 'v6ymqJGcAtI' && (srv.videoId || srv.video_id)) ? (srv.videoId || srv.video_id) : (srv.videoId || srv.video_id || t.videoId || t.video_id),
          duration: (srv.duration && srv.duration > 30 && (!t.duration || t.duration <= 30 || (srv.title === 'No Te Hagas' && t.duration === 244))) ? srv.duration : ((t.duration && t.duration > 0) ? t.duration : (srv.duration || 0))
        });
        continue;
      }
      const srvDelTs = Number(serverDelMap[k]) || 0;
      const locTs = Number(t.updatedAt) || 0;
      if (srvDelTs > 0 && srvDelTs >= locTs) {
        // Fue borrada desde otro dispositivo (PC o Celular): reflejar eliminación aquí también
        continue;
      }
      const locDelTs = Number(localDelMap[k]) || 0;
      if (locDelTs > locTs) continue;
      mergedMap.set(k, { ...t });
      tracksToUpload.push({ ...t });
    }
  } else {
    for (const t of localTracks) {
      const k = getSongKey(t);
      if (!k) continue;
      const locDelTs = Number(localDelMap[k]) || 0;
      if (locDelTs > (Number(t.updatedAt) || 0)) continue;
      mergedMap.set(k, { ...t });
    }
  }

  const finalPlaylist = Array.from(mergedMap.values());
  state.userPlaylist = finalPlaylist;
  try {
    localStorage.setItem(savedUserKey, JSON.stringify(finalPlaylist));
    localStorage.setItem(deletedTsKey, JSON.stringify(localDelMap));
  } catch (_) {}

  if (serverLoaded && tracksToUpload.length > 0) {
    fetch('/api/playlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: username, tracks: tracksToUpload, position: 'start' })
    }).catch(() => {});
  }
  if (serverLoaded && deletionsToSync.length > 0) {
    deletionsToSync.forEach(dt => {
      fetch('/api/playlist', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user: username, id: dt.id, title: dt.title, artist: dt.artist })
      }).catch(() => {});
    });
  }

  updatePlaylistBadge();

  if (state.activeCoverflowIndex >= state.userPlaylist.length) {
    state.activeCoverflowIndex = Math.max(0, state.userPlaylist.length - 1);
  }

  // Registrar todos los videoId de la playlist en caché en memoria para reproducción <50ms en toda la web
  (state.userPlaylist || []).forEach(t => {
    const vid = t.videoId || t.video_id;
    if (vid && t.title) {
      const mk = `${normalizeStr(t.artist || '')}:::${normalizeStr(t.title)}`;
      videoIdMemoryCache.set(mk, { videoId: vid, alternatives: [] });
    }
  });
  if (ytReady && ytPlayer && typeof ytPlayer.cueVideoById === 'function' && !state.currentTrack && !state.isPlaying && state.userPlaylist[0]) {
    const firstVid = state.userPlaylist[0].videoId || state.userPlaylist[0].video_id;
    if (firstVid) {
      try { ytPlayer.cueVideoById(firstVid); } catch (_) {}
    }
  }

  renderCoverflow();
  renderPlaylistTracklist();
  enrichPlaylistCreditsInBackground(state.userPlaylist);
  enrichPlaylistAlbumMetaInBackground(state.userPlaylist);
  prewarmTrackVideoIds(state.userPlaylist);
}

function renderCoverflow() {
  const stage = document.getElementById('coverflowStage');
  const subtitleText = document.getElementById('activeSubtitleText');
  const dockCover = document.getElementById('dockCover');
  const dockTitle = document.getElementById('dockTitle');
  const dockArtist = document.getElementById('dockArtist');

  if (!stage) return;
  stage.innerHTML = '';

  const list = state.userPlaylist || [];
  if (list.length === 0) {
    stage.innerHTML = `
      <div class="coverflow-empty-msg" style="text-align:center; padding: 40px; color: #a19bb8;">
        <div style="font-size: 3.5rem; margin-bottom: 12px;">💿</div>
        <p style="font-weight: 700; color: #fff; font-size: 1.2rem;">Tu Playlist 3D está vacía</p>
        <p style="font-size: 0.95rem; color: #a19bb8; margin-top: 8px;">
          Haz clic en los 3 puntos (···) en cualquier canción para añadirla aquí a tu colección.
        </p>
      </div>
    `;
    if (subtitleText) subtitleText.innerHTML = '<span style="opacity: 0.7;">Explora música y añade temas a tu playlist 3D.</span>';
    if (dockCover) dockCover.src = 'https://via.placeholder.com/80/1a0933/ff2a85?text=VI';
    if (dockTitle) dockTitle.textContent = 'Playlist vacía';
    if (dockArtist) dockArtist.textContent = 'Vice Music';
    return;
  }

  const activeIdx = Math.max(0, Math.min(state.activeCoverflowIndex, list.length - 1));
  state.activeCoverflowIndex = activeIdx;
  const activeTrack = list[activeIdx];

  if (subtitleText && activeTrack) {
    subtitleText.innerHTML = `
      <div class="active-subtitle-title">${escapeHtml(activeTrack.title)}</div>
      <div>
        <span class="active-subtitle-artist">${escapeHtml(activeTrack.artist)}</span>
        <span class="active-subtitle-album">• ${escapeHtml(activeTrack.album || 'Álbum Oficial')}</span>
      </div>
    `;
  }

  if (dockCover && activeTrack) {
    dockCover.src = activeTrack.cover || 'https://via.placeholder.com/80/1a0933/ff2a85?text=VI';
  }
  if (dockTitle && activeTrack) {
    dockTitle.textContent = activeTrack.title;
  }
  if (dockArtist && activeTrack) {
    dockArtist.textContent = activeTrack.artist;
  }

  list.forEach((track, idx) => {
    const card = document.createElement('div');
    card.className = 'coverflow-card';

    const offset = idx - activeIdx;
    if (offset === 0) {
      card.classList.add('active');
    } else if (offset === -1) {
      card.classList.add('left-1');
    } else if (offset === -2) {
      card.classList.add('left-2');
    } else if (offset < -2) {
      card.classList.add('left-hidden');
    } else if (offset === 1) {
      card.classList.add('right-1');
    } else if (offset === 2) {
      card.classList.add('right-2');
    } else if (offset > 2) {
      card.classList.add('right-hidden');
    }

    card.innerHTML = `
      <img src="${escapeHtml(track.cover || 'https://via.placeholder.com/320/1a0933/ff2a85?text=VI')}" alt="${escapeHtml(track.title)}" loading="lazy">
      ${offset === 0 ? '<video class="coverflow-motion-video hidden" autoplay loop muted playsinline></video>' : ''}
      <div class="card-hover-overlay">
        <div class="card-play-circle">▶</div>
      </div>
    `;

    if (offset === 0) {
      const cfVid = card.querySelector('.coverflow-motion-video');
      if (cfVid) {
        fetchMotionArtworkCached(track.artist, track.album || track.title, track.title).then(m => {
          if (m.hasMotion && m.videoUrl && state.activeCoverflowIndex === idx && card.isConnected) {
            attachMotionStreamToVideo(cfVid, m.videoUrl, 'coverflowActive', true);
          }
        });
      }
    }

    card.addEventListener('click', () => {
      if (idx === state.activeCoverflowIndex) {
        startPlaylistPlayback(idx, state.isShuffle);
      } else {
        state.activeCoverflowIndex = idx;
        renderCoverflow();
        renderPlaylistTracklist();
      }
    });

    stage.appendChild(card);
  });
}

function renderPlaylistTracklist() {
  const container = document.getElementById('playlistTracklist');
  const countEl = document.getElementById('playlistTotalCount');
  if (!container) return;

  const list = state.userPlaylist || [];
  if (countEl) countEl.textContent = list.length;

  if (list.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 40px; color: #a19bb8;">
        <p>No tienes canciones en tu lista todavía.</p>
      </div>
    `;
    return;
  }

  let html = '';
  list.forEach((t, i) => {
    const isActive = i === state.activeCoverflowIndex;
    const durationMin = (t.duration && t.duration > 0) ? formatTime(t.duration) : '--:--';
    const trackKey = getTrackKey(t);
    const isSelected = state.selectedTracks.has(trackKey);
    html += `
      <div class="playlist-row ${isActive ? 'active-row' : ''} ${isSelected ? 'is-selected' : ''}" data-index="${i}">
        <div class="pl-col-idx">
          <label class="custom-track-checkbox row-track-checkbox" title="Seleccionar canción">
            <input type="checkbox" class="track-select-cb" data-track-key="${trackKey}" ${isSelected ? 'checked' : ''}>
            <span class="cb-checkmark"></span>
          </label>
          <span>${i + 1}</span>
        </div>
        <div class="pl-col-cover">
          <img src="${escapeHtml(t.cover || 'https://via.placeholder.com/52/1a0933/ff2a85?text=VI')}" alt="${escapeHtml(t.title)}" loading="lazy">
        </div>
        <div class="pl-col-meta">
          <span class="pl-title">${escapeHtml(t.title)}</span>
          <span class="pl-artist pl-track-artist">${formatArtistPills(getDisplayArtist(t))}</span>
        </div>
        <div class="pl-col-album${(getCachedTrackAlbumMeta(t)?.nbTracks > 1 && getCachedTrackAlbumMeta(t)?.id) ? ' album-clickable' : ''}" data-artist="${escapeHtml(t.artist)}" data-album="${escapeHtml(t.album || 'Single')}"${(getCachedTrackAlbumMeta(t)?.nbTracks > 1 && getCachedTrackAlbumMeta(t)?.id) ? ' title="Ver álbum completo"' : ''}>${escapeHtml(t.album || 'Single')}</div>
        <div class="pl-col-duration">${durationMin}</div>
        <div class="pl-col-actions">
          <button class="pl-act-btn btn-pl-play" title="Reproducir canción completa" data-index="${i}">▶</button>
          <button class="pl-act-btn btn-pl-more btn-track-more" title="Más opciones (Añadir a la cola, descargar, etc.)" data-index="${i}">
            <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16">
              <circle cx="5" cy="12" r="2.2"></circle>
              <circle cx="12" cy="12" r="2.2"></circle>
              <circle cx="19" cy="12" r="2.2"></circle>
            </svg>
          </button>
          <button class="pl-act-btn btn-pl-dl" title="Descargar MP3 320 kbps oficial" data-index="${i}">⬇</button>
          <button class="pl-act-btn btn-pl-del" title="Eliminar de mi playlist" data-index="${i}">✕</button>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;

  // Listeners para checkboxes de multi-selección en la playlist
  container.querySelectorAll('.track-select-cb').forEach(cb => {
    cb.addEventListener('click', e => e.stopPropagation());
    cb.addEventListener('change', e => {
      e.stopPropagation();
      const row = cb.closest('.playlist-row');
      const idx = parseInt(row.getAttribute('data-index'), 10);
      const track = list[idx];
      if (track) toggleTrackSelection(track, cb.checked, row);
    });
  });

  // Clic en Artista en la tabla de playlist
  container.querySelectorAll('.artist-clickable').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const artist = el.getAttribute('data-artist');
      if (artist) openArtistProfile(artist);
    });
  });

  // Clic en Álbum en la tabla de playlist -> solo si es álbum con más de 1 canción
  container.querySelectorAll('.pl-col-album').forEach(el => {
    el.addEventListener('click', (e) => {
      if (!el.classList.contains('album-clickable')) return;
      e.stopPropagation();
      const idx = parseInt(el.closest('.playlist-row')?.getAttribute('data-index') || '-1', 10);
      const rowTrack = (!isNaN(idx) && state.userPlaylist && state.userPlaylist[idx]) ? state.userPlaylist[idx] : null;
      const album = el.getAttribute('data-album');
      const artist = el.getAttribute('data-artist');
      openAlbumForTrack(rowTrack || { album, artist, title: '' });
    });
  });

  container.querySelectorAll('.btn-pl-play').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.getAttribute('data-index'), 10);
      if (!isNaN(idx)) startPlaylistPlayback(idx, false);
    });
  });

  container.querySelectorAll('.btn-pl-more').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.getAttribute('data-index'), 10);
      const track = state.userPlaylist[idx];
      if (track) {
        openTrackContextMenu({
          title: track.title,
          artist: track.artist,
          cover: track.cover,
          album: track.album,
          albumId: track.album_id || track.albumId || null,
          duration: track.duration,
          preview: track.preview || '',
          audioUrl: track.preview || '',
          videoId: track.video_id || track.videoId || ''
        }, btn);
      }
    });
  });

  container.querySelectorAll('.btn-pl-dl').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.getAttribute('data-index'), 10);
      const track = state.userPlaylist[idx];
      if (track) {
        confirmDownloadSong(track);
      }
    });
  });

  container.querySelectorAll('.btn-pl-del').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.getAttribute('data-index'), 10);
      const track = state.userPlaylist[idx];
      if (track) showDeleteConfirmModal(track);
    });
  });

  container.querySelectorAll('.playlist-row').forEach(row => {
    row.addEventListener('click', (e) => {
      // Ignorar si se hizo clic en botones de acción o enlaces
      if (e.target.closest('.pl-col-actions') || e.target.closest('.artist-clickable') || e.target.closest('.album-clickable')) {
        return;
      }
      const idx = parseInt(row.getAttribute('data-index'), 10);
      if (!isNaN(idx)) {
        startPlaylistPlayback(idx, false);
      }
    });
  });
}

function playPlaylistTrack(track) {
  if (!track) return;
  state.currentTrack = track;
  state.currentMode = 'playlist';

  // Sincronizar activeCoverflowIndex con la canción que suena
  const tIdx = (state.userPlaylist || []).findIndex(t => 
    (t.id && track.id && t.id === track.id) ||
    (t.title && track.title && t.title.trim().toLowerCase() === track.title.trim().toLowerCase())
  );
  if (tIdx !== -1) {
    state.activeCoverflowIndex = tIdx;
  }

  // Si aleatorio está activo, registrarla para que NUNCA se repita en este ciclo
  if (state.isShuffle) {
    if (!Array.isArray(state.playedShuffleIds)) state.playedShuffleIds = [];
    const idKey = track.id || track.title;
    if (!state.playedShuffleIds.includes(idKey)) {
      state.playedShuffleIds.push(idKey);
    }
  }

  updateDockPlayState(true);
  renderCoverflow();
  renderPlaylistTracklist();

  // En la playlist SIEMPRE reproducir la canción 100% completa oficial
  playFullSong(track.artist, track.title, track.cover, track.album, track.duration, track.preview, track.videoId || track.video_id);
}

async function addToUserPlaylist(track) {
  if (!track || !track.title) {
    showToast('❌ No hay canción seleccionada para añadir.');
    return;
  }

  const user = getAuthUser();
  if (!user) {
    openLoginModal('Inicia sesión con tu cuenta VIP para guardar canciones en tu Playlist.', () => {
      addToUserPlaylist(track);
    });
    showToast('🔒 Inicia sesión para guardar canciones en tu playlist.');
    return;
  }
  const username = user.user;

  const exists = (state.userPlaylist || []).some(t => 
    t.title.toLowerCase().trim() === track.title.toLowerCase().trim() && 
    t.artist.toLowerCase().trim() === track.artist.toLowerCase().trim()
  );
  if (exists) {
    showToast(`⚠️ "${track.title}" ya está en tu playlist.`);
    showTopRightToast('Ya está en tu Playlist', track.title, 'info');
    return;
  }

  const nowTs = Date.now();
  const playlistItem = {
    title: track.title,
    artist: track.artist || 'Artista Desconocido',
    cover: track.cover || (state.currentAlbum && state.currentAlbum.coverXl) || 'https://via.placeholder.com/300/1a0933/ff2a85?text=VI',
    preview: track.audioUrl || track.preview || '',
    album: track.album || (state.currentAlbum && state.currentAlbum.title) || 'Vice Music Single',
    duration: track.duration || 0,
    video_id: track.videoId || '',
    updatedAt: nowTs
  };

  // Remover tombstone previo (con timestamp) para que la adición sincronice en PC y móvil
  const songKey = (track.title || '').toLowerCase().replace(/\s*[\(\[].*?[\)\]]/gi, '').trim();
  try {
    const deletedTsKey = `vice_deleted_ts_${username}`;
    const delMap = JSON.parse(localStorage.getItem(deletedTsKey) || '{}') || {};
    if (songKey && delMap[songKey]) {
      delete delMap[songKey];
      localStorage.setItem(deletedTsKey, JSON.stringify(delMap));
    }
  } catch (_) {}

  try {
    const res = await fetch('/api/playlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: username, track: playlistItem })
    });
    const data = await res.json();
    if (data && data.success && Array.isArray(data.tracks)) {
      state.userPlaylist = data.tracks;
    } else {
      state.userPlaylist.unshift(playlistItem);
    }
  } catch (err) {
    state.userPlaylist.unshift(playlistItem);
  }

  try {
    localStorage.setItem(`vice_playlist_${username}`, JSON.stringify(state.userPlaylist));
  } catch (e) {}

  state.activeCoverflowIndex = 0;
  updatePlaylistBadge();
  renderCoverflow();
  renderPlaylistTracklist();
  showToast(`💖 ¡"${playlistItem.title}" añadida a tu Playlist 3D!`);
  showTopRightToast('Añadida a Mi Playlist 3D', playlistItem.title, 'heart');
}

async function removeFromUserPlaylist(trackOrId) {
  const user = getAuthUser();
  const username = user ? user.user : 'guest';

  let idToRemove = null;
  let titleToRemove = '';
  if (typeof trackOrId === 'object' && trackOrId !== null) {
    idToRemove = trackOrId.id;
    titleToRemove = trackOrId.title;
  } else {
    idToRemove = trackOrId;
  }

  const idx = state.userPlaylist.findIndex(t => (idToRemove && t.id === idToRemove) || (titleToRemove && t.title === titleToRemove));
  if (idx === -1) return;

  const removedTrack = state.userPlaylist[idx];
  state.userPlaylist.splice(idx, 1);
  if (state.activeCoverflowIndex >= state.userPlaylist.length) {
    state.activeCoverflowIndex = Math.max(0, state.userPlaylist.length - 1);
  }

  // Registrar tombstone con timestamp en local y en servidor para sincronizar la eliminación en todos los dispositivos
  const delKey = (removedTrack.title || '').toLowerCase().replace(/\s*[\(\[].*?[\)\]]/gi, '').trim();
  try {
    const deletedTsKey = `vice_deleted_ts_${username}`;
    const delMap = JSON.parse(localStorage.getItem(deletedTsKey) || '{}') || {};
    if (delKey) delMap[delKey] = Date.now();
    localStorage.setItem(deletedTsKey, JSON.stringify(delMap));
  } catch (_) {}

  try {
    const res = await fetch('/api/playlist', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: username, id: removedTrack.id, title: removedTrack.title, artist: removedTrack.artist })
    });
    const data = await res.json();
    if (data && data.success && Array.isArray(data.tracks)) {
      state.userPlaylist = data.tracks;
    }
  } catch (err) {
    console.warn('Error eliminando del servidor:', err);
  }

  try {
    localStorage.setItem(`vice_playlist_${username}`, JSON.stringify(state.userPlaylist));
  } catch (e) {}

  updatePlaylistBadge();
  renderCoverflow();
  renderPlaylistTracklist();
  showToast(`🗑️ "${removedTrack.title}" eliminada de tu playlist.`);
  showTopRightToast('Canción Eliminada', removedTrack.title, 'delete');
}
