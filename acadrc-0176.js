// acadrc-0175.js
// Portions of this project were created with Grok.
// Released under the BSD 3-Clause License.
//
// BUILD Friday, December 18, 2026
//
// Run from this folder:
//   bun install ssh2
//   bun install webview-bun   (optional)
//   bun <this-file>.js
//   bun <this-file>.js --browser
//   bun <this-file>.js --webview
//   bun <this-file>.js --browser --port=9876

import { join, dirname, basename } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { existsSync, readFileSync, unlinkSync, writeFileSync, chmodSync, readdirSync, renameSync } from "fs";
import { randomBytes, createHash } from "crypto";
import { Client } from "ssh2";

const SCRIPT_PATH =
  typeof import.meta.path === "string"
    ? import.meta.path
    : typeof import.meta.dir === "string"
      ? join(import.meta.dir, basename(process.argv[1] || "app.js"))
      : fileURLToPath(import.meta.url);

const SCRIPT_DIR =
  process.env.ACADRC_SCRIPT_DIR ||
  (typeof import.meta.dir === "string"
    ? import.meta.dir
    : dirname(SCRIPT_PATH));

const IS_WORKER = process.env.ACADRC_WORKER === "1";

const SCRIPT_BASE = basename(SCRIPT_PATH, ".js") || "app";
const APP_NAME = ((/^([A-Za-z]+)/.exec(SCRIPT_BASE) || [])[1]) || SCRIPT_BASE;
const LOG = (msg) => console.log(`[${SCRIPT_BASE}] ${msg}`);
const ERR = (msg) => console.error(`[${SCRIPT_BASE}] ${msg}`);

try {
  process.chdir(SCRIPT_DIR);
} catch (e) {
  ERR("could not chdir to " + SCRIPT_DIR + " — " + (e?.message || e));
}

const CONFIG_FILE = join(SCRIPT_DIR, APP_NAME + "-config.json");
const HISTORY_FILE = join(SCRIPT_DIR, APP_NAME + "-cmd-history.json");
const WORKER_FILE = join(SCRIPT_DIR, "." + APP_NAME + "-worker-" + process.pid + ".js");
const RESULT_FILE = process.env.ACADRC_RESULT_FILE || join(SCRIPT_DIR, "." + APP_NAME + "-result-" + process.pid + ".json");
const SCREEN_FILE = process.env.ACADRC_SCREEN_FILE || join(SCRIPT_DIR, "." + APP_NAME + "-screen-" + process.pid + ".json");

const CLIP_SECONDS = 1;
const BITRATE = "2500000";
const SSH_PORT = 22;
const MAX_HISTORY = 40;
const MAX_RECENT = 16;
const APP_TITLE = "AudioCodes Android Devices Remote Control";
const APP_VERSION = "0175";
const APP_BUILD = "Friday, December 18, 2026";

const forceBrowser = process.argv.includes("--browser");
const forceWebview = process.argv.includes("--webview");
const portArg = process.argv.find((a) => a.startsWith("--port="));
function parsePreferredPort() {
  if (!portArg) return 8765;
  const n = parseInt(portArg.split("=")[1], 10);
  if (!Number.isFinite(n) || n < 1 || n > 65535) {
    console.error("Invalid --port= value; using 8765");
    return 8765;
  }
  return n;
}
const preferredPort = parsePreferredPort();

const DEFAULT_SETTINGS = {
  host: "192.168.1.100",
  user: "admin",
  password: ""
};

LOG("script: " + SCRIPT_PATH);
LOG("dir:    " + SCRIPT_DIR);
LOG("cwd:    " + process.cwd());

