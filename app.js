/**
 * AI SquadX VIP – Viral Shorts Generator
 * State Machine: idle → loading → results | error
 */

'use strict';

// Local AI Clipper backend (start with start_backend.bat)
const BACKEND_URL = '/api/process';

const LOADING_MESSAGES = [
  'Connecting to AI engine...',
  'Fetching video metadata...',
  'Transcribing audio...',
  'Analyzing viral hooks...',
  'Scoring engagement moments...',
  'Identifying key highlights...',
  'Clipping best segments...',
  'Formatting to 9:16 vertical...',
  'Rendering your shorts...',
  'Almost there...',
];

const STEPS = [
  { id: 'step-1', label: 'Fetching video metadata', progress: 25 },
  { id: 'step-2', label: 'Analyzing viral hooks', progress: 50 },
  { id: 'step-3', label: 'Clipping & formatting', progress: 75 },
  { id: 'step-4', label: 'Rendering shorts', progress: 95 },
];

// ─── DOM Refs ────────────────────────────────────────────────────────────────
const screens = {
  input: document.getElementById('screen-input'),
  loading: document.getElementById('screen-loading'),
  results: document.getElementById('screen-results'),
  error: document.getElementById('screen-error'),
};

const urlInput = document.getElementById('youtube-url-input');
const generateBtn = document.getElementById('generate-btn');
const loadingMsg = document.getElementById('loading-message');
const progressBar = document.getElementById('progress-bar');
const resultsGallery = document.getElementById('results-gallery');
const resultsCount = document.getElementById('results-count');
const newVideoBtn = document.getElementById('new-video-btn');
const retryBtn = document.getElementById('retry-btn');
const errorMessage = document.getElementById('error-message');

// ─── App State ───────────────────────────────────────────────────────────────
let loadingTimer = null;
let messageInterval = null;
let stepIndex = 0;
let msgIndex = 0;
let savedUrl = '';
let clipsCount = null;  // null = Default (backend decides)

// ─── Screen Manager ──────────────────────────────────────────────────────────
function showScreen(name) {
  Object.values(screens).forEach(s => s.classList.remove('active'));
  const target = screens[name];
  if (target) {
    target.classList.add('active');
  }
}

// ─── Loading Animations ───────────────────────────────────────────────────────
function startLoadingAnimation() {
  // Reset
  progressBar.style.width = '0%';
  stepIndex = 0;
  msgIndex = 0;
  STEPS.forEach(s => {
    const el = document.getElementById(s.id);
    el.classList.remove('active', 'done');
  });

  // Rotate messages
  loadingMsg.textContent = LOADING_MESSAGES[0];
  messageInterval = setInterval(() => {
    msgIndex = (msgIndex + 1) % LOADING_MESSAGES.length;
    loadingMsg.style.opacity = '0';
    setTimeout(() => {
      loadingMsg.textContent = LOADING_MESSAGES[msgIndex];
      loadingMsg.style.opacity = '1';
    }, 250);
  }, 2200);

  // Advance steps
  advanceStep();
}

function advanceStep() {
  if (stepIndex >= STEPS.length) return;
  const step = STEPS[stepIndex];
  const stepEl = document.getElementById(step.id);

  // Mark previous as done
  if (stepIndex > 0) {
    const prevEl = document.getElementById(STEPS[stepIndex - 1].id);
    prevEl.classList.remove('active');
    prevEl.classList.add('done');
  }

  stepEl.classList.add('active');
  progressBar.style.width = step.progress + '%';

  stepIndex++;
  if (stepIndex < STEPS.length) {
    loadingTimer = setTimeout(advanceStep, 3500);
  }
}

function stopLoadingAnimation() {
  clearInterval(messageInterval);
  clearTimeout(loadingTimer);
  messageInterval = null;
  loadingTimer = null;
}

function completeAllSteps() {
  STEPS.forEach(s => {
    const el = document.getElementById(s.id);
    el.classList.remove('active');
    el.classList.add('done');
  });
  progressBar.style.width = '100%';
}

