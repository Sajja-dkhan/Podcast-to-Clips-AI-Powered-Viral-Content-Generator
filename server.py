#!/usr/bin/env python3
"""
AI SquadX VIP – Viral Shorts Backend
Analyzes YouTube videos, finds hook segments, cuts 9:16 clips.

Requirements: pip install flask flask-cors yt-dlp
System deps:  ffmpeg (must be in PATH)
"""

import json
import math
import os
import struct
import subprocess
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory, Response, stream_with_context
from flask_cors import CORS

# ── Config ────────────────────────────────────────────────────────────────────
PORT             = 5000
MAX_CLIPS        = 10      # max clips to generate per video
CLIP_DURATION    = 45      # seconds per short
MIN_GAP_SECONDS  = 60      # minimum spacing between clip start times
SAMPLE_RATE      = 8000    # Hz for audio energy extraction (low = fast)
ENERGY_WINDOW    = 5       # smoothing window in seconds

BASE_DIR      = Path(__file__).parent.resolve()
CLIPS_DIR     = BASE_DIR / "clips"
DOWNLOADS_DIR = BASE_DIR / "downloads"
CLIPS_DIR.mkdir(exist_ok=True)
DOWNLOADS_DIR.mkdir(exist_ok=True)

app = Flask(__name__)
CORS(app)


# ── Dependency check ──────────────────────────────────────────────────────────
def check_deps():
    missing = []
    for tool, flag in [("ffmpeg", "-version"), ("ffprobe", "-version"), ("yt-dlp", "--version")]:
        r = subprocess.run([tool, flag], capture_output=True)
        if r.returncode not in (0, 1):
            missing.append(tool)
    return missing


# ── Step 1: Download ──────────────────────────────────────────────────────────
def download_video(youtube_url: str) -> Path:
    uid = uuid.uuid4().hex[:10]
    template = str(DOWNLOADS_DIR / f"{uid}.%(ext)s")

    result = subprocess.run(
        [
            "yt-dlp",
            "-f", "bestvideo[ext=mp4][height<=1080]+bestaudio[ext=m4a]/best[ext=mp4]/best",
            "--merge-output-format", "mp4",
            "--no-playlist",
            "--no-part",
            "-o", template,
            youtube_url,
        ],
        capture_output=True,
    )

    if result.returncode != 0:
        stderr = result.stderr.decode(errors="replace")
        raise RuntimeError(f"Download failed:\n{stderr[-800:]}")

    matches = list(DOWNLOADS_DIR.glob(f"{uid}.*"))
    if not matches:
        raise RuntimeError("yt-dlp finished but produced no output file.")
    return matches[0]


# ── Step 2: Video info ────────────────────────────────────────────────────────
def get_video_info(video_path: Path):
    """Return (duration, width, height) via ffprobe JSON."""
    r = subprocess.run(
        ["ffprobe", "-v", "quiet", "-print_format", "json",
         "-show_format", "-show_streams", str(video_path)],
        capture_output=True,
    )
    data = json.loads(r.stdout)
    duration = float(data["format"]["duration"])
    width = height = 0
    for s in data.get("streams", []):
        if s.get("codec_type") == "video":
            width  = int(s["width"])
            height = int(s["height"])
            break
    return duration, width, height