const WS_TOKEN = randomBytes(16).toString("hex");
let server = null;

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pidAlive(pid) {
  const n = +pid;
  if (!Number.isFinite(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

function runtimeNameRe(pidGroup) {
  const pid = pidGroup == null ? "(\\d+)" : String(+pidGroup);
  return new RegExp(
    "^\\." + escapeRe(APP_NAME) +
    "-(worker|result|screen)-" + pid +
    "(?:-\\d+)?\\.(js|json)(?:\\.tmp)?$"
  );
}

function writeAtomic(file, data, mode) {
  const tmp = file + ".tmp";
  const opts = mode != null ? { mode } : undefined;
  writeFileSync(tmp, data, opts);
  try {
    renameSync(tmp, file);
  } catch {
    try { unlinkSync(file); } catch {}
    try {
      renameSync(tmp, file);
    } catch {
      writeFileSync(file, data, opts);
      try { unlinkSync(tmp); } catch {}
    }
  }
  if (mode != null) {
    try { chmodSync(file, mode); } catch (e) {
      ERR("chmod failed for " + file + " — " + (e?.message || e));
    }
  }
}

function writePrivateJson(file, obj) {
  writeAtomic(file, JSON.stringify(obj, null, 2), 0o600);
}

function cleanupRuntimeFiles(opts) {
  const onlyPid = opts && opts.onlyPid != null ? +opts.onlyPid : null;
  const onlyDead = !(opts && opts.onlyPid != null);
  let names = [];
  try { names = readdirSync(SCRIPT_DIR); } catch (e) {
    ERR("readdir failed — " + (e?.message || e));
    return;
  }
  const re = runtimeNameRe(onlyPid);
  for (const name of names) {
    const m = re.exec(name);
    if (!m) continue;
    if (onlyDead) {
      const pid = parseInt(m[2], 10);
      if (pid === process.pid || pidAlive(pid)) continue;
    }
    try { unlinkSync(join(SCRIPT_DIR, name)); } catch (e) {
      ERR("could not remove " + name + " — " + (e?.message || e));
    }
  }
}

function cleanupStaleRuntimeFiles() {
  cleanupRuntimeFiles({ onlyDead: true });
}
cleanupStaleRuntimeFiles();

function missingSsh2Message() {
  const bar = "=".repeat(80);
  return `
${bar}
  Missing package: ssh2  (local install)
${bar}
  App script: ${SCRIPT_PATH}

  Expected:

    ${join(SCRIPT_DIR, "node_modules", "ssh2")}

  Open a terminal in the script folder and run:

    bun install ssh2

  Optional (native window):

    bun install webview-bun

  Then start again from that folder.
${bar}
`;
}

async function waitSoUserCanRead() {
  console.error("");
  if (process.platform === "win32") {
    console.error("Press any key to close this window…");
    try {
      Bun.spawnSync(["cmd", "/c", "pause"], {
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit"
      });
      return;
    } catch {}
  }
  console.error("Waiting 8 seconds so you can read this…");
  await Bun.sleep(8_000);
}

async function ensureSsh2() {
  if (IS_WORKER) return "worker";
  try {
    await import("ssh2");
    LOG("ssh2 OK");
    return "ssh2";
  } catch (e) {
    console.error(missingSsh2Message());
    console.error(e?.message || e);
    return null;
  }
}

const ssh2Resolved = await ensureSsh2();
if (!ssh2Resolved) {
  await waitSoUserCanRead();
  process.exit(1);
}

function hostAddr(host, port) {
  const h = String(host || "").trim();
  const p = port == null || port === "" ? SSH_PORT : +port;
  if (!h) return "";
  if (!Number.isFinite(p) || p === SSH_PORT) return h;
  return h + ":" + p;
}

function parseHostAddr(id) {
  const s = String(id || "").trim();
  const m = /^(.*):(\d+)$/.exec(s);
  if (m) {
    const port = parseInt(m[2], 10);
    if (Number.isFinite(port) && port >= 1 && port <= 65535 && port !== SSH_PORT) {
      return { host: m[1].trim(), port };
    }
  }
  return { host: s, port: SSH_PORT };
}

function sanitizeHostRow(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    return { user: "", password: "", key: "" };
  }
  return {
    user: String(row.user || ""),
    password: row.password != null ? String(row.password) : "",
    key: typeof row.key === "string" ? row.key : ""
  };
}

function rebuildKnownHosts(map) {
  const out = {};
  for (const id of Object.keys(map)) {
    const row = map[id];
    if (!row || !row.key) continue;
    out[id] = row.key;
    const parsed = parseHostAddr(id);
    if (parsed.host) out[parsed.host] = row.key;
  }
  return out;
}

function hostListFromMap(map) {
  return Object.keys(map).map((id) => ({
    id,
    host: id,
    user: map[id].user || "",
    password: map[id].password || ""
  }));
}

let saved = { ...DEFAULT_SETTINGS };
let savedHosts = {};
let knownHosts = {};
let lastConnectAttempt = null;

try {
  if (existsSync(CONFIG_FILE)) {
    const loaded = JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
    if (loaded && typeof loaded === "object" && !Array.isArray(loaded)) {
      const next = {};
      for (const id of Object.keys(loaded)) {
        if (id === "host" || id === "user" || id === "password" || id === "knownHosts") continue;
        if (!parseHostAddr(id).host) continue;
        next[id] = sanitizeHostRow(loaded[id]);
      }
      savedHosts = next;
      const first = Object.keys(savedHosts)[0];
      if (first) {
        const row = savedHosts[first];
        saved = {
          host: first,
          user: row.user || DEFAULT_SETTINGS.user,
          password: row.password || ""
        };
      }
      knownHosts = rebuildKnownHosts(savedHosts);
    }
  }
} catch (e) {
  ERR("config load failed — " + (e?.message || e));
}

let cmdHistory = [];
try {
  if (existsSync(HISTORY_FILE)) {
    const h = JSON.parse(readFileSync(HISTORY_FILE, "utf8"));
    if (Array.isArray(h)) cmdHistory = h.filter((x) => typeof x === "string").slice(0, MAX_HISTORY);
  }
} catch (e) {
  ERR("history load failed — " + (e?.message || e));
}

function persistConfig() {
  writePrivateJson(CONFIG_FILE, savedHosts);
}

function putHostFirst(id, row) {
  const next = { [id]: row };
  for (const k of Object.keys(savedHosts)) {
    if (k !== id) next[k] = savedHosts[k];
  }
  savedHosts = {};
  for (const k of Object.keys(next).slice(0, MAX_RECENT)) savedHosts[k] = next[k];
  knownHosts = rebuildKnownHosts(savedHosts);
}

function attemptMatchesHost(attempt, host, id) {
  if (!attempt) return false;
  const a = parseHostAddr(attempt.host);
  return attempt.host === id || attempt.host === host || a.host === host || a.host === parseHostAddr(id).host;
}

function rememberHostKey(host, hash) {
  if (!host || !hash) return;
  let id = null;
  for (const k of Object.keys(savedHosts)) {
    const p = parseHostAddr(k);
    if (k === host || p.host === host) { id = k; break; }
  }
  if (!id && lastConnectAttempt && attemptMatchesHost(lastConnectAttempt, host, lastConnectAttempt.host)) {
    id = lastConnectAttempt.host;
  }
  if (!id) id = hostAddr(host, SSH_PORT);
  const prev = sanitizeHostRow(savedHosts[id]);
  const attempt = lastConnectAttempt;
  const same = attemptMatchesHost(attempt, host, id);
  putHostFirst(id, {
    user: same && attempt.user ? String(attempt.user) : (prev.user || ""),
    password: same && attempt.password != null ? String(attempt.password) : prev.password,
    key: hash
  });
  persistConfig();
}

function rememberSuccessfulConnection(entry) {
  const parsed = parseHostAddr(entry && entry.host);
  const port = entry && entry.port != null ? entry.port : parsed.port;
  const id = hostAddr(parsed.host, port);
  if (!id) return;
  const prev = sanitizeHostRow(savedHosts[id]);
  const row = {
    user: String(entry.user != null && entry.user !== "" ? entry.user : prev.user),
    password: entry.password != null ? String(entry.password) : prev.password,
    key: prev.key || knownHosts[parsed.host] || knownHosts[id] || ""
  };
  putHostFirst(id, row);
  saved = { host: id, user: row.user, password: row.password };
  persistConfig();
}

let uiWebview = null;
let shuttingDown = false;
let pendingResults = [];
let pendingScreen = null;
let wsClients = new Set();
let worker = null;
let idleExitTimer = null;
let everHadWsClient = false;
const IDLE_EXIT_MS = 15000;

function clearIdleExit() {
  if (idleExitTimer) {
    clearTimeout(idleExitTimer);
    idleExitTimer = null;
  }
}

function scheduleIdleExit() {
  if (shuttingDown) return;
  clearIdleExit();
  idleExitTimer = setTimeout(() => {
    idleExitTimer = null;
    if (!shuttingDown && wsClients.size === 0) {
      LOG("no UI clients — exiting");
      shutdown();
    }
  }, IDLE_EXIT_MS);
}

function emitToUi(obj, binary) {
  if (binary) {
    for (const ws of wsClients) {
      try { if (ws.readyState === 1) ws.send(binary); } catch {}
    }
    pendingScreen = obj;
    try {
      const data = JSON.stringify(obj);
      for (const ws of wsClients) {
        try { if (ws.readyState === 1) ws.send(data); } catch {}
      }
    } catch {}
    return;
  }
  pendingResults.push(obj);
  if (pendingResults.length > 80) pendingResults.shift();
  const data = JSON.stringify(obj);
  for (const ws of wsClients) {
    try { if (ws.readyState === 1) ws.send(data); } catch {}
  }
}

function packScreen(w, h, ts, mp4) {
  const payload = mp4 instanceof Uint8Array ? mp4 : new Uint8Array(mp4);
  const buf = new Uint8Array(20 + payload.length);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  dv.setUint32(0, 0x41435343, false);
  dv.setUint32(4, w >>> 0, false);
  dv.setUint32(8, h >>> 0, false);
  dv.setFloat64(12, ts, false);
  buf.set(payload, 20);
  return buf;
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearIdleExit();
  try {
    const data = JSON.stringify({ type: "bye" });
    for (const ws of wsClients) {
      try { if (ws.readyState === 1) ws.send(data); } catch {}
    }
  } catch {}
  if (worker) {
    try { worker.postMessage({ type: "stopScreen" }); } catch {}
    try { worker.postMessage({ type: "disconnect" }); } catch {}
    try { worker.terminate(); } catch {}
    worker = null;
  }
  cleanupRuntimeFiles({ onlyPid: process.pid });
  try {
    if (uiWebview) {
      if (typeof uiWebview.terminate === "function") uiWebview.terminate();
      else if (typeof uiWebview.destroy === "function") uiWebview.destroy();
      else if (typeof uiWebview.kill === "function") uiWebview.kill();
      else if (typeof uiWebview.exit === "function") uiWebview.exit();
      else if (typeof uiWebview.close === "function") uiWebview.close();
    }
  } catch {}
  try { if (server) server.stop(true); } catch {}
  try { process.exit(0); } catch {}
  try { process.kill(process.pid); } catch {}
}

const workerCode = `
const Client = globalThis.Client;
const writeFileSync = globalThis.writeFileSync;
const renameSync = globalThis.renameSync;
const unlinkSync = globalThis.unlinkSync;
const readFileSync = globalThis.readFileSync;
const readdirSync = globalThis.readdirSync;
const join = globalThis.join;
const createHash = globalThis.createHash;

const CLIP_SECONDS = ${CLIP_SECONDS};
const BITRATE = ${JSON.stringify(BITRATE)};
const RESULT_FILE = ${JSON.stringify(RESULT_FILE)};
const SCREEN_FILE = ${JSON.stringify(SCREEN_FILE)};
const SCRIPT_DIR = ${JSON.stringify(SCRIPT_DIR)};
const MAX_OUTPUT = 262144;

let conn = null, aux = null, stream = null;
let collecting = false, outputBuffer = "", collectTimer = null, collectToken = "";
let lastRunCommand = "";
let collectKind = "run";
let resultSeq = 0;
let screenActive = false;
let screenGen = 0;
let sessionId = 0;
let devW = 1280, devH = 720;
let knownHosts = {};
let currentHost = "";
let announcedLost = false;
let screenFails = 0;
let screenPid = 0;
let screenExec = null;
let screenBusy = false;
let auxFailAnnounced = false;
let auxTimer = null;
let paramCompleteSeq = 0;
let paramUsageText = "";
let paramMatchCache = {};
let paramDetailCache = {};

function fingerprintKey(key) {
  if (key == null) return "";
  if (typeof key === "string") {
    const str = key.trim();
    if (!str) return "";
    if (str.startsWith("sha256:") || str.startsWith("SHA256:")) return str;
    return "sha256:" + str.replace(/=+$/g, "");
  }
  let buf = null;
  try {
    if (Buffer.isBuffer(key)) buf = key;
    else if (typeof key.getPublicSSH === "function") buf = Buffer.from(key.getPublicSSH());
    else if (key.hash && (Buffer.isBuffer(key.hash) || typeof key.hash === "string"))
      buf = Buffer.isBuffer(key.hash) ? key.hash : Buffer.from(String(key.hash));
    else if (key.data) buf = Buffer.from(key.data);
  } catch (e) {}
  if (!buf || !buf.length) {
    try { return "sha256:" + String(key); } catch (e) { return ""; }
  }
  return "sha256:" + createHash("sha256").update(buf).digest("base64").replace(/=+$/g, "");
}

function postStatus(connected, extra) {
  post(Object.assign({
    type: "status",
    connected: !!connected,
    w: devW,
    h: devH,
    host: currentHost
  }, extra || {}));
}

const SC3 = Buffer.from([0, 0, 1]);
const SC4 = Buffer.from([0, 0, 0, 1]);

function atomicWrite(file, data) {
  const tmp = file + ".tmp";
  writeFileSync(tmp, data);
  try {
    renameSync(tmp, file);
  } catch (e) {
    try { unlinkSync(file); } catch (e2) {}
    try {
      renameSync(tmp, file);
    } catch (e3) {
      writeFileSync(file, data);
      try { unlinkSync(tmp); } catch (e4) {}
    }
  }
}

function post(msg) {
  try { postMessage(msg); } catch (e) {}
  try {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "screen") {
      let b64 = "";
      const video = msg.video;
      if (typeof video === "string") b64 = video;
      else {
        const buf = Buffer.isBuffer(video) ? video : Buffer.from(video || []);
        b64 = buf.toString("base64");
      }
      atomicWrite(SCREEN_FILE, JSON.stringify({
        type: "screen", w: msg.w, h: msg.h, ts: msg.ts, video: b64
      }));
      return;
    }
    resultSeq += 1;
    const out = RESULT_FILE.replace(/\\.json$/, "") + "-" + resultSeq + ".json";
    atomicWrite(out, JSON.stringify({
      type: msg.type,
      result: msg.result,
      isError: !!msg.isError,
      w: msg.w,
      h: msg.h,
      host: msg.host,
      hash: msg.hash,
      previous: msg.previous,
      connected: msg.connected,
      reason: msg.reason,
      prefix: msg.prefix,
      candidates: msg.candidates,
      valueOk: msg.valueOk,
      noAuto: msg.noAuto,
      shot: msg.shot || ""
    }) + "\\n");
  } catch (e) {}
}

function parseWmSize(text) {
  const override = /Override size:\\s*(\\d+)x(\\d+)/i.exec(text);
  if (override) return { w: +override[1], h: +override[2] };
  const physical = /Physical size:\\s*(\\d+)x(\\d+)/i.exec(text);
  if (physical) return { w: +physical[1], h: +physical[2] };
  const plain = /(\\d+)x(\\d+)/.exec(text);
  if (plain) return { w: +plain[1], h: +plain[2] };
  return null;
}

function nextStart(buf, from) {
  const a = buf.indexOf(SC4, from);
  const b = buf.indexOf(SC3, from);
  if (a < 0 && b < 0) return null;
  if (a >= 0 && (b < 0 || a <= b)) return { pos: a, sc: 4 };
  if (b >= 0 && a >= 0 && a === b - 1) return { pos: a, sc: 4 };
  return { pos: b, sc: 3 };
}

function h264AnnexBToMp4(h264, W, H, seconds) {
  W = W || 1280;
  H = H || 720;
  const buf = Buffer.isBuffer(h264) ? h264 : Buffer.from(h264);
  const nals = [];
  let i = 0;
  while (i < buf.length - 3) {
    const st = nextStart(buf, i);
    if (!st) break;
    const start = st.pos + st.sc;
    const nx = nextStart(buf, start);
    const end = nx ? nx.pos : buf.length;
    if (end > start) nals.push(buf.subarray(start, end));
    i = nx ? nx.pos : buf.length;
  }
  if (!nals.length) return null;

  let sps = null, pps = null;
  const slices = [];
  for (const nal of nals) {
    const t = nal[0] & 0x1f;
    if (t === 7) sps = nal;
    else if (t === 8) pps = nal;
    else if (t === 5 || t === 1) slices.push(nal);
  }
  let firstIdr = -1;
  for (let i = 0; i < slices.length; i++) {
    if ((slices[i][0] & 0x1f) === 5) { firstIdr = i; break; }
  }
  if (!sps || !pps || firstIdr < 0) return null;
  const samples = slices.slice(firstIdr);
  const sync = [];
  for (let i = 0; i < samples.length; i++) {
    if ((samples[i][0] & 0x1f) === 5) sync.push(i + 1);
  }
  if (!sync.length) return null;

  function box(type, ...parts) {
    const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
    const size = Buffer.alloc(4);
    size.writeUInt32BE(8 + body.length, 0);
    return Buffer.concat([size, Buffer.from(type), body]);
  }
  function u32(n) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n >>> 0, 0);
    return b;
  }
  function u16(n) {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(n & 0xffff, 0);
    return b;
  }

  const avcC = Buffer.concat([
    Buffer.from([1, sps[1], sps[2], sps[3], 0xff, 0xe1]),
    u16(sps.length), sps,
    Buffer.from([1]),
    u16(pps.length), pps
  ]);
  const avc1 = box("avc1",
    Buffer.alloc(6), u16(1), Buffer.alloc(16),
    u16(W), u16(H),
    u32(0x00480000), u32(0x00480000),
    Buffer.alloc(4), u16(1), Buffer.alloc(32),
    u16(0x0018), u16(-1),
    box("avcC", avcC)
  );
  const stsd = box("stsd", u32(0), u32(1), avc1);
  const TIMESCALE = 30000;
  const n = samples.length;
  const dur = seconds > 0 ? seconds : CLIP_SECONDS;
  const totalDur = Math.max(n, Math.round(dur * TIMESCALE));
  const base = Math.floor(totalDur / n);
  const rem = totalDur - base * n;
  const stts = rem === 0
    ? box("stts", u32(0), u32(1), u32(n), u32(base))
    : box("stts", u32(0), u32(2), u32(n - 1), u32(base), u32(1), u32(base + rem));
  const stsc = box("stsc", u32(0), u32(1), u32(1), u32(samples.length), u32(1));
  const stsz = box("stsz", u32(0), u32(0), u32(samples.length),
    Buffer.concat(samples.map((s) => u32(4 + s.length))));
  const stco = box("stco", u32(0), u32(1), u32(0));
  const stss = box("stss", u32(0), u32(sync.length), Buffer.concat(sync.map(u32)));
  const stbl = box("stbl", stsd, stts, stsc, stsz, stco, stss);
  const minf = box("minf",
    box("vmhd", u32(1), u16(0), u16(0), u16(0), u16(0)),
    box("dinf", box("dref", u32(0), u32(1), box("url ", u32(1)))),
    stbl
  );
  const mdhd = box("mdhd", u32(0), u32(0), u32(0), u32(TIMESCALE), u32(totalDur), u32(0x55c40000));
  const hdlr = box("hdlr", u32(0), u32(0), Buffer.from("vide"), Buffer.alloc(12), Buffer.from("VideoHandler\\0"));
  const mdia = box("mdia", mdhd, hdlr, minf);
  const tkhd = box("tkhd",
    u32(0x00000003), u32(0), u32(0), u32(1), u32(0),
    u32(totalDur), Buffer.alloc(8),
    u16(0), u16(0), u16(0), u16(0),
    Buffer.from([0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0x40,0,0,0]),
    u32(W << 16), u32(H << 16)
  );
  const trak = box("trak", tkhd, mdia);
  const mvhd = box("mvhd",
    u32(0), u32(0), u32(0), u32(TIMESCALE), u32(totalDur),
    u32(0x00010000), u16(0x0100), u16(0), Buffer.alloc(8),
    Buffer.from([0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0x40,0,0,0]),
    u32(0), Buffer.alloc(24), u32(2)
  );
  const moov = box("moov", mvhd, trak);
  const mdat = box("mdat", Buffer.concat(samples.map((s) => Buffer.concat([u32(s.length), s]))));
  const ftyp = box("ftyp", Buffer.from("isom"), u32(0x200), Buffer.from("isomiso2avc1mp41"));
  const stcoRel = moov.indexOf(Buffer.from("stco"));
  if (stcoRel > 0) moov.writeUInt32BE(ftyp.length + moov.length + 8, stcoRel + 12);
  return Buffer.concat([ftyp, moov, mdat]);
}

function hasTokenLine(buf, token) {
  if (!token) return false;
  const lines = String(buf).replace(/\\r/g, "").split("\\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === token) return true;
  }
  return false;
}

function finishCollect(isError, reason) {
  if (!collecting) return;
  collecting = false;
  if (collectTimer) clearTimeout(collectTimer);
  collectTimer = null;
  const kind = collectKind;
  collectKind = "run";
  let text = outputBuffer.replace(/\\r/g, "");
  const token = collectToken;
  const cmd = lastRunCommand;
  const lines = text.split("\\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (token && line === token) break;
    if (token && line.indexOf(token) >= 0) {
      const echoAt = line.lastIndexOf("echo ");
      if (echoAt >= 0) line = line.slice(0, echoAt);
      else continue;
    }
    line = line.replace(/(?:^|\\s)(?:\\d+\\|)?[A-Za-z0-9._@-]+:\\S*\\s*[#$]\\s*$/, "");
    const t = line.trim();
    if (!t) continue;
    if (cmd && (t === cmd || t.endsWith(" " + cmd))) continue;
    out.push(line);
  }
  text = out.join("\\n").trim();
  collectToken = "";
  lastRunCommand = "";
  if (reason === "truncated") {
    isError = true;
    text = (text ? text + "\\n" : "") + "(output truncated)";
  } else if (reason === "timeout") {
    isError = true;
    text = (text ? text + "\\n" : "") + "(command timed out)";
  } else if (reason === "lost") {
    isError = true;
    text = (text ? text + "\\n" : "") + "(connection lost)";
  }
  if (kind === "complete") {
    const prefix = cmd || "";
    const cleaned = text
      .replace(/\\x1b\\[[0-9;?]*[A-Za-z]/g, "")
      .replace(/[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f]/g, "");
    const trailing = /\\s$/.test(prefix);
    const parts = prefix.trim().split(/\\s+/).filter(Boolean);
    const last = trailing ? "" : (parts.length ? parts[parts.length - 1] : "");
    const prefixSet = {};
    for (let i = 0; i < parts.length; i++) prefixSet[parts[i]] = true;
    const slash = last.lastIndexOf("/");
    const base = slash >= 0 ? last.slice(slash + 1) : last;
    const words = cleaned.split(/\\s+/).filter(Boolean);
    function looksLikePrompt(w) {
      if (/:\\/?$/.test(w)) return true;
      if (/[#$]$/.test(w)) return true;
      if (/^[A-Za-z0-9._-]+@\\S+:/.test(w)) return true;
      if (last && w.startsWith(last) && w.length > last.length && w.slice(last.length).indexOf(":") >= 0) return true;
      return false;
    }
    function matchesLast(w) {
      if (!last) return true;
      if (w === last || w === "./" + last) return false;
      if (w.startsWith(last) || w.startsWith("./" + last)) return true;
      if (base && base !== last && (w === base || w.startsWith(base) || w.startsWith("./" + base))) return true;
      return false;
    }
    let candidates = words.filter((w) => {
      if (w.indexOf("__ACADRC_") === 0) return false;
      if (looksLikePrompt(w)) return false;
      if (prefixSet[w]) return false;
      return matchesLast(w);
    });
    const seen = {};
    candidates = candidates.filter((w) => (seen[w] ? false : (seen[w] = true)));
    candidates.sort();
    post({
      type: "complete",
      prefix,
      result: "",
      candidates,
      isError: false
    });
    outputBuffer = "";
    return;
  }
  if (!cmd && !reason) {
    post({ type: "result", result: "", isError: false });
  } else {
    post({ type: "result", result: text || "", isError: !!isError });
  }
  outputBuffer = "";
}

function runExecOn(client, cmd, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!client) return reject(new Error("Not connected"));
    const timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    client.exec(cmd, { pty: false }, (err, s) => {
      if (err) { clearTimeout(timer); return reject(err); }
      const chunks = [];
      s.on("data", (d) => chunks.push(d));
      s.stderr.on("data", (d) => chunks.push(d));
      s.on("close", () => { clearTimeout(timer); resolve({ data: Buffer.concat(chunks) }); });
      s.on("error", (e) => { clearTimeout(timer); reject(e); });
    });
  });
}

function runExecStdout(client, cmd, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!client) return reject(new Error("Not connected"));
    const timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    client.exec(cmd, { pty: false }, (err, s) => {
      if (err) { clearTimeout(timer); return reject(err); }
      const chunks = [];
      s.on("data", (d) => chunks.push(d));
      s.stderr.on("data", () => {});
      s.on("close", (code) => {
        clearTimeout(timer);
        resolve({ data: Buffer.concat(chunks), code: code == null ? 0 : code });
      });
      s.on("error", (e) => { clearTimeout(timer); reject(e); });
    });
  });
}

function inputClient() {
  return aux || conn;
}

function findPngStart(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  return buf.indexOf(sig);
}

async function takeScreenshot(display) {
  const d = display === 1 ? 1 : 0;
  const now = new Date();
  const pad2 = (n) => String(n).padStart(2, "0");
  const stamp =
    String(now.getFullYear()) + "-" +
    pad2(now.getMonth() + 1) + "-" +
    pad2(now.getDate()) + "_" +
    pad2(now.getHours()) +
    pad2(now.getMinutes()) +
    pad2(now.getSeconds());
  const name = "screencap_" + stamp + "_" + d + ".png";
  try {
    const cmd = "screencap -d " + d + " -p";
    const { data } = await runExecStdout(inputClient(), cmd, 20000);
    if (!data || data.length < 32) {
      post({ type: "result", result: "Screenshot failed: empty output.", isError: true });
      return;
    }
    const off = findPngStart(data);
    const png = off >= 0 ? data.subarray(off) : data;
    if (png.length < 32 || png[0] !== 0x89 || png[1] !== 0x50) {
      post({ type: "result", result: "Screenshot failed: no PNG data received.", isError: true });
      return;
    }
    writeFileSync(join(SCRIPT_DIR, name), png);
    post({
      type: "result",
      result: "Screenshot saved: " + name,
      isError: false,
      image: png.toString("base64"),
      shot: name
    });
  } catch (e) {
    post({ type: "result", result: "Screenshot error: " + (e.message || String(e)) + ".", isError: true });
  }
}

async function detectSize() {
  try {
    const { data } = await runExecOn(conn, "wm size 2>/dev/null", 8000);
    const sz = parseWmSize(data.toString("utf8"));
    if (sz && sz.w > 0 && sz.h > 0) {
      devW = Math.max(16, sz.w - (sz.w % 16));
      devH = Math.max(16, sz.h - (sz.h % 16));
    }
  } catch (e) {}
}

function closeScreenExec() {
  const s = screenExec;
  screenExec = null;
  if (!s) return;
  try { s.close(); } catch (e) {}
  try { s.end(); } catch (e) {}
}

function killScreenPid() {
  const pid = screenPid;
  screenPid = 0;
  closeScreenExec();
  if (!pid || !conn) return;
  try { conn.exec("kill " + pid + " 2>/dev/null", () => {}); } catch (e) {}
}
function runScreenrecord(gen) {
  return new Promise((resolve, reject) => {
    if (!conn) return reject(new Error("Not connected"));
    const size = devW + "x" + devH;
    const cmd = "sh -c 'echo ACADRC_SR_PID=$$; exec screenrecord --output-format=h264 --time-limit " +
      CLIP_SECONDS + " --size " + size + " --bit-rate " + BITRATE + " -'";
    const timeoutMs = (CLIP_SECONDS + 6) * 1000;
    const timer = setTimeout(() => {
      killScreenPid();
      reject(new Error("timeout"));
    }, timeoutMs);
    conn.exec(cmd, { pty: false }, (err, s) => {
      if (err) { clearTimeout(timer); return reject(err); }
      if (gen !== screenGen) {
        clearTimeout(timer);
        try { s.close(); } catch (e) {}
        return reject(new Error("stopped"));
      }
      screenExec = s;
      const chunks = [];
      let head = Buffer.alloc(0);
      let pidParsed = false;
      const take = (d) => {
        if (gen !== screenGen) return;
        if (pidParsed) { chunks.push(d); return; }
        head = Buffer.concat([head, d]);
        const str = head.toString("utf8", 0, Math.min(head.length, 64));
        const m = /^ACADRC_SR_PID=(\\d+)\\r?\\n/.exec(str);
        if (m) {
          pidParsed = true;
          screenPid = parseInt(m[1], 10) || 0;
          const skip = Buffer.byteLength(m[0], "utf8");
          if (head.length > skip) chunks.push(head.subarray(skip));
          head = Buffer.alloc(0);
        } else if (head.length > 80) {
          pidParsed = true;
          chunks.push(head);
          head = Buffer.alloc(0);
        }
      };
      s.on("data", take);
      s.on("close", () => {
        clearTimeout(timer);
        if (screenExec === s) screenExec = null;
        if (screenPid) screenPid = 0;
        if (!pidParsed && head.length) chunks.push(head);
        resolve({ data: Buffer.concat(chunks) });
      });
      s.on("error", (e) => { clearTimeout(timer); reject(e); });
    });
  });
}
async function captureClip(gen) {
  if (!conn || !screenActive || screenBusy || gen !== screenGen) return;
  screenBusy = true;
  let data = null;
  try {
    const res = await runScreenrecord(gen);
    data = res && res.data;
  } catch (e) {
    screenBusy = false;
    if (String(e.message || e) === "stopped") return;
    screenFails += 1;
    if (screenFails === 1 || screenFails % 10 === 0) {
      post({ type: "result", result: "Screen capture error: " + (e.message || String(e)), isError: true });
    }
    if (screenActive && gen === screenGen) setTimeout(() => captureClip(gen), 200);
    return;
  }
  screenBusy = false;
  if (screenActive && gen === screenGen) setTimeout(() => captureClip(gen), 40);
  if (gen !== screenGen || !screenActive) return;
  if (data && data.length >= 400) {
    const mp4 = h264AnnexBToMp4(data, devW, devH);
    if (mp4 && mp4.length > 200) {
      screenFails = 0;
      const copy = mp4.buffer.slice(mp4.byteOffset, mp4.byteOffset + mp4.byteLength);
      post({ type: "screen", ts: Date.now(), w: devW, h: devH, video: copy });
      return;
    }
  }
  screenFails += 1;
  if (screenFails === 3 || screenFails % 10 === 0) {
    post({ type: "result", result: "Screen capture failed (" + screenFails + ")", isError: true });
  }
}

function makeVerifier(host) {
  return function (key) {
    const fp = fingerprintKey(key);
    if (!fp) return false;
    const prev = knownHosts[host];
    if (!prev) {
      knownHosts[host] = fp;
      post({ type: "hostKey", host, hash: fp });
      return true;
    }
    if (prev === fp) return true;
    knownHosts[host] = fp;
    post({ type: "hostKey", host, hash: fp, previous: prev });
    post({
      type: "result",
      result: "Warning: host key changed for " + host + ". New key trusted (" + fp + "). Previous: " + prev + ".",
      isError: true
    });
    return true;
  };
}

function sshOpts(host, port, username, password) {
  return {
    host,
    port: port || 22,
    username,
    password,
    readyTimeout: 12000,
    keepaliveInterval: 8000,
    keepaliveCountMax: 3,
    hostVerifier: makeVerifier(host)
  };
}

function announceLost(sid) {
  if (sid !== sessionId) return;
  if (announcedLost) return;
  announcedLost = true;
  screenActive = false;
  screenGen += 1;
  killScreenPid();
  if (collecting) finishCollect(true, "lost");
  clearParamToolCache();
  post({ type: "result", result: "Connection lost.", isError: true });
  postStatus(false, { reason: "lost" });
}

function noteAuxFallback() {
  if (auxFailAnnounced) return;
  auxFailAnnounced = true;
  post({ type: "result", result: "Input channel failed, using main SSH.", isError: true });
}

function openAux(opts) {
  if (auxTimer) { clearTimeout(auxTimer); auxTimer = null; }
  const c = new Client();
  auxTimer = setTimeout(() => {
    auxTimer = null;
    if (aux !== c) noteAuxFallback();
  }, 8000);
  c.on("ready", () => {
    if (auxTimer) { clearTimeout(auxTimer); auxTimer = null; }
    aux = c;
  });
  c.on("error", () => {
    if (aux === c) aux = null;
    noteAuxFallback();
  });
  c.on("close", () => {
    if (aux === c) {
      aux = null;
      noteAuxFallback();
    }
  });
  try { c.connect(opts); } catch (e) { noteAuxFallback(); }
}

function clearParamToolCache() {
  paramUsageText = "";
  paramMatchCache = {};
  paramDetailCache = {};
}

function getParamUsage() {
  if (paramUsageText) return Promise.resolve(paramUsageText);
  return runExecOn(conn, "param_tool 2>&1", 8000).then(function (res) {
    const text = res.data ? res.data.toString("utf8") : "";
    if (text && /valid commands are/i.test(text)) paramUsageText = text;
    return text;
  });
}

function getParamMatches(q) {
  const key = String(q || "").toLowerCase();
  if (Object.prototype.hasOwnProperty.call(paramMatchCache, key)) return Promise.resolve(paramMatchCache[key]);
  return runExecOn(conn, "param_tool PrintMatchedParams " + q + " 2>&1", 8000).then(function (res) {
    const text = res.data ? res.data.toString("utf8") : "";
    if (text) paramMatchCache[key] = text;
    return text;
  });
}

function getParamDetails(path) {
  const key = String(path || "").toLowerCase();
  if (Object.prototype.hasOwnProperty.call(paramDetailCache, key)) return Promise.resolve(paramDetailCache[key]);
  return runExecOn(conn, "param_tool DetailedPrintMatchedParams " + path + " 2>&1", 8000).then(function (res) {
    const text = res.data ? res.data.toString("utf8") : "";
    if (text) paramDetailCache[key] = text;
    return text;
  });
}

function parseParamToolCommands(text) {
  const lines = String(text || "").replace(/\\r/g, "").split("\\n");
  const cmds = [];
  const seen = {};
  let inList = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/valid commands are/i.test(line)) { inList = true; continue; }
    if (!inList) continue;
    const m = /^\\s+([A-Za-z][A-Za-z0-9_]*)/.exec(line);
    if (!m || seen[m[1]]) continue;
    seen[m[1]] = true;
    cmds.push(m[1]);
  }
  return cmds;
}

function paramToolTakesMatchArg(text, name) {
  const lines = String(text || "").replace(/\\r/g, "").split("\\n");
  const re = new RegExp("^\\\\s+" + name + "(?:\\\\s|<|$)", "i");
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i]) && (/full path/i.test(lines[i]) || /string/i.test(lines[i]))) return true;
  }
  return false;
}

function paramToolTakesValue(text, name) {
  const lines = String(text || "").replace(/\\r/g, "").split("\\n");
  const re = new RegExp("^\\\\s+" + name + "(?:\\\\s|<|$)", "i");
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i]) && /new value/i.test(lines[i])) return true;
  }
  return false;
}

function parseParamToolDetails(text) {
  const lines = String(text || "").replace(/\\r/g, "").split("\\n");
  const items = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t) continue;
    const eq = /^([A-Za-z0-9_./:-]+)=(.*)$/.exec(t);
    if (eq && t.indexOf(" ") < 0) {
      cur = { path: eq[1], current: eq[2], enums: null, range: null, maxLen: null };
      items.push(cur);
      continue;
    }
    if (!cur) continue;
    const en = /^Enum options:\\s*(.*)$/i.exec(t);
    if (en) {
      cur.enums = en[1].trim().split(/\\s+/).filter(Boolean);
      continue;
    }
    const rg = /^Range:\\s*\\[(-?\\d+)\\s*->\\s*(-?\\d+)\\]/i.exec(t);
    if (rg) {
      cur.range = { min: Number(rg[1]), max: Number(rg[2]) };
      continue;
    }
    const ms = /^MaxStrLen:\\s*(\\d+)/i.exec(t);
    if (ms) { cur.maxLen = Number(ms[1]); continue; }
    const df = /^Default:\\s*(.*)$/i.exec(t);
    if (df) cur.def = df[1].trim();
  }
  return items;
}

function paramToolValueResult(text, path, partial) {
  const items = parseParamToolDetails(text);
  const want = String(path || "").toLowerCase();
  let item = null;
  for (let i = 0; i < items.length; i++) {
    if (items[i].path.toLowerCase() === want) { item = items[i]; break; }
  }
  const pl = String(partial || "").toLowerCase();
  const lines = [];
  let cands = [];
  let valueOk = true;
  if (!item) return { cands: cands, note: "", valueOk: true };
  if (item.enums && item.enums.length) {
    cands = pl
      ? item.enums.filter(function (c) { return c.toLowerCase().indexOf(pl) === 0 && c.toLowerCase() !== pl; })
      : item.enums.slice();
    lines.push("Enum: " + item.enums.join(" "));
    valueOk = !pl || item.enums.some(function (c) { return c.toLowerCase() === pl; }) || cands.length > 0;
    if (!cands.length) cands = item.enums.slice();
  } else if (item.range) {
    lines.push("Range: " + item.range.min + ".." + item.range.max);
    if (pl && !/^-?\\d+$/.test(pl)) valueOk = false;
    else if (pl) {
      const n = Number(pl);
      if (n < item.range.min || n > item.range.max) valueOk = false;
    }
  } else if (item.maxLen != null) {
    lines.push("Max length: " + item.maxLen);
    if (pl && pl.length > item.maxLen) valueOk = false;
  }
  if (item.def != null) lines.push("Default: " + item.def);
  if (item.current != null && item.current !== "") lines.push("Current: " + item.current);
  return { cands: cands, note: lines.join("\\n"), valueOk: valueOk };
}

function parseParamToolMatches(text, query) {
  const lines = String(text || "").replace(/\\r/g, "").split("\\n");
  const out = [];
  const seen = {};
  const q = String(query || "");
  const ql = q.toLowerCase();
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t) continue;
    if (/valid commands are/i.test(t) || /^usage is/i.test(t)) continue;
    if (t.indexOf("__ACADRC_") === 0) continue;
    if (/^[A-Za-z0-9._-]+@\\S+:/.test(t)) continue;
    const words = t.split(/\\s+/);
    for (let j = 0; j < words.length; j++) {
      let w = words[j].replace(/[,;]+$/g, "");
      const eq = w.indexOf("=");
      if (eq >= 0) w = w.slice(0, eq);
      if (!w || w === q) continue;
      if (w.toLowerCase().indexOf(ql) < 0) continue;
      if (!/[\\/.]/.test(w) && w.length < 4) continue;
      if (seen[w]) continue;
      seen[w] = true;
      out.push(w);
    }
  }
  out.sort();
  return out;
}

function interactiveName(command) {
  const t = String(command || "").trim();
  if (!t) return "";
  const parts = t.split(/\\s+/);
  let i = 0;
  if ((parts[0] || "").toLowerCase() === "sudo") i = 1;
  const raw = parts[i] || "";
  const base = raw.split("/").pop().toLowerCase();
  if (!base) return "";
  const rest = parts.slice(i + 1);
  const always = {
    more:1, less:1, most:1, view:1, vi:1, vim:1, nvim:1, nano:1, emacs:1, pico:1,
    pager:1, top:1, htop:1, iotop:1, watch:1, man:1, info:1, ftp:1, sftp:1, telnet:1,
    tmux:1, screen:1, read:1
  };
  if (always[base]) return base;
  const repl = {
    python:1, python3:1, node:1, nodejs:1, irb:1, lua:1, php:1,
    bash:1, sh:1, zsh:1, ksh:1, fish:1, sqlite3:1, mysql:1, psql:1
  };
  if (!repl[base]) return "";
  if (rest.length === 0) return base;
  if ((base === "python" || base === "python3") && rest[0] === "-i") return base;
  if ((base === "node" || base === "nodejs") && rest[0] === "-i") return base;
  return "";
}

self.onmessage = (event) => {
  const msg = event.data;

  if (msg.type === "connect") {
    const { host, port, username, password } = msg;
    currentHost = host;
    knownHosts = msg.knownHosts && typeof msg.knownHosts === "object" ? { ...msg.knownHosts } : {};
    sessionId += 1;
    const sid = sessionId;
    announcedLost = false;
    screenGen += 1;
    screenActive = false;
    screenPid = 0;
    auxFailAnnounced = false;
    if (auxTimer) { clearTimeout(auxTimer); auxTimer = null; }
    devW = 1280;
    devH = 720;
    if (collectTimer) { clearTimeout(collectTimer); collectTimer = null; }
    killScreenPid();
    if (stream) try { stream.end(); } catch {}
    if (conn) try { conn.end(); } catch {}
    if (aux) try { aux.end(); } catch {}
    stream = null;
    conn = new Client();
    aux = null;
    outputBuffer = ""; collecting = false; collectToken = "";
    const opts = sshOpts(host, port, username, password);
    let ready = false;
    post({ type: "result", result: "SSH handshake to " + host + ":" + (port || 22) + "...", isError: false });

    conn.on("ready", () => {
      if (sid !== sessionId) return;
      ready = true;
      announcedLost = false;
      conn.shell({ term: "dumb" }, (err, s) => {
        if (sid !== sessionId) {
          try { if (s) s.close(); } catch {}
          return;
        }
        if (err) {
          post({ type: "result", result: "Shell error: " + err.message + ".", isError: true });
          return;
        }
        stream = s;
        stream.on("data", (d) => {
          if (!collecting) return;
          outputBuffer += d.toString();
          if (outputBuffer.length > MAX_OUTPUT) {
            outputBuffer = outputBuffer.slice(0, MAX_OUTPUT);
            finishCollect(true, "truncated");
            return;
          }
          if (collectToken && hasTokenLine(outputBuffer, collectToken)) finishCollect(false);
        });
        stream.on("close", () => { if (stream === s) stream = null; });
        try { stream.write("stty -echo 2>/dev/null\\n"); } catch (e) {}
        post({ type: "result", result: "Connected.", isError: false, w: devW, h: devH });
        postStatus(true);
        detectSize().then(() => {
          if (sid !== sessionId) return;
          post({ type: "result", result: "Display " + devW + "x" + devH + ".", isError: false, w: devW, h: devH });
          openAux(opts);
        }).catch(() => {
          if (sid === sessionId) openAux(opts);
        });
      });
    });
    conn.on("error", (err) => {
      if (sid !== sessionId) return;
      if (ready) { announceLost(sid); return; }
      post({ type: "result", result: "Connection error: " + (err.message || String(err)) + ".", isError: true });
    });
    conn.on("close", () => {
      if (sid !== sessionId) return;
      if (ready) announceLost(sid);
    });
    try { conn.connect(opts); } catch (e) {
      post({ type: "result", result: "Connection error: " + (e.message || String(e)) + ".", isError: true });
    }
  }

  if (msg.type === "run") {
    const command = String(msg.command || "");
    if (/[\\r\\n]/.test(command)) {
      post({ type: "result", result: "Command rejected: newline not allowed.", isError: true });
      return;
    }
    const blocked = interactiveName(command);
    if (blocked) {
      post({ type: "result", result: "Command rejected: interactive command not allowed (" + blocked + ").", isError: true });
      return;
    }
    if (!stream) {
      post({ type: "result", result: "Not connected.", isError: true });
      return;
    }
    if (collecting) {
      post({ type: "result", result: "Busy.", isError: true });
      return;
    }
    if (/^param_tool\\s+/i.test(command)) paramDetailCache = {};
    outputBuffer = "";
    collecting = true;
    lastRunCommand = command;
    collectKind = "run";
    collectToken = "__ACADRC_" + Date.now().toString(36) + "__";
    if (collectTimer) clearTimeout(collectTimer);
    stream.write(command + "\\n");
    stream.write("echo " + collectToken + "\\n");
    collectTimer = setTimeout(() => finishCollect(true, "timeout"), 30000);
  }

  if (msg.type === "complete") {
    const command = String(msg.command || "");
    if (/[\\r\\n]/.test(command)) {
      post({ type: "complete", prefix: command, candidates: [], result: "Command rejected: newline not allowed.", isError: true });
      return;
    }
    if (!stream) {
      post({ type: "complete", prefix: command, candidates: [], result: "Not connected.", isError: true });
      return;
    }
    if (collecting) {
      post({ type: "complete", prefix: command, candidates: [], result: "Busy.", isError: true });
      return;
    }
    const trimmed = command.trim();
    const tokens = trimmed.split(/\\s+/);
    const trailingSpace = /\\s$/.test(command);
    if (tokens[0] === "param_tool" && tokens.length === 3 && !trailingSpace && tokens[2].length >= 3) {
      const sub = tokens[1];
      const partial = tokens[2];
      const q = partial.replace(/[^A-Za-z0-9_./:-]/g, "");
      if (q.length >= 3) {
        const seq = ++paramCompleteSeq;
        getParamUsage().then(function (usage) {
          if (seq !== paramCompleteSeq) return;
          if (!paramToolTakesMatchArg(usage, sub)) {
            post({ type: "complete", prefix: command, result: "", candidates: [], isError: false });
            return;
          }
          return getParamMatches(q).then(function (text) {
            if (seq !== paramCompleteSeq) return;
            let cands = parseParamToolMatches(text, q);
            if (q.indexOf("/") >= 0) {
              const ql = q.toLowerCase();
              cands = cands.filter(function (c) { return c.toLowerCase().indexOf(ql) === 0; });
            }
            if (!cands.length && q.indexOf("/") >= 0 && paramToolTakesValue(usage, sub)) {
              return getParamDetails(q).then(function (dtext) {
                if (seq !== paramCompleteSeq) return;
                const info = paramToolValueResult(dtext, q, "");
                post({
                  type: "complete",
                  prefix: command,
                  result: info.note,
                  candidates: info.cands,
                  isError: false,
                  valueOk: true,
                  noAuto: true
                });
              });
            }
            post({ type: "complete", prefix: command, result: "", candidates: cands, isError: !cands.length });
          });
        }).catch(function (e) {
          if (seq !== paramCompleteSeq) return;
          post({ type: "complete", prefix: command, candidates: [], result: "param_tool: " + (e.message || String(e)), isError: true });
        });
        return;
      }
    }
    if (tokens[0] === "param_tool" && ((tokens.length === 3 && trailingSpace) || (tokens.length === 4 && !trailingSpace))) {
      const sub = tokens[1];
      const path = String(tokens[2] || "").replace(/[^A-Za-z0-9_./:-]/g, "");
      const partial = tokens.length === 4 ? tokens[3] : "";
      if (path) {
        const seq = ++paramCompleteSeq;
        runExecOn(conn, "param_tool 2>&1", 8000).then(function (usageRes) {
          if (seq !== paramCompleteSeq) return;
          const usage = usageRes.data ? usageRes.data.toString("utf8") : "";
          if (!paramToolTakesValue(usage, sub)) {
            post({ type: "complete", prefix: command, result: "", candidates: [], isError: false });
            return;
          }
          return getParamDetails(path).then(function (text) {
            if (seq !== paramCompleteSeq) return;
            const info = paramToolValueResult(text, path, partial);
            post({
              type: "complete",
              prefix: command,
              result: info.note,
              candidates: info.cands,
              isError: false,
              valueOk: info.valueOk,
              noAuto: true
            });
          });
        }).catch(function (e) {
          if (seq !== paramCompleteSeq) return;
          post({ type: "complete", prefix: command, candidates: [], result: "param_tool: " + (e.message || String(e)), isError: true });
        });
        return;
      }
    }
    if (tokens[0] === "param_tool" && (tokens.length === 1 || (tokens.length === 2 && !trailingSpace))) {
      const partial = tokens.length > 1 ? tokens[tokens.length - 1] : "";
      const seq = ++paramCompleteSeq;
      getParamUsage().then(function (text) {
        if (seq !== paramCompleteSeq) return;
        const cmds = parseParamToolCommands(text);
        const cands = partial
          ? cmds.filter(function (c) {
              const cl = c.toLowerCase();
              const pl = partial.toLowerCase();
              return cl.indexOf(pl) === 0 && cl !== pl;
            })
          : cmds.slice();
        post({ type: "complete", prefix: command, result: "", candidates: cands, isError: !cmds.length });
      }).catch(function (e) {
        if (seq !== paramCompleteSeq) return;
        post({ type: "complete", prefix: command, candidates: [], result: "param_tool: " + (e.message || String(e)), isError: true });
      });
      return;
    }
    if (tokens.length === 1 && !trailingSpace && "param_tool".indexOf(tokens[0].toLowerCase()) === 0 && tokens[0].toLowerCase() !== "param_tool") {
      post({ type: "complete", prefix: command, result: "", candidates: ["param_tool"], isError: false });
      return;
    }
    if (tokens[0] === "param_tool") {
      post({ type: "complete", prefix: command, result: "", candidates: [], isError: false });
      return;
    }
    outputBuffer = "";
    collecting = true;
    lastRunCommand = command;
    collectKind = "complete";
    collectToken = "__ACADRC_" + Date.now().toString(36) + "__";
    if (collectTimer) clearTimeout(collectTimer);
    try { stream.write("\\x15"); } catch (e) {}
    try { stream.write(command); } catch (e) {}
    try { stream.write("\\t\\t"); } catch (e) {}
    collectTimer = setTimeout(() => finishCollect(true, "timeout"), 8000);
    setTimeout(() => {
      if (!collecting || collectKind !== "complete") return;
      try { stream.write("\\x15"); } catch (e) {}
      try { stream.write("echo " + collectToken + "\\n"); } catch (e) {}
    }, 900);
  }

  if (msg.type === "input") {
    if (!inputClient()) return;
    runExecOn(inputClient(), msg.command + " 2>/dev/null", 5000).catch(() => {});
  }

  if (msg.type === "screenshot") {
    if (!inputClient()) {
      post({ type: "result", result: "Not connected.", isError: true });
      return;
    }
    takeScreenshot(msg.display);
  }

  if (msg.type === "startScreen") {
    if (!conn) return;
    screenGen += 1;
    screenActive = true;
    screenBusy = false;
    captureClip(screenGen);
  }

  if (msg.type === "stopScreen") {
    screenGen += 1;
    screenActive = false;
    screenBusy = false;
    killScreenPid();
  }

  if (msg.type === "disconnect") {
    sessionId += 1;
    announcedLost = true;
    screenActive = false;
    screenGen += 1;
    killScreenPid();
    if (collecting) finishCollect(true, "lost");
    if (auxTimer) { clearTimeout(auxTimer); auxTimer = null; }
    if (stream) try { stream.end(); } catch {}
    if (conn) try { conn.end(); } catch {}
    if (aux) try { aux.end(); } catch {}
    stream = null; conn = null; aux = null;
    clearParamToolCache();
    post({ type: "result", result: "Disconnected.", isError: false });
    postStatus(false, { reason: "disconnect" });
  }
};

post({ type: "result", result: "Worker ready.", isError: false });
`;
if (IS_WORKER) {
  globalThis.Client = Client;
  globalThis.writeFileSync = writeFileSync;
  globalThis.renameSync = renameSync;
  globalThis.unlinkSync = unlinkSync;
  globalThis.readFileSync = readFileSync;
  globalThis.readdirSync = readdirSync;
  globalThis.join = join;
  globalThis.createHash = createHash;
  (0, eval)(workerCode);
  await new Promise(() => {});
}
worker = new Worker(pathToFileURL(SCRIPT_PATH).href, {
  type: "module",
  env: {
    ...process.env,
    ACADRC_WORKER: "1",
    ACADRC_SCRIPT_DIR: SCRIPT_DIR,
    ACADRC_RESULT_FILE: RESULT_FILE,
    ACADRC_SCREEN_FILE: SCREEN_FILE
  }
});
worker.onerror = (e) => {
  ERR("worker error: " + (e?.message || e));
  emitToUi({ type: "result", result: "Worker error: " + (e?.message || String(e)), isError: true });
};
worker.addEventListener("error", (e) => {
  ERR("worker error event: " + (e?.message || e));
});
worker.onmessage = (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "result") {
    if (msg.isError || (msg.result != null && String(msg.result).length)) {
      LOG("worker: " + msg.result);
      emitToUi({
        type: "result",
        result: msg.result,
        isError: !!msg.isError,
        w: msg.w,
        h: msg.h,
        image: mode === "webview" ? "" : (msg.image || ""),
        shot: msg.shot || ""
      });
    } else if (msg.w && msg.h) {
      emitToUi({ type: "result", result: "", isError: false, w: msg.w, h: msg.h });
    }
  } else if (msg.type === "screen") {
    const raw = msg.video instanceof ArrayBuffer
      ? new Uint8Array(msg.video)
      : msg.video instanceof Uint8Array
        ? msg.video
        : new Uint8Array(msg.video || []);
    const packed = packScreen(msg.w || 1280, msg.h || 720, msg.ts || Date.now(), raw);
    emitToUi({
      type: "screen",
      w: msg.w,
      h: msg.h,
      ts: msg.ts,
      video: Buffer.from(raw).toString("base64")
    }, packed);
  } else if (msg.type === "hostKey") {
    if (msg.host && msg.hash) {
      try { rememberHostKey(msg.host, msg.hash); } catch (e) { ERR("persist hostKey failed — " + (e?.message || e)); }
    }
    emitToUi(msg);
  } else if (msg.type === "complete") {
    emitToUi({
      type: "complete",
      prefix: msg.prefix || "",
      result: msg.result || "",
      candidates: Array.isArray(msg.candidates) ? msg.candidates : [],
      isError: !!msg.isError,
      valueOk: msg.valueOk,
      noAuto: !!msg.noAuto
    });
  } else if (msg.type === "status") {
    if (msg.connected && lastConnectAttempt) {
      try { rememberSuccessfulConnection(lastConnectAttempt); } catch (e) {
        ERR("remember connection failed — " + (e?.message || e));
      }
      lastConnectAttempt = null;
      emitToUi({ type: "recent", recent: hostListFromMap(savedHosts) });
    }
    emitToUi(msg);
  }
};

const DIAL_PAD = [
  [{ show: "1", cmd: "1" }, { show: "2", cmd: "2" }, { show: "3", cmd: "3" }],
  [{ show: "4", cmd: "4" }, { show: "5", cmd: "5" }, { show: "6", cmd: "6" }],
  [{ show: "7", cmd: "7" }, { show: "8", cmd: "8" }, { show: "9", cmd: "9" }],
  [{ show: "*", cmd: "STAR" }, { show: "0", cmd: "0" }, { show: "#", cmd: "POUND" }]
];

const DIAL_VOL = ["VOLUMEUP", "VOLUMEDOWN", "MUTE", "HEADSET", "SPEAKER"];

const DIAL_LEFT = [
  ["CANCEL", "UP", "MENU"],
  ["LEFT", "OK", "RIGHT"],
  ["HOME", "DOWN", "SELECT"]
];

const DIAL_SIDE = ["VOICEMAIL", "CONTACTS", "REDIAL", "TRANSFER", "HOLD"];
const SOFT_KEYS = ["BTN_1", "BTN_2", "BTN_3", "BTN_4", "HOOK"];

const KEYEVENT_ROWS = [
  ["Enter", "Bksp", "Back", "Tab"],
  ["Up", "Down", "Left", "Right"],
  ["Vol+", "Vol-", "Mute"]
];

const KEYEVENT_MAP = {
  "Enter": "KEYCODE_ENTER",
  "Bksp": "KEYCODE_DEL",
  "Back": "KEYCODE_BACK",
  "Tab": "KEYCODE_TAB",
  "Up": "KEYCODE_DPAD_UP",
  "Down": "KEYCODE_DPAD_DOWN",
  "Left": "KEYCODE_DPAD_LEFT",
  "Right": "KEYCODE_DPAD_RIGHT",
  "Vol+": "KEYCODE_VOLUME_UP",
  "Vol-": "KEYCODE_VOLUME_DOWN",
  "Mute": "KEYCODE_MUTE"
};
function buildHtml(opts) {
  const transport = opts.transport;
  const wsPort = opts.wsPort || 8765;
  const useWs = transport === "ws";

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>${APP_TITLE}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    :root {
      --btn-h: 28px; --btn-gap: 4px; --row-gap: 6px;
      --action-btn-w: 56px;
      --action-font: 0.68rem;
      --panel-bg: #11111b; --btn-bg: #313244; --border: #45475a;
      --bg: #1e1e2e;
      --accent: #a6e3a1; --accent-text: #1e1e2e;
      --cluster-h: calc(var(--btn-h) * 5 + var(--btn-gap) * 4);
    }
    body {
      font-family: system-ui, -apple-system, sans-serif;
      background: var(--bg); color: #cdd6f4;
      height: 100vh; display: flex; flex-direction: column;
      padding: 10px; gap: 8px;
    }
    .main-row { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: row; gap: 10px; }
    .sidebar {
      flex: 0 0 148px; width: 148px; max-width: 148px;
      display: flex; flex-direction: column; gap: var(--btn-gap); min-height: 0;
    }
    .sidebar label { display: block; font-size: 0.62rem; color: #a6adc8; margin-bottom: 2px; }
    .sidebar input {
      width: 100%; height: var(--btn-h); min-height: var(--btn-h); max-height: var(--btn-h);
      padding: 0 7px; border-radius: 6px;
      border: 1px solid var(--border); background: var(--btn-bg); color: #cdd6f4;
      font-size: 0.78rem; line-height: var(--btn-h);
    }
    .sidebar input:focus { outline: none; border-color: #89b4fa; }
    .host-combo { position: relative; }
    .host-combo input { padding-right: 28px; }
    .host-combo .drop-btn {
      position: absolute; right: 2px; bottom: 0;
      width: var(--btn-h); height: var(--btn-h);
      border: none; border-radius: 6px; background: transparent; color: #a6adc8;
      cursor: pointer; font-size: 0.7rem;
      display: inline-flex; align-items: center; justify-content: center;
    }
    .host-combo .drop-btn:hover { color: #cdd6f4; background: #45475a; }
    .host-menu {
      display: none; position: absolute; left: 0; right: 0; top: 100%;
      margin-top: 4px; max-height: 180px; overflow-y: auto; background: var(--btn-bg);
      border: 1px solid var(--border); border-radius: 8px; z-index: 60;
    }
    .host-menu.open { display: block; }
    .host-menu div {
      padding: 7px 8px; font-size: 0.72rem; color: #cdd6f4; cursor: pointer;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .host-menu div:hover { background: #45475a; color: #89b4fa; }
    .host-menu .empty { color: #6c7086; cursor: default; }
    .sidebar .actions { display: flex; flex-direction: column; gap: var(--btn-gap); margin-top: 2px; }
    .sidebar .actions button {
      width: 100%; height: var(--btn-h); min-height: var(--btn-h); max-height: var(--btn-h);
      padding: 0 6px; border: none; border-radius: 6px; font-weight: 600; font-size: var(--action-font);
      cursor: pointer; line-height: 1; display: inline-flex; align-items: center; justify-content: center;
      background: var(--accent); color: var(--accent-text);
    }
    .sidebar .actions button:hover:not(:disabled) { background: #94d3a2; }
    .sidebar .actions button:disabled {
      background: var(--accent); color: var(--accent-text); opacity: 0.4; cursor: not-allowed;
    }
    .preview-col { flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
    .screen-box {
      flex: 1; min-height: 160px; background: var(--panel-bg); border: 1px solid #313244;
      border-radius: 10px; overflow: hidden; cursor: crosshair; touch-action: none;
    }
    #view { width: 100%; height: 100%; display: block; background: var(--panel-bg); }
    .hid { position: fixed; left: -9999px; top: 0; width: 160px; height: 90px; opacity: 0; pointer-events: none; }

    .keypad {
      flex: 0 0 auto;
      display: grid;
      grid-template-columns: 1fr auto;
      grid-template-rows: auto auto;
      grid-template-areas: "output right" "cmd text";
      gap: var(--row-gap) 10px;
      background: var(--panel-bg); border: 1px solid #313244; border-radius: 10px; padding: 8px;
      align-items: stretch;
    }
    #output {
      grid-area: output; min-height: 0; height: 100%;
      max-height: calc(var(--cluster-h) + var(--btn-h) + var(--row-gap));
      overflow-y: auto; background: #181825; border: 1px solid #313244; border-radius: 8px;
      padding: 8px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.75rem; white-space: pre-wrap; color: #a6e3a1;
      scrollbar-width: auto; scrollbar-color: #45475a #181825;
    }
    #output mark.find-hl {
      background: #585b70; color: #cdd6f4; border-radius: 2px; padding: 0 1px;
    }
    #output mark.find-hl.active {
      background: #f9e2af; color: #1e1e2e; outline: 1px solid #fab387;
    }
    #output .shot-preview { margin: 4px 0 8px; }
    #output .shot-preview img {
      display: block; max-width: 100%; max-height: 120px; object-fit: contain;
      border: 1px solid #313244; border-radius: 6px; background: #11111b;
    }
    #output::-webkit-scrollbar { width: 14px; height: 14px; }
    #output::-webkit-scrollbar-track { background: #181825; border-radius: 8px; }
    #output::-webkit-scrollbar-thumb {
      background: #45475a; border-radius: 8px; border: 2px solid #181825;
    }
    #output::-webkit-scrollbar-thumb:hover { background: #585b70; }
    #output::-webkit-scrollbar-corner { background: #181825; }

    .key-right-top {
      grid-area: right; display: flex; flex-direction: column; gap: var(--row-gap); align-items: center;
    }
    .key-extra {
      display: flex; flex-wrap: nowrap; gap: var(--btn-gap);
      align-items: center; justify-content: center; width: 100%;
      height: var(--btn-h); min-height: var(--btn-h);
    }
    .dial-cluster {
      display: flex; flex-direction: row; align-items: stretch;
      gap: var(--btn-gap); flex: 0 0 auto; align-self: center; height: var(--cluster-h);
    }
    .dial-pad {
      display: grid; grid-template-columns: repeat(3, 42px);
      grid-template-rows: repeat(4, 1fr); gap: var(--btn-gap); flex: 0 0 auto; height: 100%;
    }
    .dial-left {
      display: grid; grid-template-columns: repeat(3, 52px);
      grid-template-rows: repeat(3, 1fr); gap: var(--btn-gap); flex: 0 0 auto; height: 100%;
    }
    .dial-vol, .dial-side, .soft-keys {
      display: flex; flex-direction: column; gap: var(--btn-gap);
      width: 88px; flex: 0 0 88px; height: 100%;
    }
    .dial-vol .key, .dial-side .key, .soft-keys .key {
      flex: 0 0 var(--btn-h);
      height: var(--btn-h); min-height: var(--btn-h); max-height: var(--btn-h);
      width: 100%; font-size: 0.58rem; padding: 0 3px;
    }
    .dial-left .key, .dial-pad .key {
      width: 100%; height: 100%; min-height: 0; min-width: 0; max-height: none;
      font-size: 0.62rem; padding: 0 2px;
    }
    .dial-pad .key { font-size: 0.95rem; font-weight: 700; }
    .key {
      height: var(--btn-h); min-height: var(--btn-h); max-height: var(--btn-h);
      padding: 0 7px; min-width: 40px;
      background: var(--btn-bg); color: #cdd6f4; border: 1px solid var(--border);
      border-radius: 5px; font-size: 0.72rem; font-weight: 600; cursor: pointer; user-select: none;
      display: inline-flex; align-items: center; justify-content: center; line-height: 1;
    }
    .key:hover { background: #45475a; border-color: #89b4fa; }
    .key:active { background: #89b4fa; color: #1e1e2e; }
    .key:disabled { opacity: 0.4; cursor: not-allowed; }
    .key.send-btn {
      background: var(--accent); color: var(--accent-text);
      width: var(--action-btn-w); min-width: var(--action-btn-w); max-width: var(--action-btn-w);
      font-size: var(--action-font); font-weight: 600; border-color: var(--accent);
      flex: 0 0 var(--action-btn-w);
    }
    .key.send-btn:hover { background: #94d3a2; border-color: #94d3a2; color: var(--accent-text); }

    .cmdrow {
      grid-area: cmd; display: flex; gap: var(--btn-gap); align-items: center;
      height: var(--btn-h); min-height: var(--btn-h); max-height: var(--btn-h);
      align-self: center; position: relative;
    }
    .key-text {
      grid-area: text; display: flex; flex-wrap: nowrap; gap: var(--btn-gap);
      align-items: center; width: 100%;
      height: var(--btn-h); min-height: var(--btn-h); max-height: var(--btn-h); align-self: center;
    }
    .text-wrap {
      position: relative; flex: 1 1 auto; width: auto; min-width: 0;
      height: var(--btn-h); min-height: var(--btn-h); max-height: var(--btn-h);
    }
    .text-wrap input {
      width: 100%; height: var(--btn-h); min-height: var(--btn-h); max-height: var(--btn-h);
      padding: 0 44px 0 10px; border-radius: 6px;
      border: 1px solid var(--border); background: var(--btn-bg); color: #cdd6f4;
      font-size: 0.75rem; line-height: var(--btn-h);
    }
    .text-wrap input:disabled { opacity: 0.5; }
    .text-wrap .vis-toggle {
      position: absolute; right: 8px; top: 50%; transform: translateY(-50%);
      border: none; background: transparent; color: #89b4fa; font-size: 0.62rem;
      font-weight: 600; cursor: pointer; padding: 0; text-decoration: underline;
      text-underline-offset: 2px; height: var(--btn-h); line-height: var(--btn-h);
    }
    .text-wrap .vis-toggle:disabled { color: #6c7086; cursor: not-allowed; text-decoration: none; }
    .text-wrap .vis-toggle:hover:not(:disabled) { color: #b4befe; }

    .cmd-combo { flex: 1; position: relative; display: flex; min-width: 0; height: var(--btn-h); }
    .cmd-field {
      position: relative; flex: 1; display: flex; min-width: 0;
      height: var(--btn-h); min-height: var(--btn-h); max-height: var(--btn-h);
      border-radius: 6px; border: 1px solid var(--border); background: var(--btn-bg);
    }
    .cmd-field:focus-within { border-color: #89b4fa; }
    .cmd-field.value-warn { border-color: #f38ba8; }
    .cmd-hint {
      display: none; position: absolute; left: 0; bottom: 100%; margin-bottom: 4px;
      max-width: 100%; padding: 6px 8px; background: #1e1e2e; color: #cdd6f4;
      border: 1px solid var(--border); border-radius: 6px; font-size: 0.7rem;
      line-height: 1.35; white-space: pre; z-index: 40; pointer-events: none;
      box-shadow: 0 4px 16px rgba(0,0,0,0.4);
    }
    .cmd-hint.open { display: block; }
    .cmd-suggest {
      position: absolute; left: 0; right: 36px; top: 0; bottom: 0;
      padding: 0 0 0 10px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.75rem; line-height: var(--btn-h);
      white-space: pre; overflow: hidden; pointer-events: none;
      z-index: 0;
    }
    .cmd-suggest .typed { color: transparent; }
    .cmd-suggest .rest { color: #6c7086; }
    .cmd-combo input {
      flex: 1; width: 100%; position: relative; z-index: 1;
      height: var(--btn-h); min-height: var(--btn-h); max-height: var(--btn-h);
      padding: 0 36px 0 10px; border-radius: 6px;
      border: none; background: transparent; color: #cdd6f4;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.75rem; line-height: var(--btn-h);
    }
    .cmd-combo input:focus { outline: none; }
    .cmd-combo .drop-btn {
      position: absolute; right: 2px; top: 50%; transform: translateY(-50%);
      width: var(--btn-h); height: var(--btn-h); min-height: var(--btn-h);
      border: none; border-radius: 6px; background: transparent; color: #a6adc8;
      cursor: pointer; font-size: 0.7rem; line-height: 1;
      display: inline-flex; align-items: center; justify-content: center;
      z-index: 3;
    }
    .cmd-combo .drop-btn:hover { color: #cdd6f4; background: #45475a; }
        .cmd-menu {
      display: none; position: absolute; left: 0; right: 0; width: 100%; bottom: 100%;
      margin-bottom: 4px; max-height: 180px; overflow-y: auto; background: var(--btn-bg);
      border: 1px solid var(--border); border-radius: 8px; z-index: 50;
      box-shadow: 0 4px 16px rgba(0,0,0,0.4); scrollbar-width: auto;
      scrollbar-color: #45475a var(--btn-bg);
    }
    .cmd-menu.open { display: block; }
    .cmd-menu::-webkit-scrollbar { width: 14px; }
    .cmd-menu::-webkit-scrollbar-track { background: var(--btn-bg); }
    .cmd-menu::-webkit-scrollbar-thumb {
      background: #45475a; border-radius: 8px; border: 2px solid var(--btn-bg);
    }
    .cmd-menu div {
      padding: 7px 10px; font-size: 0.75rem;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: #cdd6f4; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .cmd-menu div:hover { background: transparent; color: #cdd6f4; }
    .cmd-menu div.active,
    .cmd-menu div.active:hover { background: #45475a; color: #89b4fa; }
    .cmd-menu .empty {
      color: #6c7086; cursor: default; font-family: system-ui, sans-serif; font-size: 0.8rem;
    }
    .cmd-menu .empty:hover { background: transparent; color: #6c7086; }
    .cmd-actions { display: flex; gap: var(--btn-gap); align-items: center; flex: 0 0 auto; }
    .cmd-actions button {
      height: var(--btn-h); min-height: var(--btn-h); max-height: var(--btn-h);
      width: var(--action-btn-w); min-width: var(--action-btn-w); max-width: var(--action-btn-w);
      padding: 0 4px; border: none; border-radius: 6px; font-weight: 600; font-size: var(--action-font);
      cursor: pointer; line-height: 1;
      display: inline-flex; align-items: center; justify-content: center;
      background: var(--accent); color: var(--accent-text);
      flex: 0 0 var(--action-btn-w);
    }
    .cmd-actions button:hover:not(:disabled) { background: #94d3a2; }
    .cmd-actions button:disabled {
      background: var(--accent); color: var(--accent-text); opacity: 0.4; cursor: not-allowed;
    }
    .error { color: #f38ba8; }
    .info { color: #89b4fa; }
    .cmd { color: #89b4fa; }
    .about-back {
      display: none; position: fixed; inset: 0; z-index: 80;
      background: rgba(0,0,0,0.55); align-items: center; justify-content: center;
    }
    .about-back.open { display: flex; }
    .about-card {
      width: min(420px, calc(100vw - 32px)); background: var(--panel-bg); color: #cdd6f4;
      border: 1px solid var(--border); border-radius: 10px; padding: 16px 16px 12px;
      box-shadow: 0 8px 28px rgba(0,0,0,0.45);
    }
    .about-card h2 { font-size: 0.95rem; font-weight: 650; margin-bottom: 4px; }
    .about-card .ver { color: #a6adc8; font-size: 0.75rem; margin-bottom: 12px; }
    .about-card p { font-size: 0.8rem; line-height: 1.4; margin: 0 0 8px; }
    .about-card .close {
      margin-top: 8px; height: var(--btn-h); padding: 0 14px; border-radius: 6px;
      border: 1px solid var(--border); background: var(--btn-bg); color: #cdd6f4; cursor: pointer;
    }
  </style>
</head>
<body>
  <div class="main-row">
    <div class="sidebar">
      <div class="host-combo">
        <label>Address</label>
        <input id="host" autocomplete="off" spellcheck="false">
        <button type="button" class="drop-btn" id="hostBtn">▼</button>
        <div class="host-menu" id="hostMenu"></div>
      </div>
      <div><label>Username</label>
        <input id="user"></div>
      <div><label>Password</label>
        <input id="password" type="password"></div>
      <div class="actions">
        <button id="connectBtn" onclick="doConnect()">Connect</button>
        <button id="disconnectBtn" onclick="doDisconnect()" disabled>Disconnect</button>
        <button id="screenBtn" onclick="toggleScreen()" disabled>Start Screen</button>
        <button id="shotBtn" onclick="doScreenshot(0)" disabled>Screenshot</button>
        <button id="shotSideBtn" onclick="doScreenshot(1)" disabled>Screenshot Side</button>
        <!--
        <button id="clearSavedBtn" type="button" onclick="doClearSaved()"
          title="Clear saved login, host keys, and command history">Clear Saved</button>
        -->
        <button id="signOutBtn" type="button" onclick="doSignOut()" disabled
          title="Sign out of the Teams account on the device">Sign Out</button>
        <button id="factoryResetBtn" type="button" onclick="doFactoryReset()" disabled
          title="Factory reset the device">Factory Reset</button>
        <button id="aboutBtn" type="button" onclick="doAbout()" title="About this program">About</button>
        <button id="exitBtn" type="button" onclick="doExit()" title="Quit the application">Exit</button>
      </div>
    </div>
    <div id="aboutBack" class="about-back" onclick="if (event.target === this) closeAbout()">
      <div class="about-card" role="dialog" aria-label="About">
        <h2>${APP_TITLE}</h2>
        <div class="ver">Version ${APP_VERSION} · ${APP_BUILD}</div>
        <p>Portions of this program were written with Grok. AI can make mistakes.</p>
        <p>This is not an official AudioCodes product. It is an independent tool.</p>
        <p>Released under the BSD 3-Clause License.</p>
        <p>This software is provided as is, without warranty of any kind. Use it at your own risk.</p>
        <button type="button" class="close" onclick="closeAbout()">Close</button>
      </div>
    </div>
    <div class="preview-col">
      <div class="screen-box" id="screenBox"><canvas id="view"></canvas></div>
    </div>
  </div>
  <div class="keypad" id="keypad">
    <div id="output"><div></div></div>
    <div class="key-right-top">
      <div class="dial-cluster" id="dialCluster"></div>
      <div class="key-extra" id="keyExtra"></div>
    </div>
    <div class="cmdrow">
      <div class="cmd-combo">
        <div class="cmd-field">
          <div class="cmd-suggest" id="cmdSuggest" aria-hidden="true"></div>
          <input id="command" value="" autocomplete="off" spellcheck="false"
            title="Tab completes on the device. Right arrow accepts the dim history suggestion">
        </div>
        <button type="button" class="drop-btn" id="historyBtn" title="Command history">▼</button>
        <div class="cmd-menu" id="cmdMenu"></div>
        <div class="cmd-hint" id="cmdHint"></div>
      </div>
      <div class="cmd-actions">
        <button id="runBtn" onclick="doRun()" disabled>Run</button>
        <button type="button" id="findBtn" onclick="doFind()" title="Find (regex) in output">Find</button>
        <button type="button" id="findNextBtn" onclick="doFindNext()" title="Next match">Next</button>
        <button type="button" id="findPrevBtn" onclick="doFindPrev()" title="Previous match">Prev</button>
      </div>
    </div>
    <div class="key-text" id="keyText"></div>
  </div>
  <video id="v0" class="hid" muted playsinline preload="auto"></video>
  <video id="v1" class="hid" muted playsinline preload="auto"></video>
  <script>
      const USE_WS = ${useWs ? "true" : "false"};
    const WS_URL = "ws://127.0.0.1:${wsPort}/ws?t=${WS_TOKEN}";
    const DIAL_PAD = ${JSON.stringify(DIAL_PAD)};
    const DIAL_VOL = ${JSON.stringify(DIAL_VOL)};
    const DIAL_LEFT = ${JSON.stringify(DIAL_LEFT)};
    const DIAL_SIDE = ${JSON.stringify(DIAL_SIDE)};
    const SOFT_KEYS = ${JSON.stringify(SOFT_KEYS)};
    const KEYEVENT_ROWS = ${JSON.stringify(KEYEVENT_ROWS)};
    const KEYEVENT_MAP = ${JSON.stringify(KEYEVENT_MAP)};
    const SSH_PORT = ${SSH_PORT};
    const DEFAULTS = ${JSON.stringify(DEFAULT_SETTINGS)};
    const SAVED = ${JSON.stringify({ host: saved.host, user: saved.user, password: saved.password || "" })};
    const TAP_SLOP = 12;
    const DND_HOLD_MS = 1000;
    let DEV_W = 1280, DEV_H = 720;

    const outputEl = document.getElementById("output");
    const canvas = document.getElementById("view");
    const screenBox = document.getElementById("screenBox");
    const keypadEl = document.getElementById("keypad");
    const dialCluster = document.getElementById("dialCluster");
    const keyExtra = document.getElementById("keyExtra");
    const keyText = document.getElementById("keyText");
    const commandEl = document.getElementById("command");
    const cmdMenu = document.getElementById("cmdMenu");
    const cmdSuggestEl = document.getElementById("cmdSuggest");
    const historyBtn = document.getElementById("historyBtn");
    const ctx = canvas.getContext("2d", { alpha: false });
    const PAGE_BG = (getComputedStyle(keypadEl).backgroundColor || "#11111b").trim();
    const v0 = document.getElementById("v0");
    const v1 = document.getElementById("v1");
    const connectBtn = document.getElementById("connectBtn");
    const runBtn = document.getElementById("runBtn");
    const disconnectBtn = document.getElementById("disconnectBtn");
    const screenBtn = document.getElementById("screenBtn");
    const shotBtn = document.getElementById("shotBtn");
    const shotSideBtn = document.getElementById("shotSideBtn");
    const signOutBtn = document.getElementById("signOutBtn");
    const factoryResetBtn = document.getElementById("factoryResetBtn");
    const hostEl = document.getElementById("host");
    const userEl = document.getElementById("user");
    const passwordEl = document.getElementById("password");
    const hostBtn = document.getElementById("hostBtn");
    const hostMenu = document.getElementById("hostMenu");
    hostEl.value = SAVED.host || "";
    userEl.value = SAVED.user || "";
    passwordEl.value = SAVED.password || "";

    let screenOn = false, connected = false, pollTimer = null;
    let lastVideoTs = 0, active = v0, loading = false, pending = null;
    let view = { dx: 0, dy: 0, dw: 0, dh: 0 };
    let textVisible = true, deviceTextInput = null, visToggle = null;
    let history = ${JSON.stringify(cmdHistory)};
    let recent = ${JSON.stringify(hostListFromMap(savedHosts))};
    let histIndex = -1, menuActive = -1;
    let histDraft = "";
    let suggestion = "";
    let completePrefix = "";
    let autoCompleteTimer = null;
    let suppressAutoComplete = false;
    let editGen = 0;
    let sentGen = 0;
    let allowSingleApply = false;
    let noApplyUntilType = false;
    let ws = null;
    let findMarks = [];
    let findIndex = -1;
    let findPattern = "";
    let paintRaf = 0;

    function historySuggestion(prefix) {
      if (!prefix) return "";
      for (let i = 0; i < history.length; i++) {
        const cmd = history[i];
        if (typeof cmd === "string" && cmd.length > prefix.length && cmd.startsWith(prefix) && cmd.indexOf("DetailedPrintMatchedParams") < 0) return cmd;
      }
      return "";
    }
    function renderSuggestion() {
      const prefix = commandEl.value;
      const full = historySuggestion(prefix);
      suggestion = full;
      if (!cmdSuggestEl) return;
      cmdSuggestEl.textContent = "";
      if (!full) return;
      const typed = document.createElement("span");
      typed.className = "typed";
      typed.textContent = prefix;
      const rest = document.createElement("span");
      rest.className = "rest";
      rest.textContent = full.slice(prefix.length);
      cmdSuggestEl.appendChild(typed);
      cmdSuggestEl.appendChild(rest);
    }
    function acceptSuggestion() {
      const prefix = commandEl.value;
      if (!suggestion || suggestion === prefix) return false;
      if (commandEl.selectionStart !== prefix.length || commandEl.selectionEnd !== prefix.length) return false;
      if (!suggestion.startsWith(prefix)) return false;
      commandEl.value = suggestion;
      histIndex = -1;
      histDraft = suggestion;
      renderSuggestion();
      if (cmdMenu.classList.contains("open")) renderMenu(commandEl.value);
      return true;
    }

    function applyRecent(entry) {
      if (!entry) return;
      hostEl.value = entry.host || entry.id || "";
      userEl.value = entry.user || "";
      passwordEl.value = entry.password != null ? entry.password : "";
    }
    function renderHostMenu() {
      hostMenu.innerHTML = "";
      if (!recent.length) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = "No recent connections";
        hostMenu.appendChild(empty);
        return;
      }
      recent.forEach((item) => {
        const row = document.createElement("div");
        row.textContent = (item.user ? item.user + "@" : "") + (item.host || item.id || "");
        row.addEventListener("mousedown", (e) => {
          e.preventDefault();
          applyRecent(item);
          hostMenu.classList.remove("open");
        });
        hostMenu.appendChild(row);
      });
    }
    renderHostMenu();
    hostBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      hostMenu.classList.toggle("open");
    });
    document.addEventListener("mousedown", (e) => {
      if (!hostMenu.contains(e.target) && e.target !== hostBtn) hostMenu.classList.remove("open");
    });

    function wrapLooseTextNodes() {
      Array.from(outputEl.childNodes).forEach((n) => {
        if (n.nodeType === 3 && String(n.textContent || "").length) {
          const d = document.createElement("div");
          d.textContent = n.textContent;
          outputEl.replaceChild(d, n);
        }
      });
    }
    wrapLooseTextNodes();

    function append(msg, className, noScroll) {
      const line = document.createElement("div");
      if (className) line.className = className;
      line.textContent = msg;
      outputEl.appendChild(line);
      if (!noScroll) outputEl.scrollTop = outputEl.scrollHeight;
    }

    function appendShotPreview(b64) {
      if (!b64) return;
      const line = document.createElement("div");
      line.className = "shot-preview";
      const img = document.createElement("img");
      img.src = "data:image/png;base64," + b64;
      img.alt = "Screenshot";
      line.appendChild(img);
      outputEl.appendChild(line);
      outputEl.scrollTop = outputEl.scrollHeight;
    }

    async function loadShotPreview(name) {
      if (typeof readShot !== "function") return;
      const parts = [];
      const step = 24576;
      for (let off = 0; off < 8 * 1024 * 1024; off += step) {
        let part = "";
        try { part = await readShot(name, off, step); } catch { break; }
        if (typeof part !== "string" || !part) break;
        parts.push(part);
      }
      if (parts.length) appendShotPreview(parts.join(""));
    }

    function clearFindHighlights() {
      const marks = outputEl.querySelectorAll("mark.find-hl");
      marks.forEach((m) => {
        const parent = m.parentNode;
        if (!parent) return;
        parent.replaceChild(document.createTextNode(m.textContent), m);
        parent.normalize();
      });
      findMarks = [];
      findIndex = -1;
    }

    function buildFindRegex(pattern) {
      if (!pattern || pattern.length > 80) return null;
      let src = pattern, flags = "gi";
      const wrap = /^\\/(.+)\\/([a-z]*)$/i.exec(pattern);
      if (wrap) {
        src = wrap[1];
        flags = wrap[2] || "";
        if (!flags.includes("g")) flags += "g";
        if (!flags.includes("i")) flags += "i";
      } else {
        src = pattern.replace(/[.*+?^\${}()|[\]\\\\]/g, "\\\\$&");
      }
      try { return new RegExp(src, flags); }
      catch (e) { return null; }
    }

    function highlightLine(lineEl, re) {
      const text = lineEl.textContent;
      if (!text) return [];
      const marks = [];
      const frag = document.createDocumentFragment();
      let last = 0;
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
        const mark = document.createElement("mark");
        mark.className = "find-hl";
        mark.textContent = m[0] || "";
        frag.appendChild(mark);
        marks.push(mark);
        last = m.index + (m[0] ? m[0].length : 0);
        if (!m[0]) {
          re.lastIndex++;
          if (re.lastIndex > text.length) break;
        }
      }
      if (!marks.length) return [];
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      while (lineEl.firstChild) lineEl.removeChild(lineEl.firstChild);
      lineEl.appendChild(frag);
      return marks;
    }

    function scrollMarkIntoOutput(m) {
      if (!m || !outputEl) return;
      const mr = m.getBoundingClientRect();
      const or = outputEl.getBoundingClientRect();
      if (or.height <= 0) return;
      const delta = (mr.top - or.top) - or.height * 0.25;
      outputEl.scrollTop += delta;
    }

    function activateFind(i) {
      if (!findMarks.length) return;
      findMarks.forEach((mk) => mk.classList.remove("active"));
      findIndex = ((i % findMarks.length) + findMarks.length) % findMarks.length;
      const m = findMarks[findIndex];
      if (!m || !m.isConnected) {
        if (findPattern) {
          const p = findPattern;
          findPattern = "";
          commandEl.value = p;
          doFind(true);
        }
        return;
      }
      m.classList.add("active");
      requestAnimationFrame(() => {
        scrollMarkIntoOutput(m);
        requestAnimationFrame(() => scrollMarkIntoOutput(m));
      });
    }

        function doFind(quiet) {
      const pattern = commandEl.value;
      if (!pattern) {
        if (!quiet) append("Find: enter a pattern.", "info");
        return;
      }
      const re = buildFindRegex(pattern);
      if (!re) {
        if (!quiet) append("Find: invalid regex: " + pattern, "error");
        return;
      }
      clearFindHighlights();
      findPattern = pattern;
      findMarks = [];
      wrapLooseTextNodes();
      const lines = Array.from(outputEl.children);
      for (let i = 0; i < lines.length; i++) {
        const marks = highlightLine(lines[i], re);
        for (let j = 0; j < marks.length; j++) findMarks.push(marks[j]);
      }
      if (!findMarks.length) {
        if (!quiet) append("Find: no matches for " + pattern, "info");
        return;
      }
      if (!quiet) append("Find: " + findMarks.length + " match(es) for " + pattern, "info", true);
      findIndex = 0;
      activateFind(0);
    }

    function doFindNext() {
      if (!commandEl.value && findMarks.length && findPattern) {
        activateFind(findIndex + 1);
        return;
      }
      if (!findMarks.length || commandEl.value !== findPattern) {
        doFind(true);
        if (!findMarks.length && commandEl.value) append("Find: no matches for " + commandEl.value, "info");
        return;
      }
      activateFind(findIndex + 1);
    }

    function doFindPrev() {
      if (!commandEl.value && findMarks.length && findPattern) {
        activateFind(findIndex - 1);
        return;
      }
      if (!findMarks.length || commandEl.value !== findPattern) {
        doFind(true);
        if (!findMarks.length && commandEl.value) append("Find: no matches for " + commandEl.value, "info");
        return;
      }
      activateFind(findIndex - 1);
    }

    function setConnectedUi(on) {
      connectBtn.disabled = on;
      runBtn.disabled = !on;
      disconnectBtn.disabled = !on;
      screenBtn.disabled = !on;
      shotBtn.disabled = !on;
      shotSideBtn.disabled = !on;
      signOutBtn.disabled = !on;
      factoryResetBtn.disabled = !on;
      connected = on;
      setKeypadEnabled(on);
      if (!on) {
        screenBtn.textContent = "Start Screen";
        screenOn = false;
        stopPaint();
      }
    }

    function applyCompletion(prefix, word) {
      const raw = String(prefix != null && prefix !== "" ? prefix : commandEl.value);
      if (!raw.trim() || /\\s$/.test(raw)) {
        commandEl.value = raw + word;
      } else {
        const parts = raw.split(/(\\s+)/);
        let i = parts.length - 1;
        while (i >= 0 && !parts[i].trim()) i--;
        if (i < 0) {
          commandEl.value = word;
        } else if (String(word).toLowerCase().indexOf(String(parts[i]).toLowerCase()) >= 0) {
          parts[i] = word;
          commandEl.value = parts.join("");
        } else {
          commandEl.value = raw + " " + word;
        }
      }
      histIndex = -1;
      histDraft = commandEl.value;
      maybeAutoComplete.prev = commandEl.value;
      renderSuggestion();
      if (/^param_tool\\s+\\S+\\s+\\S+$/i.test(commandEl.value) && commandEl.value.indexOf("/") >= 0) {
        allowSingleApply = false;
        scheduleAutoComplete();
      }
    }

    function setValueWarn(on, title) {
      const field = commandEl.closest(".cmd-field") || commandEl.parentElement;
      if (!field) return;
      field.classList.toggle("value-warn", !!on);
      commandEl.title = title || "";
    }
    function showValueHint(text) {
      const el = document.getElementById("cmdHint");
      if (!el) return;
      if (!text) { el.textContent = ""; el.classList.remove("open"); el.style.left = "0px"; return; }
      el.textContent = text;
      const v = commandEl.value;
      const parts = v.trim().split(" ").filter(Boolean);
      let cut = v.length;
      if (parts.length >= 3 && parts[0].toLowerCase() === "param_tool") {
        const pathAt = v.indexOf(parts[2]);
        if (pathAt >= 0) cut = pathAt + parts[2].length + 1;
      }
      const before = v.slice(0, cut);
      const cs = getComputedStyle(commandEl);
      const mirror = showValueHint.mirror || (showValueHint.mirror = document.createElement("span"));
      mirror.style.cssText = "position:absolute;visibility:hidden;white-space:pre;left:-9999px;top:0";
      mirror.style.font = cs.font;
      mirror.textContent = before;
      document.body.appendChild(mirror);
      const textW = mirror.offsetWidth;
      mirror.remove();
      const pad = parseFloat(cs.paddingLeft) || 10;
      const fieldLeft = commandEl.getBoundingClientRect().left - el.parentElement.getBoundingClientRect().left;
      let left = fieldLeft + pad + textW;
      el.style.left = Math.max(0, left) + "px";
      el.classList.add("open");
      const parentW = el.parentElement.clientWidth;
      const overflow = left + el.offsetWidth + 4 - parentW;
      if (overflow > 0) el.style.left = Math.max(0, left - overflow) + "px";
    }

    function handleCompletePayload(res) {
      if (!res) return;
      if (suppressAutoComplete) { closeMenu(); return; }
      const cands = Array.isArray(res.candidates) ? res.candidates : [];
      if (sentGen !== editGen) { closeMenu(); return; }
      setValueWarn(res.valueOk === false, res.result);
      showValueHint(res.result && res.result.indexOf("\\n") >= 0 ? res.result : "");
      completePrefix = res.prefix || commandEl.value;
      if (cands.length === 1 && allowSingleApply && !noApplyUntilType && !res.noAuto) {
        applyCompletion(completePrefix, cands[0]);
        closeMenu();
        return;
      }
      if (!cands.length) { closeMenu(); return; }
      cmdMenu.innerHTML = "";
      cands.forEach((word, i) => {
        const row = document.createElement("div");
        row.textContent = word;
        if (i === 0) row.className = "active";
        row.addEventListener("mousemove", (e) => {
          if (!e.movementX && !e.movementY) return;
          if (menuActive === i) return;
          menuActive = i;
          const rows = cmdMenu.querySelectorAll("div:not(.empty)");
          rows.forEach((r, k) => r.classList.toggle("active", k === i));
        });
        row.addEventListener("mousedown", (e) => {
          e.preventDefault();
          applyCompletion(completePrefix, word);
          closeMenu();
          commandEl.focus();
        });
        cmdMenu.appendChild(row);
      });
      menuActive = 0;
      cmdMenu.classList.add("open");
    }

    function doComplete() {
      if (!connected) {
        append("Not connected.", "error");
        return;
      }
      sentGen = editGen;
      send({ type: "complete", command: commandEl.value });
    }

    function scheduleAutoComplete() {
      if (autoCompleteTimer) clearTimeout(autoCompleteTimer);
      autoCompleteTimer = setTimeout(() => {
        autoCompleteTimer = null;
        if (!connected) return;
        doComplete();
      }, 200);
    }

    function maybeAutoComplete() {
      if (!connected || suppressAutoComplete) return false;
      const v = commandEl.value;
      const prev = maybeAutoComplete.prev || "";
      allowSingleApply = !noApplyUntilType && v.length > prev.length;
      maybeAutoComplete.prev = v;
      const trimmed = v.trim();
      if (!trimmed) return false;
      const tokens = trimmed.split(/\\s+/);
      const trailingSpace = /\\s$/.test(v);
      if (tokens[0] !== "param_tool") { showValueHint(""); return false; }
      if ((tokens.length === 1 && trailingSpace) || (tokens.length === 2 && !trailingSpace)) {
        scheduleAutoComplete();
        return true;
      }
      if (tokens.length === 3 && !trailingSpace && tokens[2].length >= 3) {
        scheduleAutoComplete();
        return true;
      }
      if ((tokens.length === 3 && trailingSpace) || (tokens.length === 4 && !trailingSpace)) {
        scheduleAutoComplete();
        return true;
      }
      if (tokens.length === 3 && !trailingSpace && tokens[2].length < 3 && completePrefix) closeMenu();
      return false;
    }

    function handleResultPayload(res) {
      if (!res) return;
      if (res.type === "complete") { handleCompletePayload(res); return; }
      if (res.type === "status") {
        if (res.w && res.h) setRes(res.w, res.h);
        setConnectedUi(!!res.connected);
        return;
      }
      if (res.type === "hostKey") return;
      if (res.type === "hydrate") {
        if (res.host != null) hostEl.value = res.host;
        if (res.user != null) userEl.value = res.user;
        if (typeof res.password === "string") passwordEl.value = res.password;
        if (Array.isArray(res.history)) { history = res.history; renderMenu(); renderSuggestion(); }
        if (Array.isArray(res.recent)) { recent = res.recent; renderHostMenu(); }
        return;
      }
      if (res.type === "recent") {
        if (Array.isArray(res.recent)) { recent = res.recent; renderHostMenu(); }
        return;
      }
      if (res.w && res.h) setRes(res.w, res.h);
      if (res.isError) append(res.result, "error");
      else if (res.result != null) append(res.result);
      if (res.image) appendShotPreview(res.image);
      else if (res.shot) loadShotPreview(res.shot);
    }

    function decodePackedScreen(buf) {
      const u8 = buf instanceof ArrayBuffer ? buf : new Uint8Array(buf);
      if (u8.length < 20) return null;
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      if (dv.getUint32(0, false) !== 0x41435343) return null;
      return {
        w: dv.getUint32(4, false),
        h: dv.getUint32(8, false),
        ts: dv.getFloat64(12, false),
        video: u8.subarray(20)
      };
    }

    function b64ToBytes(b64) {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1024) {
        const end = Math.min(i + 1024, bin.length);
        for (let j = i; j < end; j++) out[j] = bin.charCodeAt(j);
      }
      return out;
    }

    function handleScreenPayload(frame) {
      if (!frame) return;
      let bytes = null;
      let ts = frame.ts;
      if (frame instanceof ArrayBuffer || frame instanceof Uint8Array) {
        const packed = decodePackedScreen(frame);
        if (packed) {
          if (packed.w && packed.h) setRes(packed.w, packed.h);
          ts = packed.ts;
          bytes = packed.video;
        }
      } else if (frame.video) {
        if (frame.w && frame.h) setRes(frame.w, frame.h);
        bytes = typeof frame.video === "string" ? b64ToBytes(frame.video) : new Uint8Array(frame.video);
      }
      if (!bytes || !bytes.length) return;
      if (ts && ts === lastVideoTs) return;
      lastVideoTs = ts || Date.now();
      startPaint();
      loadClipBytes(bytes);
    }

    function send(msg) {
      if (USE_WS) {
        if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
        else append("Not connected to local backend.", "error");
        return;
      }
      try { acadrcRpc(JSON.stringify(msg)); } catch (e) {
        append("Backend RPC failed.", "error");
      }
    }

    let allowWsReconnect = true;

    function connectWs() {
      if (!USE_WS || !allowWsReconnect) return;
      ws = new WebSocket(WS_URL);
      ws.binaryType = "arraybuffer";
      ws.onopen = () => append("Backend connected.", "info");
      ws.onclose = () => {
        allowWsReconnect = false;
        append("Backend gone — you can close this tab.", "error");
        try { window.close(); } catch (e) {}
      };
      ws.onerror = () => {};
      ws.onmessage = (ev) => {
        if (typeof ev.data !== "string") {
          handleScreenPayload(ev.data);
          return;
        }
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.type === "result" || msg.type === "status" || msg.type === "hostKey" || msg.type === "hydrate" || msg.type === "recent") handleResultPayload(msg);
        if (msg.type === "screen") handleScreenPayload(msg);
        if (msg.type === "complete") handleCompletePayload(msg);
        if (msg.type === "history" && Array.isArray(msg.items)) {
          history = msg.items; renderMenu(); renderSuggestion();
        }
        if (msg.type === "bye") {
          allowWsReconnect = false;
          append("Exiting...", "info");
          try { window.close(); } catch (e) {}
        }
      };
    }

    function startBindPolling() {
      if (USE_WS || pollTimer) return;
      pollTimer = setInterval(async () => {
        try {
          let res = await checkResult();
          if (typeof res === "string") {
            if (!res) res = null;
            else { try { res = JSON.parse(res); } catch { res = null; } }
          }
          if (Array.isArray(res)) res.forEach(handleResultPayload);
          else handleResultPayload(res);
          let frame = await checkScreen();
          if (typeof frame === "string") {
            if (!frame) frame = null;
            else { try { frame = JSON.parse(frame); } catch { frame = null; } }
          }
          handleScreenPayload(frame);
        } catch (e) {}
      }, 80);
    }

    if (USE_WS) connectWs();
    else {
      append("Backend ready (webview).", "info");
      startBindPolling();
    }

    function pushHistory(cmd) {
      history = [cmd, ...history.filter((c) => c !== cmd)].slice(0, 40);
      histIndex = -1;
      send({ type: "rememberCommand", command: cmd });
      renderMenu();
      renderSuggestion();
    }

    function renderMenu(filter) {
      const q = (filter == null ? "" : filter).toLowerCase();
      const items = q ? history.filter((c) => c.toLowerCase().includes(q)) : history.slice();
      cmdMenu.innerHTML = "";
      if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = history.length ? "No matches" : "No history yet";
        cmdMenu.appendChild(empty);
        menuActive = -1;
        return;
      }
      items.forEach((cmd, i) => {
        const row = document.createElement("div");
        row.textContent = cmd;
        if (i === menuActive) row.className = "active";
        row.addEventListener("mousemove", (e) => {
          if (!e.movementX && !e.movementY) return;
          if (menuActive === i) return;
          menuActive = i;
          const rows = cmdMenu.querySelectorAll("div:not(.empty)");
          rows.forEach((r, k) => r.classList.toggle("active", k === i));
        });
        row.addEventListener("mousedown", (e) => {
          e.preventDefault();
          commandEl.value = cmd;
          closeMenu();
          commandEl.focus();
          renderSuggestion();
        });
        cmdMenu.appendChild(row);
      });
    }

    function openMenu(filter) {
      completePrefix = "";
      menuActive = -1; renderMenu(filter); cmdMenu.classList.add("open");
    }
    function closeMenu() { cmdMenu.classList.remove("open"); menuActive = -1; completePrefix = ""; }

    historyBtn.addEventListener("click", (e) => {
      e.preventDefault(); e.stopPropagation();
      if (cmdMenu.classList.contains("open")) closeMenu();
      else { commandEl.focus(); openMenu(""); }
    });
    commandEl.addEventListener("input", () => {
      histIndex = -1;
      histDraft = commandEl.value;
      if (maybeAutoComplete()) {
        renderSuggestion();
        return;
      }
      if (completePrefix) closeMenu();
      if (cmdMenu.classList.contains("open")) renderMenu(commandEl.value);
      renderSuggestion();
    });
    commandEl.addEventListener("keydown", (e) => {
      const open = cmdMenu.classList.contains("open");
      if (e.key === "Backspace" || e.key === "Delete") {
        editGen++;
        allowSingleApply = false;
        noApplyUntilType = true;
        suppressAutoComplete = false;
        if (autoCompleteTimer) { clearTimeout(autoCompleteTimer); autoCompleteTimer = null; }
      } else if (e.key === "Tab") {
        suppressAutoComplete = false;
        noApplyUntilType = false;
        allowSingleApply = true;
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        suppressAutoComplete = false;
        noApplyUntilType = false;
      }
      if (e.key === "ArrowRight") {
        if (acceptSuggestion()) { e.preventDefault(); return; }
      }
      if (e.key === "Tab" && !e.altKey && !e.metaKey) {
        if (!commandEl.value.trim()) return;
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        doComplete();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (open && menuActive >= 0) {
          const rows = cmdMenu.querySelectorAll("div:not(.empty)");
          if (rows[menuActive]) {
            if (completePrefix) applyCompletion(completePrefix, rows[menuActive].textContent);
            else commandEl.value = rows[menuActive].textContent;
            closeMenu();
            renderSuggestion();
            return;
          }
        }
                closeMenu(); doRun(); return;
      }
      if (e.key === "Escape") { closeMenu(); return; }
      if (e.key === "F3") {
        e.preventDefault();
        if (e.shiftKey) doFindPrev();
        else doFindNext();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (open) {
          const rows = cmdMenu.querySelectorAll("div:not(.empty)");
          if (!rows.length) return;
          menuActive = Math.min(rows.length - 1, menuActive + 1);
          rows.forEach((r, i) => r.classList.toggle("active", i === menuActive));
          rows[menuActive].scrollIntoView({ block: "nearest" });
          return;
        }
        if (histIndex < 0) return;
        if (histIndex <= 0) {
          histIndex = -1;
          commandEl.value = histDraft;
          renderSuggestion();
          return;
        }
        histIndex -= 1;
        commandEl.value = history[histIndex];
        renderSuggestion();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        if (open) {
          const rows = cmdMenu.querySelectorAll("div:not(.empty)");
          if (!rows.length) return;
          menuActive = Math.max(-1, menuActive - 1);
          rows.forEach((r, i) => r.classList.toggle("active", i === menuActive));
          if (menuActive >= 0) rows[menuActive].scrollIntoView({ block: "nearest" });
          return;
        }
        if (!history.length) return;
        if (histIndex < 0) {
          histDraft = commandEl.value;
          histIndex = 0;
        } else {
          histIndex = Math.min(history.length - 1, histIndex + 1);
        }
        commandEl.value = history[histIndex];
        renderSuggestion();
      }
    });
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".cmd-combo")) closeMenu();
    });

    [hostEl, userEl, passwordEl].forEach((el) => {
      el.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        if (!connectBtn.disabled) doConnect();
      });
    });
        function escapeInputText(s) {
      return s.replace(/\\\\/g, "\\\\\\\\").replace(/"/g, '\\\\"').replace(/'/g, "\\\\'")
        .replace(/ /g, "%s").replace(/&/g, "\\\\&").replace(/</g, "\\\\<").replace(/>/g, "\\\\>")
        .replace(/\\(/g, "\\\\(").replace(/\\)/g, "\\\\)").replace(/;/g, "\\\\;").replace(/\\|/g, "\\\\|");
    }

    function sendDeviceText() {
      if (!connected || !deviceTextInput) return;
      const raw = deviceTextInput.value;
      if (!raw) return;
      send({ type: "run", command: "input text " + escapeInputText(raw) });
      const shown = textVisible ? raw : "*".repeat(raw.length);
      append("Text → device: " + shown, "info");
    }

    function makeKey(label, onClick, extraClass) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "key" + (extraClass ? " " + extraClass : "");
      b.textContent = label;
      b.disabled = true;
      b.addEventListener("click", onClick);
      return b;
    }
    function vkClick(cmdLabel) {
      return () => {
        if (!connected) return;
        append("Key " + cmdLabel, "info");
        send({ type: "input", command: "virtualkeypad -N " + cmdLabel });
      };
    }
    function keClick(label) {
      return () => {
        if (!connected) return;
        const code = KEYEVENT_MAP[label];
        append("Keyevent " + code, "info");
        send({ type: "input", command: "input keyevent " + code });
      };
    }

    KEYEVENT_ROWS.forEach((row) => {
      row.forEach((label) => keyExtra.appendChild(makeKey(label, keClick(label))));
    });

    const wrap = document.createElement("div");
    wrap.className = "text-wrap";
    deviceTextInput = document.createElement("input");
    deviceTextInput.type = "text";
    deviceTextInput.placeholder = "";
    deviceTextInput.disabled = true;
    deviceTextInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); sendDeviceText(); }
    });
    wrap.appendChild(deviceTextInput);
    visToggle = document.createElement("button");
    visToggle.type = "button";
    visToggle.className = "vis-toggle";
    visToggle.textContent = "hide";
    visToggle.title = "Hide text";
    visToggle.disabled = true;
    visToggle.addEventListener("click", () => {
      textVisible = !textVisible;
      deviceTextInput.type = textVisible ? "text" : "password";
      visToggle.textContent = textVisible ? "hide" : "show";
      visToggle.title = textVisible ? "Hide text" : "Show text";
    });
    wrap.appendChild(visToggle);
    keyText.appendChild(wrap);
    keyText.appendChild(makeKey("Send", sendDeviceText, "send-btn"));

    const dialVol = document.createElement("div");
    dialVol.className = "dial-vol";
    DIAL_VOL.forEach((label) => dialVol.appendChild(makeKey(label, vkClick(label))));
    dialCluster.appendChild(dialVol);

    const dialLeft = document.createElement("div");
    dialLeft.className = "dial-left";
    DIAL_LEFT.forEach((row) => {
      row.forEach((label) => dialLeft.appendChild(makeKey(label, vkClick(label))));
    });
    dialCluster.appendChild(dialLeft);

    const dialEl = document.createElement("div");
    dialEl.className = "dial-pad";
    DIAL_PAD.forEach((row) => {
      row.forEach((cell) => dialEl.appendChild(makeKey(cell.show, vkClick(cell.cmd))));
    });
    dialCluster.appendChild(dialEl);

    const dialSide = document.createElement("div");
    dialSide.className = "dial-side";
    DIAL_SIDE.forEach((label) => dialSide.appendChild(makeKey(label, vkClick(label))));
    dialCluster.appendChild(dialSide);

    const softKeys = document.createElement("div");
    softKeys.className = "soft-keys";
    SOFT_KEYS.forEach((label) => softKeys.appendChild(makeKey(label, vkClick(label))));
    dialCluster.appendChild(softKeys);

    function setKeypadEnabled(on) {
      keypadEl.querySelectorAll(".key").forEach((b) => { b.disabled = !on; });
      if (deviceTextInput) deviceTextInput.disabled = !on;
      if (visToggle) visToggle.disabled = !on;
    }
    function setRes(w, h) { if (w && h) { DEV_W = w; DEV_H = h; } }

    function paintFrame() {
      const box = screenBox.getBoundingClientRect();
      const w = Math.max(2, Math.floor(box.width));
      const h = Math.max(2, Math.floor(box.height));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      const v = active;
      ctx.fillStyle = PAGE_BG;
      ctx.fillRect(0, 0, w, h);
      if (v && v.readyState >= 2 && v.videoWidth > 0) {
        const vw = v.videoWidth, vh = v.videoHeight;
        const scale = Math.min(w / vw, h / vh);
        const dw = vw * scale, dh = vh * scale;
        const dx = (w - dw) / 2, dy = (h - dh) / 2;
        view = { dx, dy, dw, dh, vw, vh };
        if (vw > 0 && vh > 0) setRes(vw, vh);
        try { ctx.drawImage(v, dx, dy, dw, dh); } catch (e) {}
      }
    }
    function startPaint() {
      if (paintRaf) return;
      const loop = () => {
        paintRaf = requestAnimationFrame(loop);
        paintFrame();
      };
      paintRaf = requestAnimationFrame(loop);
    }
    function stopPaint() {
      if (paintRaf) cancelAnimationFrame(paintRaf);
      paintRaf = 0;
      const box = screenBox.getBoundingClientRect();
      const w = Math.max(2, Math.floor(box.width));
      const h = Math.max(2, Math.floor(box.height));
      canvas.width = w; canvas.height = h;
      ctx.fillStyle = PAGE_BG;
      ctx.fillRect(0, 0, w, h);
    }
    stopPaint();
    window.addEventListener("resize", () => { if (!paintRaf) stopPaint(); });

    function toDevice(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      const x = (clientX - rect.left) * (canvas.width / Math.max(1, rect.width));
      const y = (clientY - rect.top) * (canvas.height / Math.max(1, rect.height));
      if (x < view.dx || y < view.dy || x > view.dx + view.dw || y > view.dy + view.dh) return null;
      const nx = (x - view.dx) / Math.max(1, view.dw);
      const ny = (y - view.dy) / Math.max(1, view.dh);
      const vw = view.vw || DEV_W;
      const vh = view.vh || DEV_H;
      return {
        x: Math.round(Math.max(0, Math.min(vw - 1, nx * vw))),
        y: Math.round(Math.max(0, Math.min(vh - 1, ny * vh))),
        cx: x, cy: y
      };
    }
    let down = null;
    function onDown(e) {
      if (!connected) return;
      e.preventDefault();
      const p = toDevice(e.clientX, e.clientY);
      if (!p) return;
      down = { ...p, t: Date.now(), cx0: p.cx, cy0: p.cy, btn: e.button || 0 };
    }
    function onUp(e) {
      if (!connected || !down) return;
      e.preventDefault();
      const p = toDevice(e.clientX, e.clientY);
      const end = p || { x: down.x, y: down.y, cx: down.cx0, cy: down.cy0 };
      const dist = Math.hypot(end.cx - down.cx0, end.cy - down.cy0);
      const dt = Math.max(50, Math.min(2000, Date.now() - down.t));
      if (dist < TAP_SLOP) {
        append("Tap " + down.x + "," + down.y, "info");
        send({ type: "run", command: "input tap " + down.x + " " + down.y });
      } else if (down.btn === 2 || Date.now() - down.t >= DND_HOLD_MS) {
        const dur = Math.max(800, Math.min(2000, dt));
        append("Drag " + down.x + "," + down.y + " → " + end.x + "," + end.y, "info");
        send({
          type: "run",
          command: "input draganddrop " + down.x + " " + down.y + " " + end.x + " " + end.y + " " + dur
        });
      } else {
        append("Swipe " + down.x + "," + down.y + " → " + end.x + "," + end.y, "info");
        send({ type: "run", command: "input swipe " + down.x + " " + down.y + " " + end.x + " " + end.y + " " + dt });
      }
      down = null;
    }
    canvas.addEventListener("mousedown", onDown);
    window.addEventListener("mouseup", onUp);
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("touchstart", (e) => { if (e.touches[0]) onDown(e.touches[0]); }, { passive: false });
    canvas.addEventListener("touchend", (e) => { if (e.changedTouches[0]) onUp(e.changedTouches[0]); }, { passive: false });

    function loadClipBytes(bytes) {
      if (loading) { pending = bytes; return; }
      loading = true; pending = null;
      const next = active === v0 ? v1 : v0;
      const copy = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      let bin = "";
      for (let i = 0; i < copy.length; i++) bin += String.fromCharCode(copy[i]);
      const url = "data:video/mp4;base64," + btoa(bin);
      const cleanupOld = () => {
        const old = active === v0 ? v1 : v0;
        setTimeout(() => {
          if (old.src) { old.removeAttribute("src"); old.load(); }
        }, 500);
      };
      const fail = () => {
        loading = false;
        if (pending) { const p = pending; pending = null; loadClipBytes(p); }
      };
      const done = () => {
        active = next; loading = false;
        cleanupOld();
        if (pending) { const p = pending; pending = null; loadClipBytes(p); }
      };
      const onReady = () => {
        next.removeEventListener("loadeddata", onReady);
        next.removeEventListener("playing", onReady);
        requestAnimationFrame(() => requestAnimationFrame(done));
      };
      next.addEventListener("loadeddata", onReady, { once: true });
      next.addEventListener("playing", onReady, { once: true });
      next.addEventListener("error", fail, { once: true });
      next.src = url;
      next.play().catch(() => {});
    }

        function doConnect() {
      if (connectBtn.disabled) return;
      const raw = hostEl.value.trim();
      let host = raw, port = SSH_PORT;
      const m = /^(.*):(\\d+)$/.exec(raw);
      if (m) {
        const p = parseInt(m[2], 10);
        if (Number.isFinite(p) && p >= 1 && p <= 65535 && p !== SSH_PORT) {
          host = m[1].trim();
          port = p;
        }
      }
      const user = userEl.value.trim();
      const password = passwordEl.value;
      if (!host || !user) { append("Host and Username required.", "error"); return; }
      append("Connecting to " + host + ":" + port + "...", "info");
      send({ type: "connect", host, port, username: user, password });
    }
    function doRun() {
      if (runBtn.disabled) return;
      const command = commandEl.value.trim();
      clearFindHighlights();
      findPattern = "";
      append(command ? ("$ " + command) : "$", "cmd");
      send({ type: "run", command });
      if (command) pushHistory(command);
      commandEl.value = "";
      showValueHint("");
      setValueWarn(false);
      renderSuggestion();
      commandEl.focus();
    }
    function doDisconnect() {
      if (screenOn) {
        send({ type: "stopScreen" });
        screenOn = false;
        screenBtn.textContent = "Start Screen";
        stopPaint();
      }
      send({ type: "disconnect" });
    }
    function toggleScreen() {
      if (!screenOn) {
        send({ type: "startScreen" });
        screenOn = true;
        screenBtn.textContent = "Stop Screen";
        append("Screen started.", "info");
        startPaint();
      } else {
        send({ type: "stopScreen" });
        screenOn = false;
        screenBtn.textContent = "Start Screen";
        append("Screen stopped.", "info");
        stopPaint();
      }
    }
    function doScreenshot(display) {
      if (!connected) return;
      const d = display === 1 ? 1 : 0;
      append("Capturing screenshot display " + d + "...", "info");
      send({ type: "screenshot", display: d });
    }
    function doSignOut() {
      if (!connected) return;
      if (!confirm("Sign out of the account on this device?")) return;
      const command = "am broadcast -a com.microsoft.skype.teams.ipphone.partner.SIGN_OUT_ACCOUNT";
      append("$ " + command, "cmd");
      send({ type: "run", command });
    }

    function doFactoryReset() {
      if (!connected) return;
      if (!confirm("Factory reset this device? This wipes user data.")) return;
      const command = "am broadcast -a com.audiocodes.platform.ACTION_WIPEDATA";
      append("$ " + command, "cmd");
      send({ type: "run", command });
    }

    function doClearSaved() {
      hostEl.value = DEFAULTS.host || "";
      userEl.value = DEFAULTS.user || "";
      passwordEl.value = "";
      history = [];
      recent = [];
      histIndex = -1;
      closeMenu();
      renderMenu();
      renderHostMenu();
      commandEl.value = "";
      renderSuggestion();
      send({ type: "clearSaved" });
      append("Cleared saved login, host keys, and command history.", "info");
    }
    function doAbout() {
      const el = document.getElementById("aboutBack");
      if (el) el.classList.add("open");
    }
    function closeAbout() {
      const el = document.getElementById("aboutBack");
      if (el) el.classList.remove("open");
    }
    function doExit() {
      allowWsReconnect = false;
      append("Exiting...", "info");
      send({ type: "exit" });
      setTimeout(() => { try { window.close(); } catch (e) {} }, 80);
    }
  </script>
</body>
</html>`;
}

function handleClientMessage(raw) {
  let msg;
  try { msg = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { return; }

  if (msg.type === "exit") {
    shutdown();
    return;
  }
  if (msg.type === "connect") {
    const host = String(msg.host || "").trim();
    const port = msg.port || SSH_PORT;
    lastConnectAttempt = {
      host: hostAddr(host, port),
      port,
      user: msg.username != null ? String(msg.username) : "",
      password: msg.password != null ? String(msg.password) : ""
    };
    LOG("connect → " + host + ":" + port);
    worker.postMessage({
      type: "connect",
      host,
      port,
      username: msg.username,
      password: msg.password,
      knownHosts
    });
  }
  if (msg.type === "run") {
    worker.postMessage({ type: "run", command: msg.command });
  }
  if (msg.type === "complete") {
    worker.postMessage({ type: "complete", command: msg.command });
  }
  if (msg.type === "input") worker.postMessage({ type: "input", command: msg.command });
  if (msg.type === "screenshot") {
    worker.postMessage({ type: "screenshot", display: msg.display === 1 ? 1 : 0 });
  }
  if (msg.type === "startScreen") worker.postMessage({ type: "startScreen" });
  if (msg.type === "stopScreen") worker.postMessage({ type: "stopScreen" });
  if (msg.type === "disconnect") {
    worker.postMessage({ type: "disconnect" });
  }
  if (msg.type === "rememberCommand") {
    try {
      const cmd = String(msg.command || "").trim();
      if (!cmd) return;
      cmdHistory = [cmd, ...cmdHistory.filter((c) => c !== cmd)].slice(0, MAX_HISTORY);
      writePrivateJson(HISTORY_FILE, cmdHistory);
    } catch (e) { ERR("rememberCommand failed — " + (e?.message || e)); }
  }
  if (msg.type === "clearSaved") {
    try {
      knownHosts = {};
      savedHosts = {};
      lastConnectAttempt = null;
      saved = { ...DEFAULT_SETTINGS };
      persistConfig();
      cmdHistory = [];
      writePrivateJson(HISTORY_FILE, []);
    } catch (e) { ERR("clearSaved failed — " + (e?.message || e)); }
  }
}

function openBrowser(url) {
  const plat = process.platform;
  try {
    if (plat === "win32") {
      Bun.spawn(["cmd", "/c", "start", "", url], { stdout: "ignore", stderr: "ignore", stdin: "ignore" });
    } else if (plat === "darwin") {
      Bun.spawn(["open", url], { stdout: "ignore", stderr: "ignore" });
    } else {
      Bun.spawn(["xdg-open", url], { stdout: "ignore", stderr: "ignore" });
    }
  } catch (e) {
    ERR("Could not open browser: " + (e.message || e));
  }
}

async function tryLoadWebview() {
  if (process.platform !== "win32") return null;
  try {
    const spec = "webview" + "-bun";
    const mod = await import(spec);
    return mod.Webview || mod.default?.Webview || mod.default;
  } catch {
    return null;
  }
}

function attachSignals() {
  if (attachSignals.done) return;
  attachSignals.done = true;
  const onSignal = (sig) => {
    LOG("signal " + sig);
    shutdown();
  };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  try { process.on("SIGHUP", () => onSignal("SIGHUP")); } catch {}
  process.on("uncaughtException", (e) => {
    ERR("uncaughtException: " + (e?.message || e));
    shutdown();
  });
  process.on("unhandledRejection", (e) => {
    ERR("unhandledRejection: " + (e?.message || e));
  });
}

let mode = "browser";
let WebviewCtor = null;

if (forceWebview && forceBrowser) {
  ERR("Use only one of --browser or --webview");
  process.exit(1);
}

if (!forceBrowser && process.platform === "win32") {
  WebviewCtor = await tryLoadWebview();
  if (WebviewCtor) mode = "webview";
}
if (forceWebview && process.platform !== "win32") {
  LOG("--webview is Windows-only; using browser");
}
if (forceWebview && process.platform === "win32" && !WebviewCtor) {
  ERR("webview-bun not available. Install it or use --browser.");
  process.exit(1);
}
if (forceBrowser || process.platform !== "win32") mode = "browser";
if (mode === "browser") {
  const handleWithBye = (raw) => {
    let msg;
    try { msg = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { return; }
    if (msg.type === "exit") {
      const data = JSON.stringify({ type: "bye" });
      for (const ws of wsClients) {
        try { if (ws.readyState === 1) ws.send(data); } catch {}
      }
      shutdown();
      return;
    }
    handleClientMessage(raw);
  };

  function tokenOk(req) {
    try {
      return new URL(req.url).searchParams.get("t") === WS_TOKEN;
    } catch { return false; }
  }

  let bound = null;
  for (let p = preferredPort; p < preferredPort + 20; p++) {
    try {
      bound = Bun.serve({
        hostname: "127.0.0.1",
        port: p,
        fetch(req, srv) {
          const url = new URL(req.url);
          if (url.pathname === "/ws") {
            if (!tokenOk(req)) return new Response("Unauthorized", { status: 401 });
            if (srv.upgrade(req)) return undefined;
            return new Response("WebSocket upgrade failed", { status: 500 });
          }
          if (url.pathname === "/" || url.pathname === "/index.html") {
            return new Response(buildHtml({ transport: "ws", wsPort: srv.port }), {
              headers: { "Content-Type": "text/html; charset=utf-8" }
            });
          }
          return new Response("Not found", { status: 404 });
        },
        websocket: {
          open(ws) {
            everHadWsClient = true;
            clearIdleExit();
            wsClients.add(ws);
            try {
              ws.send(JSON.stringify({
                type: "hydrate",
                host: saved.host,
                user: saved.user,
                password: saved.password || "",
                history: cmdHistory,
                recent: hostListFromMap(savedHosts)
              }));
            } catch {}
          },
          message(ws, message) {
            handleWithBye(typeof message === "string" ? message : new TextDecoder().decode(message));
          },
          close(ws) {
            wsClients.delete(ws);
            if (everHadWsClient && wsClients.size === 0) scheduleIdleExit();
          }
        }
      });
      break;
    } catch (e) {
      ERR("bind 127.0.0.1:" + p + " failed — " + (e.message || e));
    }
  }
  if (!bound) {
    ERR("Failed to bind 127.0.0.1 ports " + preferredPort + "–" + (preferredPort + 19));
    process.exit(1);
  }
  server = bound;

  const pageUrl = `http://127.0.0.1:${server.port}/`;
  LOG("Local UI: " + pageUrl);
  LOG("UI mode: browser" + (forceBrowser ? " (forced)" : ""));
  openBrowser(pageUrl);
  LOG("Browser mode — Exit button or Ctrl+C to stop.");
  attachSignals();
  await new Promise(() => {});
}

LOG("UI mode: webview");
const webview = new WebviewCtor();
uiWebview = webview;
webview.title = APP_TITLE;

webview.bind("acadrcRpc", (json) => {
  handleClientMessage(json);
  return "ok";
});

function consumeResultObject(data) {
  if (data && data.type === "hostKey" && data.host && data.hash) {
    try { rememberHostKey(data.host, data.hash); } catch (e) { ERR("persist hostKey failed — " + (e?.message || e)); }
    return data;
  }
  if (data && data.type === "screen") {
    pendingScreen = data;
    return takeNextResult();
  }
  return data;
}

function takeNextResult() {
  try {
    if (pendingResults.length) return pendingResults.shift();
    const prefix = basename(RESULT_FILE).replace(/\.json$/, "");
    let names = [];
    try { names = readdirSync(SCRIPT_DIR); } catch { return null; }
    const files = [];
    const seqRe = new RegExp("^" + escapeRe(prefix) + "(?:-(\\d+))?\\.json$");
    for (const name of names) {
      const m = seqRe.exec(name);
      if (!m) continue;
      files.push({ name, seq: m[1] ? parseInt(m[1], 10) : 0 });
    }
    files.sort((a, b) => a.seq - b.seq || a.name.localeCompare(b.name));
    for (const item of files) {
      const fp = join(SCRIPT_DIR, item.name);
      let text = "";
      try { text = readFileSync(fp, "utf8"); } catch { continue; }
      if (!text.trim()) {
        try { unlinkSync(fp); } catch {}
        continue;
      }
      const nl = text.indexOf("\n");
      const line = (nl < 0 ? text : text.slice(0, nl)).trim();
      const rest = nl < 0 ? "" : text.slice(nl + 1);
      try { unlinkSync(fp); } catch {}
      if (rest.trim()) {
        try { writeFileSync(fp, rest); } catch {}
      }
      try { return consumeResultObject(JSON.parse(line)); } catch { continue; }
    }
  } catch {}
  return null;
}

function takeScreenFrame() {
  const s = pendingScreen;
  pendingScreen = null;
  if (s) return s;
  try {
    if (!existsSync(SCREEN_FILE)) return null;
    const text = readFileSync(SCREEN_FILE, "utf8");
    try { unlinkSync(SCREEN_FILE); } catch {}
    if (!text.trim()) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

webview.bind("readShot", (name, offset, len) => {
  let file = name, startAt = offset, count = len;
  if (Array.isArray(name)) {
    file = name[0];
    startAt = name[1];
    count = name[2];
  }
  const base = basename(String(file || ""));
  if (!/^screencap_[A-Za-z0-9._-]+\.png$/.test(base)) return "";
  const fp = join(SCRIPT_DIR, base);
  if (!existsSync(fp)) return "";
  let buf;
  try { buf = readFileSync(fp); } catch { return ""; }
  const start = Math.max(0, +startAt || 0);
  const n = Math.max(1, Math.min(32768, +count || 24576));
  if (start >= buf.length) return "";
  return Buffer.from(buf.subarray(start, start + n)).toString("base64");
});
webview.bind("checkResult", () => {
  const r = takeNextResult();
  return r ? JSON.stringify(r) : "";
});
webview.bind("checkScreen", () => {
  const s = takeScreenFrame();
  return s ? JSON.stringify(s) : "";
});

webview.navigate("data:text/html;charset=utf-8," + encodeURIComponent(buildHtml({ transport: "bind" })));
attachSignals();
webview.run();