// ─── Backend Call (streaming NDJSON) ───────────────────────────────────────────
async function callBackend(youtubeUrl, { onTotal, onClip }) {
  const modeEl = document.querySelector('input[name="crop-mode"]:checked');
  const mode = modeEl ? modeEl.value : 'fill';
  const payload = { youtubeUrl, mode };
  if (clipsCount !== null) payload.clips = clipsCount;  // omit = backend default

  let response;
  try {
    response = await fetch(BACKEND_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error(
      'Cannot reach the local backend. Make sure start_backend.bat is running on port 5000.'
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop(); // keep any incomplete trailing chunk

    for (const line of lines) {
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }

      if (msg.error) throw new Error(msg.error);
      if (msg.total !== undefined) await onTotal(msg.total);
      if (msg.clip !== undefined) await onClip(msg.clip, msg.index);
      // msg.warning is silently ignored (non-fatal)
    }
  }
}

// ─── Gallery Rendering ────────────────────────────────────────────────────────
function renderGallery(videoUrls) {
  resultsGallery.innerHTML = '';
  resultsCount.textContent = videoUrls.length;

  videoUrls.forEach((url, i) => {
    const card = createVideoCard(url, i + 1);
    resultsGallery.appendChild(card);
  });
}

function createVideoCard(url, index) {
  const card = document.createElement('article');
  card.className = 'video-card';
  card.style.animationDelay = `${(index - 1) * 0.08}s`;
  card.setAttribute('role', 'listitem');

  const videoWrapper = document.createElement('div');
  videoWrapper.className = 'video-wrapper';

  const video = document.createElement('video');
  video.src = url;
  video.controls = true;
  video.setAttribute('preload', 'metadata');
  video.setAttribute('playsinline', '');
  video.setAttribute('aria-label', `Generated Short #${index}`);

  videoWrapper.appendChild(video);

  const footer = document.createElement('div');
  footer.className = 'video-card-footer';

  const label = document.createElement('p');
  label.className = 'video-card-label';
  label.textContent = `Short #${index}`;

  const downloadBtn = document.createElement('button');
  downloadBtn.className = 'btn-download';
  downloadBtn.setAttribute('aria-label', `Download Short #${index}`);
  downloadBtn.innerHTML = `
    <svg class="dl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/>
      <polyline points="7 10 12 15 17 10"/>
      <line x1="12" y1="15" x2="12" y2="3"/>
    </svg>
    <span class="dl-label">Download</span>`;

  downloadBtn.addEventListener('click', async () => {
    if (downloadBtn.disabled) return;
    downloadBtn.disabled = true;
    downloadBtn.querySelector('.dl-label').textContent = 'Downloading…';
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `viral-short-${index}.mp4`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    } catch (err) {
      console.error('Download failed:', err);
      alert('Download failed. Please try right-clicking the video and saving it.');
    }
    downloadBtn.disabled = false;
    downloadBtn.querySelector('.dl-label').textContent = 'Download';
  });

  footer.appendChild(label);
  footer.appendChild(downloadBtn);

  card.appendChild(videoWrapper);
  card.appendChild(footer);

  return card;
}

// ─── Placeholder card (shown while clip is encoding) ──────────────────────────
function createPlaceholderCard(index) {
  const card = document.createElement('article');
  card.className = 'video-card video-card-placeholder';
  card.dataset.cardIndex = index;
  card.setAttribute('role', 'listitem');
  card.style.animationDelay = `${index * 0.07}s`;

  const wrapper = document.createElement('div');
  wrapper.className = 'video-wrapper';
  wrapper.innerHTML = `
    <div class="placeholder-inner">
      <div class="placeholder-spinner"></div>
      <span class="placeholder-label">PROCESSING...</span>
    </div>`;

  const footer = document.createElement('div');
  footer.className = 'video-card-footer';
  footer.innerHTML = `
    <p class="video-card-label" style="opacity:0.35">Short #${index + 1}</p>
    <div class="btn-download-ghost"></div>`;

  card.appendChild(wrapper);
  card.appendChild(footer);
  return card;
}

// ─── Validation ───────────────────────────────────────────────────────────────
function isValidYouTubeUrl(url) {
  try {
    const u = new URL(url.trim());
    return (
      (u.hostname === 'www.youtube.com' || u.hostname === 'youtube.com') && u.searchParams.has('v') ||
      u.hostname === 'youtu.be' && u.pathname.length > 1 ||
      u.hostname === 'www.youtube.com' && u.pathname.startsWith('/shorts/')
    );
  } catch {
    return false;
  }
}

// ─── Results badge ─────────────────────────────────────────────────────────────
function showResultsBadge(visible) {
  const badge = document.getElementById('results-loading-badge');
  if (badge) badge.style.display = visible ? 'flex' : 'none';
}

