"use strict";

const byId = id => document.getElementById(id);
const entries = new Set();
const picker = byId("files");
const quality = byId("quality");
const format = byId("format");
const zipButton = byId("download-all");
const drop = byId("drop");
let running = false;
let packing = false;
const videoType = videoOutputType();
const videoQuality = byId("video-quality");
byId("video-hint").textContent = videoType
  ? "Keeps the smaller of the original and a " + (videoType.startsWith("video/mp4") ? "MP4" : "WebM") + " copy."
  : "For video compression, open this page in Chrome or Edge.";
videoQuality.disabled = !videoType;

function showSettings(kind) {
  for (const panel of ["image", "video"]) {
    const selected = panel === kind;
    byId(panel + "-settings").hidden = !selected;
    byId("show-" + panel).setAttribute("aria-pressed", String(selected));
  }
}
byId("show-image").onclick = () => showSettings("image");
byId("show-video").onclick = () => showSettings("video");

function size(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1048576).toFixed(2) + " MB";
}

function refresh() {
  const ready = [...entries].filter(entry => entry.blob);
  const pending = [...entries].some(entry => entry.state === "waiting" || entry.state === "working");
  byId("count").textContent = entries.size;
  byId("empty").hidden = entries.size > 0;
  zipButton.disabled = packing || pending || ready.length === 0;
  const saved = ready.reduce((total, entry) => total + entry.file.size - entry.blob.size, 0);
  const summary = byId("summary");
  summary.hidden = !entries.size;
  summary.textContent = pending ? "Compressing files locally…" : ready.length + " of " + entries.size + " ready" + (saved > 0 ? " · " + size(saved) + " saved" : "");
}

function resetEntry(entry) {
  entry.controller?.abort();
  if (entry.url) URL.revokeObjectURL(entry.url);
  entry.url = null;
  entry.blob = null;
  entry.state = "waiting";
  entry.save.hidden = true;
  entry.details.textContent = size(entry.file.size) + " · Waiting";
}

function addFiles(files) {
  let skipped = 0;
  const kinds = new Set();
  for (const file of files) {
    const imageFile = /^image\/(jpeg|png|webp)$/i.test(file.type) || (!file.type && /\.(jpe?g|png|webp)$/i.test(file.name));
    const videoFile = /^video\/(mp4|webm|quicktime|x-m4v)$/i.test(file.type) || (!file.type && /\.(mp4|m4v|webm|mov)$/i.test(file.name));
    if (!imageFile && !videoFile) {
      skipped++;
      continue;
    }
    const row = document.createElement("div");
    row.className = "row";
    const thumb = videoFile ? '<span class="thumb video-thumb" aria-hidden="true"><svg class="icon"><use href="#film"/></svg></span>' : '<img class="thumb" alt="">';
    row.innerHTML = thumb + '<div class="info"><span class="name"></span><div class="details"></div></div><a class="action save"><svg class="icon" aria-hidden="true"><use href="#save"/></svg></a><button type="button" class="action remove"><svg class="icon" aria-hidden="true"><use href="#close"/></svg></button>';
    const source = URL.createObjectURL(file);
    const kind = videoFile ? "video" : "image";
    kinds.add(kind);
    const entry = { file, source, kind, row, details: row.querySelector(".details"), save: row.querySelector(".save") };
    row.querySelector(".name").textContent = file.name;
    if (imageFile) row.querySelector(".thumb").src = source;
    entry.save.title = "Download " + file.name;
    entry.save.setAttribute("aria-label", entry.save.title);
    const remove = row.querySelector(".remove");
    remove.title = "Remove " + file.name;
    remove.setAttribute("aria-label", remove.title);
    remove.onclick = () => {
      entries.delete(entry);
      entry.controller?.abort();
      URL.revokeObjectURL(source);
      if (entry.url) URL.revokeObjectURL(entry.url);
      row.remove();
      refresh();
    };
    entries.add(entry);
    resetEntry(entry);
    byId("rows").append(row);
  }
  if (kinds.size === 1) showSettings([...kinds][0]);
  byId("notice").textContent = skipped ? "Skipped " + skipped + " unsupported file(s). Choose a listed image or video format." : "";
  refresh();
  processQueue();
}