# ── Step 3: Audio energy analysis ────────────────────────────────────────────
def extract_audio_energy(video_path: Path, duration: float):
    """
    Pipe raw mono 8kHz PCM from FFmpeg and compute per-second RMS energy.
    Returns list of (time_sec, rms) tuples.
    """
    proc = subprocess.Popen(
        [
            "ffmpeg", "-i", str(video_path),
            "-vn", "-ar", str(SAMPLE_RATE), "-ac", "1",
            "-f", "s16le", "pipe:1",
            "-loglevel", "quiet",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    raw, _ = proc.communicate()

    if not raw:
        # Fallback: uniform energy (clips will be evenly spaced)
        return [(t, 1.0) for t in range(int(duration))]

    n = len(raw) // 2
    samples = struct.unpack(f"<{n}h", raw)

    win   = SAMPLE_RATE * ENERGY_WINDOW  # samples per window
    step  = SAMPLE_RATE                  # 1-second increments
    result = []

    for i in range(0, n - win, step):
        chunk = samples[i : i + win : 8]   # subsample every 8th → speed
        if not chunk:
            continue
        rms = math.sqrt(sum(int(s) * int(s) for s in chunk) / len(chunk))
        result.append((i / SAMPLE_RATE, rms))

    return result


# ── Step 4: Find hook segments ────────────────────────────────────────────────
def find_segments(energies, duration: float, n_clips: int = MAX_CLIPS):
    """
    Greedy peak selection:
    1. Smooth the RMS curve.
    2. Repeatedly pick the highest-energy moment, then
       black out a MIN_GAP_SECONDS radius around it.
    Returns list of (start, end) in seconds.
    """
    if not energies:
        step = max(60.0, (duration - CLIP_DURATION) / max(n_clips, 1))
        return [(round(i * step + 10, 2), round(i * step + 10 + CLIP_DURATION, 2))
                for i in range(n_clips) if i * step + 10 + CLIP_DURATION <= duration]

    times = [e[0] for e in energies]
    vals  = [e[1] for e in energies]

    # Smooth
    w = min(10, max(3, len(vals) // 20))
    smoothed = []
    for i in range(len(vals)):
        lo, hi = max(0, i - w), min(len(vals), i + w + 1)
        smoothed.append(sum(vals[lo:hi]) / (hi - lo))

    # Greedy selection
    used   = [False] * len(smoothed)
    peaks  = []
    gap_idx = MIN_GAP_SECONDS  # since step ≈ 1 s, index ≈ seconds

    while len(peaks) < n_clips * 2:
        best_i = max(
            (i for i in range(len(smoothed)) if not used[i]),
            key=lambda i: smoothed[i],
            default=-1,
        )
        if best_i < 0:
            break
        peaks.append(times[best_i])
        lo = max(0, best_i - gap_idx)
        hi = min(len(used), best_i + gap_idx + 1)
        for j in range(lo, hi):
            used[j] = True

    peaks.sort()
    peaks = peaks[:n_clips]

    # If we have fewer peaks than requested, fill with evenly spaced ones
    if len(peaks) < n_clips:
        step = max(60.0, (duration - CLIP_DURATION) / max(n_clips, 1))
        t = 10.0
        while len(peaks) < n_clips and t + CLIP_DURATION <= duration:
            if all(abs(t - p) >= MIN_GAP_SECONDS for p in peaks):
                peaks.append(t)
            t += step
        peaks.sort()

    # Convert to (start, end)
    segments = []
    for pt in peaks:
        start = max(0.0, pt - CLIP_DURATION * 0.25)
        end   = start + CLIP_DURATION
        if end > duration:
            end   = duration
            start = max(0.0, end - CLIP_DURATION)
        segments.append((round(start, 2), round(end, 2)))

    return segments


# ── Step 5: Build 9:16 crop filter ───────────────────────────────────────────
def build_vf(width: int, height: int) -> str:
    """Return an FFmpeg -vf string that center-crops to 9:16 at 1080×1920."""
    ratio = 9 / 16
    if width / height > ratio:
        # Landscape – crop left/right
        cw = int(height * ratio)
        ch = height
        cx = (width - cw) // 2
        cy = 0
    else:
        # Portrait / square – crop top/bottom
        cw = width
        ch = int(width / ratio)
        cx = 0
        cy = (height - ch) // 2

    # Force even numbers
    cw -= cw % 2
    ch -= ch % 2
    return f"crop={cw}:{ch}:{cx}:{cy},scale=1080:1920:flags=lanczos"


def build_vf_pad(width: int, height: int) -> str:
    """Scale to fit inside 9:16 (1080×1920) preserving aspect ratio, pad remainder black."""
    # scale down to fit, keeping aspect ratio
    # then pad symmetrically to exactly 1080x1920
    return (
        "scale=1080:1920:force_original_aspect_ratio=decrease:flags=lanczos,"
        "pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,"
        "setsar=1"
    )


# ── Step 6: Cut clip ──────────────────────────────────────────────────────────
def cut_clip(video_path: Path, start: float, end: float,
             idx: int, width: int, height: int, mode: str = "fill") -> Path:
    name = f"short_{idx + 1}_{uuid.uuid4().hex[:6]}.mp4"
    out  = CLIPS_DIR / name
    vf   = build_vf_pad(width, height) if mode == "pad" else build_vf(width, height)
    dur  = round(end - start, 2)

    r = subprocess.run(
        [
            "ffmpeg",
            "-ss", str(start),
            "-i", str(video_path),
            "-t", str(dur),
            "-vf", vf,
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26",
            "-c:a", "aac", "-b:a", "128k",
            "-movflags", "+faststart",
            "-y", str(out),
        ],
        capture_output=True,
    )

    if r.returncode != 0:
        raise RuntimeError(
            f"FFmpeg failed for clip {idx + 1}: "
            f"{r.stderr.decode(errors='replace')[-600:]}"
        )
    return out


# ── Routes ────────────────────────────────────────────────────────────────────
@app.route("/api/process", methods=["POST"])
def process():
    data        = request.get_json(force=True, silent=True) or {}
    youtube_url = (data.get("youtubeUrl") or "").strip()

    if not youtube_url:
        return jsonify({"error": "youtubeUrl is required"}), 400

    n_clips = min(int(data.get("clips", MAX_CLIPS)), MAX_CLIPS)
    mode    = data.get("mode", "fill").strip().lower()
    if mode not in ("fill", "pad"):
        mode = "fill"

    def generate():
        video_path = None
        try:
            # 1. Download
            video_path = download_video(youtube_url)

            # 2. Info
            duration, width, height = get_video_info(video_path)
            if duration < 20:
                yield json.dumps({"error": "Video too short (minimum 20 s)."}) + "\n"
                return
            if width == 0 or height == 0:
                yield json.dumps({"error": "Could not read video dimensions."}) + "\n"
                return

            # 3. Audio energy
            energies = extract_audio_energy(video_path, duration)

            # 4. Hook segments
            segments = find_segments(energies, duration, n_clips=n_clips)
            if not segments:
                yield json.dumps({"error": "No viable segments found."}) + "\n"
                return

            # Tell the frontend how many clips to expect
            yield json.dumps({"total": len(segments)}) + "\n"

            # 5. Encode ALL clips in parallel, stream each one as it finishes
            def _cut(args):
                i, s, e = args
                return i, cut_clip(video_path, s, e, i, width, height, mode)

            with ThreadPoolExecutor(max_workers=min(len(segments), 3)) as pool:
                futures = {pool.submit(_cut, (i, s, e)): i
                           for i, (s, e) in enumerate(segments)}
                for future in as_completed(futures):
                    try:
                        i, clip_path = future.result()
                        yield json.dumps({
                            "clip":  f"/clips/{clip_path.name}",
                            "index": i,
                        }) + "\n"
                    except Exception as clip_err:
                        i = futures[future]
                        yield json.dumps({"warning": f"Clip {i + 1} failed: {clip_err}"}) + "\n"

        except Exception as exc:
            yield json.dumps({"error": str(exc)}) + "\n"

        finally:
            if video_path and video_path.exists():
                try:
                    video_path.unlink()
                except OSError:
                    pass

    return Response(
        stream_with_context(generate()),
        mimetype="application/x-ndjson",
        headers={"X-Accel-Buffering": "no"},   # prevent proxy buffering
    )


@app.route("/clips/<path:filename>")
def serve_clip(filename):
    return send_from_directory(str(CLIPS_DIR), filename)


@app.route("/health")
def health():
    missing = check_deps()
    return jsonify({
        "status":        "ok" if not missing else "degraded",
        "missing_tools": missing,
    })


@app.route("/")
def root():
    return send_from_directory(str(BASE_DIR), "index.html")


@app.route("/<path:filename>")
def serve_static(filename):
    return send_from_directory(str(BASE_DIR), filename)


# ── Entry ─────────────────────────────────────────────────────────────────────
if __name__ == "__main__":
    print("\n[>>] AI SquadX VIP - Clipper Backend")
    print(f"     http://localhost:{PORT}\n")

    missing = check_deps()
    if missing:
        print(f"[!]  Missing: {', '.join(missing)}")
        print("     Install them or clips won't generate.\n")
    else:
        print("[OK] ffmpeg, ffprobe, yt-dlp found\n")

    app.run(host="0.0.0.0", port=PORT, debug=False, threaded=True)