// ─── Main Generate Flow ───────────────────────────────────────────────────────────
async function handleGenerate() {
  const rawUrl = urlInput.value.trim();

  if (!rawUrl) { shakeInput(); return; }

  if (!isValidYouTubeUrl(rawUrl)) {
    shakeInput();
    showInputError('Please enter a valid YouTube URL.');
    return;
  }

  clearInputError();
  savedUrl = rawUrl;
  urlInput.disabled = true;
  generateBtn.disabled = true;

  showScreen('loading');
  startLoadingAnimation();

  let firstClip = true;
  let totalClips = 0;
  let receivedClips = 0;

  try {
    await callBackend(rawUrl, {
      async onTotal(n) {
        totalClips = n;
        // Immediately show the results screen with N placeholder cards
        stopLoadingAnimation();
        completeAllSteps();
        await delay(300);
        resultsGallery.innerHTML = '';
        resultsCount.textContent = '0';
        showScreen('results');
        showResultsBadge(true);
        for (let i = 0; i < n; i++) {
          resultsGallery.appendChild(createPlaceholderCard(i));
        }
      },
      async onClip(url, index) {
        receivedClips++;
        // Swap the matching placeholder for the real video card
        const placeholder = resultsGallery.querySelector(`[data-card-index="${index}"]`);
        const realCard = createVideoCard(url, index + 1);
        realCard.style.animationDuration = '0.3s'; // snap in quickly when swapping
        if (placeholder) {
          resultsGallery.replaceChild(realCard, placeholder);
        } else {
          resultsGallery.appendChild(realCard);
        }
        resultsCount.textContent = receivedClips;
        if (receivedClips >= totalClips) showResultsBadge(false);
      },
    });

    if (totalClips === 0) {
      throw new Error('No shorts were generated. Please try a different video.');
    }
    showResultsBadge(false);

  } catch (err) {
    stopLoadingAnimation();
    console.error('[ClipperApp] Error:', err);
    errorMessage.textContent = err.message || 'An unexpected error occurred.';
    showScreen('error');
  }
}

// ─── Input helpers ────────────────────────────────────────────────────────────
function shakeInput() {
  const wrapper = urlInput.closest('.input-wrapper');
  wrapper.style.animation = 'none';
  wrapper.offsetHeight; // force reflow
  wrapper.style.animation = 'shake 0.4s ease';
  wrapper.addEventListener('animationend', () => {
    wrapper.style.animation = '';
  }, { once: true });
}

function showInputError(msg) {
  let errEl = document.getElementById('input-error');
  if (!errEl) {
    errEl = document.createElement('p');
    errEl.id = 'input-error';
    errEl.style.cssText = 'font-size:0.8rem;color:#F87171;margin-top:-0.25rem;padding-left:0.25rem;';
    urlInput.closest('.input-card').insertBefore(errEl, document.querySelector('.btn-generate'));
  }
  errEl.textContent = msg;
}

function clearInputError() {
  const errEl = document.getElementById('input-error');
  if (errEl) errEl.remove();
}

// ─── Utility ──────────────────────────────────────────────────────────────────
function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ─── Reset to Input Screen ────────────────────────────────────────────────────
function resetToInput() {
  urlInput.disabled = false;
  generateBtn.disabled = false;
  urlInput.value = '';
  clearInputError();
  showScreen('input');
  urlInput.focus();
}

// ─── Shake Keyframe (injected via JS for portability) ────────────────────────
(function injectShakeKeyframe() {
  const style = document.createElement('style');
  style.textContent = `
    @keyframes shake {
      0%,100% { transform: translateX(0); }
      20%      { transform: translateX(-6px); }
      40%      { transform: translateX(6px); }
      60%      { transform: translateX(-4px); }
      80%      { transform: translateX(4px); }
    }
  `;
  document.head.appendChild(style);
})();

// ─── Event Listeners ──────────────────────────────────────────────────────────
generateBtn.addEventListener('click', handleGenerate);

urlInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') handleGenerate();
});

newVideoBtn.addEventListener('click', resetToInput);
retryBtn.addEventListener('click', resetToInput);

// Auto-focus input on load
window.addEventListener('DOMContentLoaded', () => {
  urlInput.focus();
});

// ─── Clip Count Stepper ───────────────────────────────────────────────────────
const clipsDisplay = document.getElementById('clips-display');
const clipsDecBtn = document.getElementById('clips-dec');
const clipsIncBtn = document.getElementById('clips-inc');

function updateClipsDisplay() {
  clipsDisplay.classList.remove('count-pop');
  void clipsDisplay.offsetWidth; // force reflow for re-trigger
  clipsDisplay.classList.add('count-pop');

  if (clipsCount === null) {
    clipsDisplay.textContent = 'Default';
    clipsDisplay.classList.add('clips-default');
  } else {
    clipsDisplay.textContent = clipsCount;
    clipsDisplay.classList.remove('clips-default');
  }
}

clipsDecBtn.addEventListener('click', () => {
  if (clipsCount === null) {
    clipsCount = 4;          // Default → 4 (one step below implied 5)
  } else if (clipsCount <= 1) {
    clipsCount = null;       // back to Default
  } else {
    clipsCount--;
  }
  updateClipsDisplay();
});

clipsIncBtn.addEventListener('click', () => {
  if (clipsCount === null) {
    clipsCount = 6;          // Default → 6 (one step above implied 5)
  } else {
    clipsCount = Math.min(10, clipsCount + 1);
  }
  updateClipsDisplay();
});
