# AudioCodes Android Devices Remote Control

A single-file [Bun](https://bun.sh) app that connects to an AudioCodes Android device over SSH and provides a local UI: live screen, screenshots, remote commands, and `param_tool` completion.

## Requirements

- [Bun](https://github.com/oven-sh/bun/releases/latest)
- SSH access to the device (default port 22)

## Files

- [`acadrc-0176.js`](acadrc-0176.js) — Source. Needs `ssh2` installed.
- [`acadrc-0176s.js`](acadrc-0176s.js) — Same as above with `ssh2` bundled in.

## Windows

Simplest:

1. Download [bun-windows-x64.zip](https://github.com/oven-sh/bun/releases/latest/download/bun-windows-x64.zip) and unzip it. This produces `bun.exe`.
2. Download [`acadrc-0176s.js`](acadrc-0176s.js).
3. Put `bun.exe` and `acadrc-0176s.js` in the same folder.
4. Drag `acadrc-0176s.js` onto `bun.exe`.

Advanced: install Bun and follow the macOS and Linux steps below.

## macOS and Linux

Install [Bun](https://github.com/oven-sh/bun/releases/latest), then from the folder that contains the script:

```bash
bun acadrc-0176s.js
```

On Linux, add `--browser` if the window does not open.

macOS is not tested. It should work the same way, but has not been checked yet.

## Run the source

From the folder that contains the script. The install step is needed only once:

```bash
bun install ssh2
bun acadrc-0176.js
```

Optional native window (Windows only). The install step is needed only once:

```bash
bun install webview-bun
bun acadrc-0176.js --webview
```

## Options

```bash
bun acadrc-0176.js --browser
bun acadrc-0176.js --webview
bun acadrc-0176.js --browser --port=9876
```

- `--browser` opens the UI in the browser.
- `--webview` uses a native window. Windows only, and only if `webview-bun` is installed. Otherwise the app uses the browser.
- `--port=` sets the local UI port. Default is `8765`.

## License

BSD-3-Clause. See [LICENSE](LICENSE).

Bundled copies include [ssh2](https://github.com/mscdex/ssh2), which is MIT. See [THIRD_PARTY.md](THIRD_PARTY.md).
