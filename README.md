# MediaPress

MediaPress is a simple, on-device media tool for compressing images and videos, plus downloading public YouTube and Instagram media.

## Features

- Compress JPG, PNG, and WebP images
- Compress MP4, M4V, WebM, and MOV videos
- Download public YouTube videos, Shorts, Instagram posts, and Reels
- Save video, photo, or audio versions where supported
- Download multiple compressed files as a ZIP
- Keep media processing on your device

## Run on Windows

1. Install [Python 3](https://www.python.org/downloads/) and make sure `python` is available on your PATH.
2. Double-click `Start MediaPress.cmd`.
3. The launcher creates a virtual environment, installs the dependencies, and opens MediaPress in your browser.

You can also start it manually:

```powershell
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe server.py --open
```

## Project Files

- `index.html` - application interface
- `style.css` - interface styles
- `app.js` / `video.js` / `downloads.js` - browser-side media processing
- `server.py` - local web server and download helpers
- `requirements.txt` - Python dependencies
- `Start MediaPress.cmd` - Windows launcher

## Notes

- MediaPress is intended for content you are allowed to download.
- Downloading from YouTube or Instagram depends on the public availability and current restrictions of the source.