async function encode(entry, type, level) {
  const image = new Image();
  image.src = entry.source;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  try {
    const ctx = canvas.getContext("2d");
    if (type === "image/jpeg") {
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(image, 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, type, level));
    if (!blob || blob.type !== type) throw new Error("Encoding failed");
    return blob;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function processQueue() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const entry = [...entries].find(item => item.state === "waiting");
      if (!entry) break;
      const controller = new AbortController();
      entry.controller = controller;
      const isVideo = entry.kind === "video";
      const selected = format.value;
      const type = selected === "auto" ? "image/webp" : selected;
      entry.state = "working";
      entry.details.textContent = size(entry.file.size) + " · Compressing…";
      try {
        let blob = isVideo
          ? await encodeVideo(entry, videoType, Number(videoQuality.value), controller.signal, progress => {
            entry.details.textContent = size(entry.file.size) + " · Compressing " + progress;
          })
          : await encode(entry, type, Number(quality.value) / 100);
        if (controller.signal.aborted) continue;
        const keep = (isVideo || selected === "auto") && entry.file.size <= blob.size;
        if (keep) blob = entry.file;
        const base = entry.file.name.replace(/\.[^.]+$/, "") || entry.kind;
        const ext = { "video/mp4": ".mp4", "video/webm": ".webm", "image/jpeg": ".jpg", "image/webp": ".webp" }[blob.type.split(";")[0]];
        entry.filename = keep ? entry.file.name : base + "-compressed" + ext;
        entry.blob = blob;
        entry.url = URL.createObjectURL(blob);
        entry.save.href = entry.url;
        entry.save.download = entry.filename;
        entry.save.hidden = false;
        entry.state = "ready";
        const percent = Math.round((1 - blob.size / entry.file.size) * 100);
        entry.details.textContent = keep ? size(blob.size) + " · Original is already as small or smaller" :
          size(entry.file.size) + " → " + size(blob.size) + " · " + (percent === 0 ? "Similar size" : Math.abs(percent) + "% " + (percent > 0 ? "smaller" : "larger"));
      } catch (error) {
        if (controller.signal.aborted) continue;
        entry.state = "error";
        entry.details.textContent = isVideo ? error.message || "Couldn’t process this video." : "Couldn’t process this image. Try a valid JPG, PNG or WebP.";
      } finally {
        entry.controller = null;
      }
      refresh();
    }
  } finally {
    running = false;
    refresh();
  }
}

function reprocess(kind) {
  for (const entry of entries) {
    if (entry.kind === kind) resetEntry(entry);
  }
  refresh();
  processQueue();
}
quality.oninput = () => {
  byId("quality-value").value = quality.value + "%";
  quality.style.setProperty("--fill", ((quality.value - 10) / 90 * 100) + "%");
};
quality.onchange = () => reprocess("image");
videoQuality.onchange = () => reprocess("video");
format.onchange = () => {
  byId("format-hint").textContent = {
    auto: "Keeps the smaller of the original and a WebP copy.",
    "image/jpeg": "Saves JPEG copies with transparency filled in white.",
    "image/webp": "Saves WebP copies with transparency preserved."
  }[format.value];
  reprocess("image");
};
byId("choose").onclick = () => picker.click();
picker.onchange = () => { addFiles(picker.files); picker.value = ""; };
for (const event of ["dragover", "drop"]) window.addEventListener(event, e => e.preventDefault());
drop.ondragover = e => { e.preventDefault(); drop.classList.add("over"); };
drop.ondragleave = e => { if (!drop.contains(e.relatedTarget)) drop.classList.remove("over"); };
drop.ondrop = e => { e.preventDefault(); drop.classList.remove("over"); addFiles(e.dataTransfer.files); };

// Store the already-compressed files in a standard ZIP archive.
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

async function makeZip(files) {
  const chunks = [], directory = [], names = new Set();
  let offset = 0, directorySize = 0;
  if (files.length > 65535) throw new Error("Batch too large");
  const date = new Date();
  const dosTime = date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1;
  const dosDate = (date.getFullYear() - 1980) << 9 | (date.getMonth() + 1) << 5 | date.getDate();
  for (const { filename, blob } of files) {
    const clean = filename.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_");
    let unique = clean;
    let suffix = 2;
    const dot = clean.lastIndexOf(".");
    const stem = dot > 0 ? clean.slice(0, dot) : clean;
    const extension = dot > 0 ? clean.slice(dot) : "";
    while (names.has(unique.toLowerCase())) unique = stem + " (" + suffix++ + ")" + extension;
    names.add(unique.toLowerCase());
    const name = new TextEncoder().encode(unique);
    if (offset + blob.size + 30 + name.length >= 0xffffffff) throw new Error("Batch too large");
    let crc = -1;
    const reader = blob.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const byte of value) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    }
    crc = (crc ^ -1) >>> 0;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, name.length, true);
    chunks.push(local, name, blob);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4, 26));
    central.setUint32(42, offset, true);
    directory.push(central, name);
    directorySize += 46 + name.length;
    offset += 30 + name.length + blob.size;
  }
  if (offset + directorySize >= 0xffffffff) throw new Error("Batch too large");
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob(chunks.concat(directory, [end]), { type: "application/zip" });
}

zipButton.onclick = async () => {
  packing = true;
  refresh();
  byId("notice").textContent = "Preparing your ZIP…";
  try {
    const ready = [...entries].filter(entry => entry.blob);
    const archiveName = ready.every(entry => entry.kind === "image") ? "MediaPress-images.zip" : "MediaPress-files.zip";
    const files = ready.map(({ filename, blob }) => ({ filename, blob }));
    const zip = await makeZip(files);
    const url = URL.createObjectURL(zip);
    const link = document.createElement("a");
    link.href = url;
    link.download = archiveName;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    byId("notice").textContent = "ZIP download started.";
  } catch {
    byId("notice").textContent = "Couldn’t create this ZIP. Download individual files or try a smaller batch.";
  } finally {
    packing = false;
    refresh();
  }
};
