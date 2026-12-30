# AudioCodes Android Devices Remote Control

A single-file [Bun](https://bun.sh) app that connects to an AudioCodes Android device over SSH and provides a local UI: live screen, screenshots, remote commands, and `param_tool` completion.

## Requirements

- [Bun](https://github.com/oven-sh/bun/releases/latest)
- SSH access to the device (default port 22)

## Files

- [`acadrc-0176.js`](acadrc-0176.js) — Source. Needs `ssh2` installed.
- [`acadrc-0176s.js`](acadrc-0176s.js) — Same as above with `ssh2` bundled in.
  
## Windows

### Simplest:

1. Download [bun-windows-x64.zip](https://github.com/oven-sh/bun/releases/latest/download/bun-windows-x64.zip) and unzip it. You will get `bun.exe`.
2. Download `acadrc-0176s.js`.
3. Put `bun.exe` and `acadrc-0176s.js` in the same folder.
4. Drag `acadrc-0176s.js` onto `bun.exe`.

### Advanced: 

Install Bun and follow the macOS / Linux steps below.

## macOS, Linux

Install [Bun](https://github.com/oven-sh/bun/releases/latest), then from the folder that contains the script:

```bash
bun acadrc-0176s.js
```

## Requirements

- [Bun](https://github.com/oven-sh/bun/releases/latest) — latest release on GitHub
- SSH access to the device (default port 22)

## Run the source

From the folder that contains the script:

```bash
bun install ssh2
bun acadrc-0176.js
```

## Options:

```bash
bun acadrc-0176.js --browser
bun acadrc-0176.js --webview
bun acadrc-0176.js --browser --port=9876
```
--browser opens the UI in your browser.
--webview uses a native window. Windows only, and only if webview-bun is installed. Otherwise the app uses the browser.
--port= sets the local UI port. Default is 8765.

## License
BSD-3-Clause. See LICENSE.

Bundled copies include [ssh2](https://github.com/mscdex/ssh2), which is MIT. See THIRD_PARTY.md.
