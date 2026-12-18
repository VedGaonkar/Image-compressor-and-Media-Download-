"use strict";

function videoOutputType() {
  const player = document.createElement("video");
  if (!(player.captureStream || player.mozCaptureStream) || !window.MediaRecorder) return "";
  return ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"]
    .find(type => MediaRecorder.isTypeSupported(type)) || "";
}

async function encodeVideo(entry, type, quality, signal, onProgress) {
  if (!type) throw new Error("This browser can’t compress video here. Try Chrome or Edge.");
  const player = document.createElement("video");
  player.muted = true;
  player.playsInline = true;
  player.preload = "auto";
  let recorder, stream, watchdog;
  let lastTime = 0;
  let lastActivity = Date.now();
  const chunks = [];
  try {
    return await new Promise((resolve, reject) => {
      signal.onabort = () => reject(signal.reason);
      player.onerror = () => reject(new Error("This video couldn’t be decoded. Try a clip your browser can play."));
      player.onloadeddata = async () => {
        try {
          if (!player.videoWidth) throw new Error("This file has no readable video track.");
          const captured = (player.captureStream || player.mozCaptureStream).call(player);
          stream = new MediaStream(captured.getTracks());
          if (!stream.getVideoTracks().length) throw new Error("This browser couldn’t capture the video track.");
          const duration = player.duration;
          const sourceRate = Number.isFinite(duration) && duration > 0 ? entry.file.size * 8 / duration : Infinity;
          const audioRate = stream.getAudioTracks().length ? Math.max(32000, Math.min(128000, sourceRate * quality * 0.15)) : 0;
          const pixelRate = player.videoWidth * player.videoHeight * 4;
          const targetRate = Math.min(sourceRate * quality - audioRate, pixelRate * quality);
          recorder = new MediaRecorder(stream, {
            mimeType: type,
            videoBitsPerSecond: Math.round(Math.max(64000, targetRate)),
            audioBitsPerSecond: Math.round(audioRate || 96000)
          });
          recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
          recorder.onerror = () => reject(new Error("Recording failed. Try a different video or browser."));
          recorder.onstop = () => {
            if (!player.ended || !chunks.length) reject(new Error("Recording ended before the video was ready."));
            else resolve(new Blob(chunks, { type: recorder.mimeType || type }));
          };
          player.onended = () => { if (recorder.state !== "inactive") recorder.stop(); };
          player.ontimeupdate = () => {
            if (player.currentTime !== lastTime) lastActivity = Date.now();
            lastTime = player.currentTime;
            onProgress(Number.isFinite(duration) && duration > 0
              ? Math.min(99, Math.floor(lastTime / duration * 100)) + "%"
              : Math.floor(lastTime) + "s");
          };
          recorder.start(1000);
          await player.play();
        } catch (error) {
          reject(error);
        }
      };
      watchdog = setInterval(() => {
        if (Date.now() - lastActivity > 30000) reject(new Error("Video processing stalled. Keep the tab active and try again."));
      }, 5000);
      player.src = entry.source;
    });
  } finally {
    clearInterval(watchdog);
    signal.onabort = null;
    player.onloadeddata = player.onerror = player.ontimeupdate = player.onended = null;
    if (recorder) {
      recorder.ondataavailable = recorder.onerror = recorder.onstop = null;
      if (recorder.state !== "inactive") recorder.stop();
    }
    player.pause();
    stream?.getTracks().forEach(track => track.stop());
    player.removeAttribute("src");
    player.load();
  }
}
