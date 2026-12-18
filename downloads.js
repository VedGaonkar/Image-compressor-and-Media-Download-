"use strict";

(() => {
  const byId = id => document.getElementById(id);
  const form = byId("media-form");
  const kind = byId("media-kind");
  const input = byId("media-url");
  const status = byId("media-status");
  const save = byId("media-save");
  const button = form.querySelector("button");
  const videoQuality = byId("media-video-quality");
  const audioQuality = byId("media-audio-quality");
  const setup = "Start MediaPress.cmd opens the downloader. Keep its window running while downloading.";
  let objectURL;

  function refreshOptions() {
    byId("media-video-label").hidden = kind.value !== "video";
    byId("media-audio-label").hidden = kind.value !== "audio";
    byId("media-hint").hidden = kind.value !== "photo";
  }

  function selection() {
    const quality = kind.value === "audio" ? audioQuality.value : videoQuality.value;
    return { url: input.value.trim(), kind: kind.value, quality };
  }

  function localLink() {
    save.hidden = false;
    save.removeAttribute("download");
    save.href = "http://127.0.0.1:8765/#" + new URLSearchParams(selection());
    save.textContent = "Open local downloader";
    status.textContent = setup;
  }

  kind.addEventListener("change", refreshOptions);
  if (location.protocol === "file:") {
    button.textContent = "Open downloader";
    status.textContent = setup;
    form.onsubmit = event => {
      event.preventDefault();
      localLink();
      window.open(save.href, "_blank", "noopener");
    };
    return;
  }

  const shared = new URLSearchParams(location.hash.slice(1));
  if (shared.has("url")) {
    input.value = shared.get("url");
    if (["photo", "audio", "video"].includes(shared.get("kind"))) kind.value = shared.get("kind");
    const control = kind.value === "audio" ? audioQuality : videoQuality;
    if (Array.from(control.options).some(option => option.value === shared.get("quality"))) {
      control.value = shared.get("quality");
    }
    history.replaceState(null, "", location.pathname + location.search + "#media-heading");
    byId("media-heading").scrollIntoView();
  }
  refreshOptions();
  form.onsubmit = async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    save.hidden = true;
    if (objectURL) URL.revokeObjectURL(objectURL);
    status.textContent = kind.value === "video" ? "Preparing your video. Larger files can take a few minutes." : "Preparing your download...";
    try {
      const response = await fetch("/api/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(selection())
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        if (error.error) throw new Error(error.error);
        localLink();
        return;
      }
      const disposition = response.headers.get("Content-Disposition") || "";
      const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i);
      const filename = encoded ? decodeURIComponent(encoded[1]) : disposition.match(/filename="([^"]+)"/)?.[1];
      if (!filename) {
        localLink();
        return;
      }
      objectURL = URL.createObjectURL(await response.blob());
      save.href = objectURL;
      save.download = filename;
      save.textContent = "Save " + filename;
      save.hidden = false;
      save.click();
      status.textContent = "Your file is ready. Use the save link if the download did not start.";
    } catch (error) {
      if (error instanceof TypeError) localLink();
      else status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
})();
