import { createServer } from "node:http";
import { readFile, writeFile, stat, mkdir, readdir, access, chmod, realpath, rm, rename } from "node:fs/promises";
import { constants as FS_CONSTANTS, createReadStream, createWriteStream, existsSync, watch } from "node:fs";
import { join, dirname, basename, extname, resolve as resolvePath, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import os from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 39223);
const CDP_PORT = Number(process.env.ANTIGRAVITY_CDP_PORT || 39888);
const CONFIG_DIR = join(os.homedir(), ".gemini/config/wallpaper-engine-control");
const CONFIG_FILE = join(CONFIG_DIR, "theme-config.json");
const CSS_FILE = join(CONFIG_DIR, "custom.css");
const BUNDLED_CSS_NAME = "wallpaper-only.css";
const DEFAULT_CSS_FILE = join(__dirname, BUNDLED_CSS_NAME);
const BUNDLED_CSS_SOURCE = `${BUNDLED_CSS_NAME} (bundled)`;
const PLUGIN_VERSION = JSON.parse(await readFile(join(__dirname, "../../plugin.json"), "utf8")).version;
const MONITOR_DEFAULT_CSS_FILE = join(__dirname, "monitor-skin.css");
const MONITOR_CUSTOM_CSS_FILE = join(CONFIG_DIR, "monitor-custom.css");
const TRAY_HELPER_EXE = join(__dirname, "AntigravityTray.exe");
const SIDECAR_INFO_FILE = join(CONFIG_DIR, "sidecar-info.json");
const isMac = process.platform === "darwin";
const isWin = process.platform === "win32";
const IMPORT_ROOT = join(CONFIG_DIR, "imported-wallpapers");
const IMPORT_LIMIT = 256 * 1024 * 1024;

const DEFAULT_CONFIG = {
  injection: {
    enabled: false,
    lastError: null
  },
  floating: {
    enabled: false,
    material: "liquid",
    gutter: 10,
    radius: 16,
    frosted: {
      opacity: 0.65,
      blur: 24
    },
    liquid: {
      opacity: 0.35,
      refraction: 20,
      wave: 2,
      blur: 8,
      specular: 0.75,
      innerGlow: 0.25
    }
  },
  appearance: {"border": 24, "transparency": 48, "blur": 12, "fidelity": 16, "chatFidelity": 0, "tint": "#141126", "accent": "#b89cff", "chatColor": "#ffffff", "sidebarGlass": true, "leftRadius": 16, "rightRadius": 16},
  tray: {
    closeToTray: true
  },
  wallpaper: {
    enabled: false,
    type: "image",
    url: "",
    blur: 0,
    brightness: 1,
    dim: 0.1,
    fit: "cover"
  },
  launchPerf: {
    enabled: false,
    vulkan: false
  }
};

// 行级相似度：判断 custom.css 是不是随包样式的旧副本
function lineSimilarity(a, b) {
  const la = a.split("\n").map((v) => v.trim()).filter(Boolean);
  if (!la.length) return 1;
  const lb = new Set(b.split("\n").map((v) => v.trim()).filter(Boolean));
  let hit = 0;
  for (const line of la) if (lb.has(line)) hit++;
  return hit / la.length;
}

// 解析"实际生效"的样式表：随包基底 + 用户覆盖，并说明用的是哪一份
async function resolveEffectiveCSS() {
  let baseCSS = "";
  if (existsSync(DEFAULT_CSS_FILE)) {
    try {
      baseCSS = await readFile(DEFAULT_CSS_FILE, "utf8");
    } catch (e) {
      console.warn(`[Sidecar] Error reading bundled ${BUNDLED_CSS_NAME}:`, e);
    }
  }

  let userCSS = "";
  const userExisted = existsSync(CSS_FILE);
  if (userExisted) {
    try {
      userCSS = await readFile(CSS_FILE, "utf8");
    } catch (e) {}
  } else if (baseCSS) {
    try {
      if (!existsSync(CONFIG_DIR)) await mkdir(CONFIG_DIR, { recursive: true });
      await writeFile(CSS_FILE, baseCSS, "utf8");
      console.log("[Sidecar] Auto-initialized custom.css from bundled template");
      userCSS = baseCSS;
    } catch (e) {}
  }

  const norm = (v) => (v || "").replace(/\r\n/g, "\n").trim();
  const nb = norm(baseCSS);
  const nu = norm(userCSS);

  let css = "", source = "none", mode = "none";

  if (!userCSS && !baseCSS) {
    css = ""; source = "none"; mode = "empty";
  } else if (!userCSS) {
    css = baseCSS; source = BUNDLED_CSS_SOURCE; mode = "bundled";
  } else if (!baseCSS) {
    css = userCSS; source = "custom.css"; mode = "custom-only";
  } else if (nu === nb) {
    css = baseCSS; source = BUNDLED_CSS_SOURCE; mode = "identical";
  } else if (nb.startsWith(nu)) {
    // custom.css 只是随包样式的旧副本（纯前缀 / CRLF 差异）→ 视为未自定义
    css = baseCSS; source = BUNDLED_CSS_SOURCE; mode = "stale-copy";
    console.log("[Sidecar] custom.css 是随包样式的旧副本，改用新版内置样式");
  } else if (lineSimilarity(nu, nb) >= 0.9) {
    // 随包样式改了若干行（例如修正选择器）也会让"前缀"判断失效，
    // 用行级相似度兜住：仍认为是旧副本，避免把两份样式叠加注入
    css = baseCSS; source = BUNDLED_CSS_SOURCE; mode = "stale-copy-similar";
    console.log("[Sidecar] custom.css 与随包样式高度重合（旧副本），改用新版内置样式");
  } else {
    css = baseCSS + "\n\n/* ===================== user custom.css overrides ===================== */\n" + userCSS;
    source = `${BUNDLED_CSS_NAME} + custom.css`; mode = "stacked";
  }

  return {
    css, source, mode,
    chars: css.length,
    customExists: userExisted,
    bundledExists: existsSync(DEFAULT_CSS_FILE),
    customChars: userCSS.length,
    bundledChars: baseCSS.length
  };
}

async function getEffectiveCSS() {
  const r = await resolveEffectiveCSS();
  return r.css;
}

async function getEffectiveMonitorCSS() {
  let baseCSS = "";
  if (existsSync(MONITOR_DEFAULT_CSS_FILE)) {
    try {
      baseCSS = await readFile(MONITOR_DEFAULT_CSS_FILE, "utf8");
    } catch (e) {
      console.warn("[Sidecar] Error reading bundled monitor-skin.css:", e);
    }
  }
  let userCSS = "";
  if (existsSync(MONITOR_CUSTOM_CSS_FILE)) {
    try {
      userCSS = await readFile(MONITOR_CUSTOM_CSS_FILE, "utf8");
    } catch (e) {}
  }
  if (baseCSS && userCSS.trim()) {
    return baseCSS + "\n\n/* ===================== user monitor-custom.css overrides ===================== */\n" + userCSS;
  }
  return baseCSS || userCSS || "";
}

function isWallpaperActive(config) {
  const wp = config && config.wallpaper;
  return !!(wp && wp.enabled && wp.type && wp.type !== "none" && wp.url);
}

function computeAppearanceVars(config) {
  const a = (config && config.appearance) || DEFAULT_CONFIG.appearance;
  const clamp = (value, fallback, max = 100) =>
    typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(max, value)) : fallback;
  const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
  const glaze = Math.max(0.10, 0.25 - clamp(a.transparency, 40) * 0.0015);
  const opacity = (fidelity, fallback) => {
    const floor = 0.0059 * clamp(fidelity, fallback);
    return (floor + glaze * (1 - floor)) * 100;
  };
  return {
    accent: color(a.accent, "#b89cff"),
    tint: color(a.tint, "#141126"),
    "chat-color": color(a.chatColor, "#ffffff"),
    border: clamp(a.border, 24) + "%",
    frost: clamp(a.blur, 12, 40) + "px",
    "sidebar-frost": (a.sidebarGlass === false ? 0 : clamp(a.blur, 12, 40)) + "px",
    "sidebar-opacity": (a.sidebarGlass === false ? 72 : opacity(a.fidelity, 16)) + "%",
    "chat-opacity": opacity(a.chatFidelity, 0) + "%",
    "composer-opacity": (glaze * 100) + "%",
    "left-radius": clamp(a.leftRadius, 16, 40) + "px",
    "right-radius": clamp(a.rightRadius, 16, 40) + "px"
  };
}

// 当前生效样式表的来源说明（诊断用，与 getEffectiveCSS 结论保持一致）
async function effectiveCSSSource() {
  const r = await resolveEffectiveCSS();
  const sha = (v) => createHash("sha256").update(v || "", "utf8").digest("hex").slice(0, 12);
  return {
    source: r.source,
    mode: r.mode,
    chars: r.chars,
    customExists: r.customExists,
    bundledExists: r.bundledExists,
    customChars: r.customChars,
    bundledChars: r.bundledChars,
    diverged: r.mode === "stacked",
    customSha: r.customExists ? sha(await readFile(CSS_FILE, "utf8").catch(() => "")) : null,
    bundledSha: r.bundledExists ? sha(await readFile(DEFAULT_CSS_FILE, "utf8").catch(() => "")) : null
  };
}

async function getOrCreateConfig() {
  try {
    if (!existsSync(CONFIG_DIR)) {
      await mkdir(CONFIG_DIR, { recursive: true });
    }
    if (existsSync(CONFIG_FILE)) {
      const text = await readFile(CONFIG_FILE, "utf8");
      const stored = JSON.parse(text);
      return isMac ? deepMerge(structuredClone(DEFAULT_CONFIG), stored) : stored;
    }
  } catch (e) {
    console.error("[Sidecar] Error reading config, fallback to default:", e);
  }
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

// 局部传入的配置与已存配置深合并，避免一次只带 injection 的调用把用户设置整体覆盖掉
function deepMerge(base, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return base;
  const out = { ...(base && typeof base === "object" ? base : {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

async function saveConfig(cfg) {
  try {
    if (!existsSync(CONFIG_DIR)) {
      await mkdir(CONFIG_DIR, { recursive: true });
    }
    await writeFile(CONFIG_FILE, JSON.stringify(cfg, null, 2), "utf8");
  } catch (e) {
    console.error("[Sidecar] Error saving config:", e);
  }
}

async function recordSidecarInfo() {
  try {
    if (!existsSync(CONFIG_DIR)) {
      await mkdir(CONFIG_DIR, { recursive: true });
    }
    await writeFile(SIDECAR_INFO_FILE, JSON.stringify({
      port: PORT,
      cdpPort: CDP_PORT,
      url: `http://127.0.0.1:${PORT}`,
      pid: process.pid,
      updatedAt: new Date().toISOString()
    }, null, 2), "utf8");
  } catch (e) {
    console.error("[Sidecar] Error writing sidecar info:", e);
  }
}

// 端口自发现机制：读取 Chromium / Electron 自动写入的 DevToolsActivePort 文件
async function getDiscoveryPorts(defaultPort) {
  const ports = [];
  const candidateFiles = [
    process.env.AGY_BROWSER_ACTIVE_PORT_FILE,
    process.platform === "win32" && process.env.APPDATA ? join(process.env.APPDATA, "Antigravity", "DevToolsActivePort") : null,
    isMac ? join(os.homedir(), "Library/Application Support/Antigravity/DevToolsActivePort") : null,
    join(os.homedir(), ".config/Antigravity/DevToolsActivePort"),
    join(os.homedir(), ".config/Antigravity-Preview/DevToolsActivePort")
  ].filter(Boolean);

  for (const file of candidateFiles) {
    try {
      if (existsSync(file)) {
        const content = await readFile(file, "utf8");
        const lines = content.trim().split("\n");
        const p = parseInt(lines[0].trim(), 10);
        if (p > 0 && p <= 65535 && !ports.includes(p)) ports.push(p);
      }
    } catch (e) {}
  }

  if (!ports.includes(defaultPort)) ports.push(defaultPort);
  return ports;
}

// ========================================================
// CDP (Chrome DevTools Protocol) 客户端引擎
// 直接直连宿主 Antigravity 窗口，零文件侵入，彻底免疫软件更新
// ========================================================
class CdpEngine {
  constructor(port = CDP_PORT) {
    this.port = port;
    this.ws = null;
    this.seq = 1;
    this.pending = new Map();
    this.connected = false;
    this.connecting = null;
    this.monitorSignatures = new Map();
    this.monitorSyncing = false;
    this.lastMonitorSync = { total: 0, matched: 0, injected: 0 };
    this.bindingHandlers = new Map();
  }

  onBinding(name, handler) {
    this.bindingHandlers.set(name, handler);
  }

  async connect() {
    if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) return true;
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      try {
        const candidatePorts = await getDiscoveryPorts(this.port);
        let mainTarget = null;
        let activePort = this.port;

        for (const p of candidatePorts) {
          try {
            const res = await fetch(`http://127.0.0.1:${p}/json`, { signal: AbortSignal.timeout(1200) });
            if (res.ok) {
              const targets = await res.json();
              mainTarget = targets.find(t => t.type === "page" && /^https?:\/\/(127\.0\.0\.1|localhost):\d+\//.test(t.url));
              if (mainTarget?.webSocketDebuggerUrl?.startsWith(`ws://127.0.0.1:${p}/devtools/page/`)) {
                activePort = p;
                break;
              }
              mainTarget = null;
            }
          } catch (e) {}
        }

        if (!mainTarget || !mainTarget.webSocketDebuggerUrl) {
          this.connected = false;
          return false;
        }

        this.port = activePort;
        if (this.ws) {
          try { this.ws.close(); } catch (e) {}
        }

        this.ws = new WebSocket(mainTarget.webSocketDebuggerUrl);

        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("CDP connect timeout")), 3000);
          this.ws.onopen = () => {
            clearTimeout(timer);
            this.connected = true;
            resolve();
          };
          this.ws.onerror = (err) => {
            clearTimeout(timer);
            reject(err);
          };
        });

        this.ws.onmessage = (evt) => {
          try {
            const msg = JSON.parse(evt.data);
            if (msg.id && this.pending.has(msg.id)) {
              const { resolve, reject } = this.pending.get(msg.id);
              this.pending.delete(msg.id);
              if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
              else resolve(msg.result);
            } else if (msg.method === "Runtime.bindingCalled" && msg.params?.name) {
              const fn = this.bindingHandlers.get(msg.params.name);
              if (fn) {
                Promise.resolve(fn(msg.params.payload)).catch((err) => {
                  console.warn("[CDP Binding Error]:", err?.message || err);
                });
              }
            }
          } catch (e) {}
        };

        this.ws.onclose = () => {
          this.connected = false;
          this.ws = null;
        };

        if (this.bindingHandlers.size > 0) {
          this.call("Runtime.enable").then(() => {
            for (const name of this.bindingHandlers.keys()) {
              this.call("Runtime.addBinding", { name }).catch(() => {});
            }
          }).catch(() => {});
        }

        console.log(`[CDP] Successfully connected to Antigravity host target (Port ${this.port})`);
        return true;
      } catch (e) {
        this.connected = false;
        this.ws = null;
        return false;
      } finally {
        this.connecting = null;
      }
    })();

    return this.connecting;
  }

  call(method, params = {}) {
    return new Promise(async (resolve, reject) => {
      if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
        const ok = await this.connect();
        if (!ok) return reject(new Error(`无法连接到 Antigravity 宿主调试端口 (${this.port})，请确保启动时附带 --remote-debugging-port=${this.port}`));
      }
      const id = this.seq++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("宿主响应超时"));
      }, 4000);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); }
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  async evaluate(fn, ...args) {
    const helperCode = `${hostDomAudit.toString()};\n${hostDomProbe.toString()};\n${hostDomApply.toString()};\n${hostDomUpdateTitleBar.toString()};\n${hostDomSyncTrayHook.toString()};\n${hostDomRealClose.toString()};\n${hostDomEject.toString()};\n${hostDomGetState.toString()};\n`;
    const expr = `(() => {\n${helperCode}\nreturn (${fn.toString()})(${args.map(a => JSON.stringify(a)).join(",")});\n})()`;
    const res = await this.call("Runtime.evaluate", {
      expression: expr,
      returnByValue: true,
      awaitPromise: true
    });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Runtime.evaluate error");
    }
    return res?.result?.value;
  }

  evaluateTarget(wsUrl, fn, ...args) {
    return new Promise((resolve, reject) => {
      let ws;
      let settled = false;
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { ws?.close(); } catch (e) {}
        if (err) reject(err);
        else resolve(val);
      };
      const timer = setTimeout(() => done(new Error("子页面响应超时")), 2500);
      try {
        ws = new WebSocket(wsUrl);
      } catch (err) {
        return done(err);
      }
      ws.onopen = () => {
        const expr = `(${fn.toString()})(${args.map(a => JSON.stringify(a)).join(",")})`;
        try {
          ws.send(JSON.stringify({
            id: 1,
            method: "Runtime.evaluate",
            params: { expression: expr, returnByValue: true, awaitPromise: true }
          }));
        } catch (err) {
          done(err);
        }
      };
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.id !== 1) return;
          if (msg.error) return done(new Error(msg.error.message || JSON.stringify(msg.error)));
          if (msg.result?.exceptionDetails) {
            return done(new Error(msg.result.exceptionDetails.exception?.description || msg.result.exceptionDetails.text || "Subframe evaluate error"));
          }
          done(null, msg.result?.result?.value);
        } catch (err) {
          done(err);
        }
      };
      ws.onerror = () => done(new Error("子页面 WebSocket 连接失败"));
      ws.onclose = () => done(new Error("子页面连接已关闭"));
    });
  }

  async syncMonitorFrames(config, options = {}) {
    if (this.monitorSyncing && !options.force && !options.eject) {
      return this.lastMonitorSync;
    }
    this.monitorSyncing = true;
    try {
      const ok = await this.connect();
      if (!ok) {
        this.lastMonitorSync = { total: 0, matched: 0, injected: 0 };
        return this.lastMonitorSync;
      }

      const res = await fetch(`http://127.0.0.1:${this.port}/json/list`, { signal: AbortSignal.timeout(1500) });
      if (!res.ok) return this.lastMonitorSync;
      const targets = await res.json();
      const candidateTargets = targets.filter(
        t => (
          t.type === "iframe" ||
          t.type === "webview" ||
          t.type === "other" ||
          (t.type === "page" && t.title === "Codex Monitor")
        ) && t.webSocketDebuggerUrl && (!t.url || t.url === "about:srcdoc" || !t.url.startsWith("about:"))
      );

      const aliveIds = new Set(candidateTargets.map(t => t.id));
      for (const oldId of Array.from(this.monitorSignatures.keys())) {
        if (!aliveIds.has(oldId)) this.monitorSignatures.delete(oldId);
      }

      if (options.eject) {
        await Promise.allSettled(
          candidateTargets.map(t => this.evaluateTarget(t.webSocketDebuggerUrl, monitorDomEject))
        );
        this.monitorSignatures.clear();
        this.lastMonitorSync = { total: candidateTargets.length, matched: 0, injected: 0 };
        return this.lastMonitorSync;
      }

      const monitorCSS = options.css !== undefined ? options.css : await getEffectiveMonitorCSS();
      if (!monitorCSS) {
        this.lastMonitorSync = { total: candidateTargets.length, matched: 0, injected: 0 };
        return this.lastMonitorSync;
      }

      const vars = computeAppearanceVars(config);
      const wpOn = isWallpaperActive(config);
      const sig = createHash("sha256")
        .update(monitorCSS + "\n" + JSON.stringify(vars) + "\n" + String(wpOn))
        .digest("hex")
        .slice(0, 16);

      if (options.force) this.monitorSignatures.clear();

      let matched = 0;
      let injected = 0;

      await Promise.allSettled(candidateTargets.map(async (t) => {
        const cached = this.monitorSignatures.get(t.id);
        if (!options.force && cached === "non-monitor" && t.url && !t.url.startsWith("about:")) return;
        if (!options.force && cached === sig) {
          matched++;
          injected++;
          return;
        }
        try {
          const result = await this.evaluateTarget(t.webSocketDebuggerUrl, monitorDomInject, monitorCSS, vars, wpOn);
          if (result?.matched) {
            matched++;
            if (result.injected) {
              injected++;
              this.monitorSignatures.set(t.id, sig);
            }
          } else if (!result?.pending && t.url && !t.url.startsWith("about:")) {
            this.monitorSignatures.set(t.id, "non-monitor");
          }
        } catch (e) {
          this.monitorSignatures.delete(t.id);
        }
      }));

      this.lastMonitorSync = { total: candidateTargets.length, matched, injected };
      return this.lastMonitorSync;
    } catch (e) {
      return this.lastMonitorSync;
    } finally {
      this.monitorSyncing = false;
    }
  }
}

const cdp = new CdpEngine(CDP_PORT);

// ========================================================
// Windows 系统托盘守护控制器（关闭窗口缩到右下角托盘，右键彻底退出）
// ========================================================
function findWindowsAntigravityHost() {
  return new Promise((resolve) => {
    if (!isWin) return resolve(null);
    const ps = spawn("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1 Id, Path | ConvertTo-Json -Compress"
    ], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    let out = "";
    const timer = setTimeout(() => { try { ps.kill(); } catch {} resolve(null); }, 4000);
    ps.stdout.on("data", (d) => { out += d.toString("utf8"); });
    ps.on("error", () => { clearTimeout(timer); resolve(null); });
    ps.on("close", () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(out.trim());
        if (parsed && Number(parsed.Id) > 0) {
          return resolve({ pid: Number(parsed.Id), exe: parsed.Path || "" });
        }
      } catch {}
      resolve(null);
    });
  });
}

class TrayController {
  constructor() {
    this.proc = null;
    this.ready = false;
    this.hidden = false;
    this.hostPid = 0;
    this.hwnd = 0;
    this.starting = null;
    this.quitInProgress = false;
    this.stdoutBuf = "";
    this.lastSyncKey = "";
  }

  getStatus(cfg) {
    const closeToTray = cfg?.tray?.closeToTray !== false;
    return {
      supported: isWin && existsSync(TRAY_HELPER_EXE),
      enabled: closeToTray,
      running: !!this.proc && this.ready,
      hidden: this.hidden,
      hostPid: this.hostPid,
      hwnd: this.hwnd
    };
  }

  async ensureStarted(cfg) {
    if (!isWin || !existsSync(TRAY_HELPER_EXE)) return false;
    if (this.proc && !this.proc.killed) return this.ready;
    if (this.starting) return this.starting;

    this.starting = (async () => {
      try {
        const host = await findWindowsAntigravityHost();
        if (!host || !host.pid) return false;
        this.hostPid = host.pid;
        const closeToTray = cfg?.tray?.closeToTray !== false;
        const args = ["--pid", String(host.pid), "--port", String(PORT)];
        if (host.exe) args.push("--exe", host.exe);
        if (!closeToTray) args.push("--disabled");

        const child = spawn(TRAY_HELPER_EXE, args, {
          stdio: ["pipe", "pipe", "ignore"],
          windowsHide: true
        });
        this.proc = child;
        this.ready = false;
        this.stdoutBuf = "";

        child.stdout.on("data", (chunk) => {
          this.stdoutBuf += chunk.toString("utf8");
          let idx;
          while ((idx = this.stdoutBuf.indexOf("\n")) >= 0) {
            const line = this.stdoutBuf.slice(0, idx).trim();
            this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
            if (!line) continue;
            try {
              const ev = JSON.parse(line);
              void this.handleEvent(ev);
            } catch {}
          }
        });

        child.on("exit", () => {
          const wasActive = this.proc === child;
          if (wasActive) {
            this.proc = null;
            this.ready = false;
            this.hidden = false;
            this.lastSyncKey = "";
            if (!this.quitInProgress) {
              void this.syncHostCloseHook(false);
            }
          }
        });

        child.on("error", () => {
          if (this.proc === child) {
            this.proc = null;
            this.ready = false;
          }
        });

        // Wait briefly for initial ready handshake
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 1200);
          const check = setInterval(() => {
            if (this.ready || !this.proc) {
              clearTimeout(t);
              clearInterval(check);
              resolve();
            }
          }, 40);
        });
        return this.ready;
      } catch (e) {
        console.warn("[Tray] Failed to start helper:", e.message);
        return false;
      } finally {
        this.starting = null;
      }
    })();

    return this.starting;
  }

  send(payload) {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return false;
    try {
      this.proc.stdin.write(JSON.stringify(payload) + "\n");
      return true;
    } catch {
      return false;
    }
  }

  async handleEvent(ev) {
    if (!ev || !ev.event) return;
    if (ev.event === "ready") {
      this.ready = true;
      if (ev.hwnd) this.hwnd = Number(ev.hwnd);
      console.log(`[Tray] Ready for Antigravity PID ${this.hostPid} (HWND ${this.hwnd})`);
      const cfg = await getOrCreateConfig();
      await this.syncHostCloseHook(cfg?.tray?.closeToTray !== false);
    } else if (ev.event === "hidden") {
      this.hidden = true;
    } else if (ev.event === "shown") {
      this.hidden = false;
    } else if (ev.event === "toggle_enabled") {
      const enabled = ev.enabled !== false;
      const cfg = await getOrCreateConfig();
      cfg.tray = Object.assign({ closeToTray: true }, cfg.tray || {}, { closeToTray: enabled });
      await saveConfig(cfg);
      await this.syncHostCloseHook(enabled);
    } else if (ev.event === "quit_requested") {
      this.quitInProgress = true;
      console.log("[Tray] User requested real quit from system tray");
      try {
        if (await cdp.connect()) {
          await cdp.evaluate(hostDomRealClose);
        }
      } catch (e) {
        console.warn("[Tray] CDP real close fallback to WM_CLOSE:", e.message);
      }
    }
  }

  async syncHostCloseHook(enabled, options = {}) {
    if (!isWin) return;
    const effective = !!(enabled && this.ready && this.proc);
    const key = `${effective}:${PORT}`;
    if (!options.force && this.lastSyncKey === key) return;
    try {
      if (await cdp.connect()) {
        await cdp.evaluate(hostDomSyncTrayHook, effective, PORT);
        this.lastSyncKey = key;
      }
    } catch {}
  }

  async setEnabled(enabled) {
    const val = !!enabled;
    const cfg = await getOrCreateConfig();
    cfg.tray = Object.assign({ closeToTray: true }, cfg.tray || {}, { closeToTray: val });
    await saveConfig(cfg);
    if (val) {
      await this.ensureStarted(cfg);
    }
    this.send({ cmd: "set_enabled", enabled: val });
    await this.syncHostCloseHook(val, { force: true });
    return this.getStatus(cfg);
  }

  hide(showBalloon = true) {
    if (!this.ready) return false;
    return this.send({ cmd: "hide", balloon: !!showBalloon });
  }

  show() {
    if (!this.ready) return false;
    return this.send({ cmd: "show" });
  }

  shutdown(restoreHiddenWindow = true) {
    if (!this.proc) return;
    this.send({ cmd: "quit_helper", restore: restoreHiddenWindow && !this.quitInProgress });
    try { this.proc.stdin?.end(); } catch {}
    this.proc = null;
    this.ready = false;
  }
}

const tray = new TrayController();

cdp.onBinding("__agTrayAction", async (payload) => {
  if (payload === "hide") {
    const cfg = await getOrCreateConfig();
    if (cfg?.tray?.closeToTray !== false) {
      if (!tray.ready) await tray.ensureStarted(cfg);
      tray.hide(true);
    }
  } else if (payload === "show") {
    tray.show();
  }
});

// ========================================================
// 宿主 DOM 注入与操作函数（通过 CDP 在主窗口中执行）
// ========================================================
// ========================================================
// 宿主 DOM 兼容性巡检
// 注入前必须先通过巡检；任何必需项缺失都直接终止注入，绝不做"尽力而为"的破坏性写入。
// 返回结构化结果，供 UI 展示与用户决策。
// ========================================================
function hostDomProbe() {
  const checks = [];
  const add = (id, label, ok, required, detail) => {
    checks.push({ id, label, ok: !!ok, required: !!required, detail: detail || "" });
  };

  // 1. 根节点
  let root = null;
  let rootHow = "";
  if (document.getElementById("root")) { root = document.getElementById("root"); rootHow = "#root"; }
  else if (document.querySelector(".agy-shell")) { root = document.querySelector(".agy-shell"); rootHow = ".agy-shell"; }
  else if (document.body) { root = document.body; rootHow = "body(fallback)"; }
  add("root", "应用根节点", root, true, root ? rootHow : "未找到 #root / .agy-shell / body");

  // 2. 可写样式容器
  const styleHost = document.head || document.documentElement;
  add("style-host", "样式挂载点 (head)", !!styleHost, true, styleHost ? styleHost.tagName.toLowerCase() : "不可用");

  // 3. 左侧边栏容器
  const leftSidebar =
    document.querySelector(".agy-shell > div.flex-1 > div.relative.flex > div.flex:first-child") ||
    document.querySelector("[data-testid='conversation-list-sidebar']") ||
    document.querySelector("[data-testid='sidebar']") ||
    document.querySelector("[data-testid='left-sidebar']") ||
    document.querySelector("div[style*='clamp(256px']");
  add("left-sidebar", "左侧边栏容器", leftSidebar, true,
    leftSidebar
      ? "已匹配"
      : "官方 DOM 结构可能已变更，或当前不在主对话界面（请回到主界面后点『重新校验』）");

  // 4. 对话滚动视口（仅影响滚动遮罩，不阻塞注入）
  const viewport = document.querySelector("[data-testid='autoscroll-viewport']");
  add("chat-viewport", "对话滚动视口", viewport, false,
    viewport ? "已匹配" : "缺失，仅滚动淡出遮罩失效");

  // 5. 输入栏 composer（仅影响输入栏材质，不阻塞注入）
  const composer =
    document.querySelector("[data-testid='composer']") ||
    document.querySelector("textarea") ||
    document.querySelector("[contenteditable='true']");
  add("composer", "输入栏 composer", composer, false,
    composer ? "已匹配" : "未匹配到输入栏");

  // 6. 右侧边栏 / Auxiliary Pane（可选）
  const aux =
    document.querySelector("[data-testid='sidecar-iframe-slot']") ||
    document.querySelector("[data-testid='aux-pane-sash']") ||
    document.querySelector("[data-testid='toggle-aux-sidebar']") ||
    document.querySelector("[data-testid='auxiliary-pane']") ||
    document.querySelector(".auxiliary-pane");
  add("aux-pane", "右侧边栏 (Auxiliary Pane)", aux, false,
    aux ? "已匹配" : "未匹配（可选，仅影响侧栏材质）");

  const failed = checks.filter((c) => c.required && !c.ok);

  return {
    ok: failed.length === 0,
    injected: !!document.getElementById("ag-user-theme"),
    wallpaperLayer: !!document.getElementById("ag-wallpaper-container"),
    checks,
    failed: failed.map((c) => c.label),
    hostTitle: (document.title || "").slice(0, 120),
    origin: (typeof location !== "undefined" ? location.origin : ""),
    ts: Date.now()
  };
}

// ========================================================
// 宿主结构诊断
// 目的：把"部分样式没生效"变成可回传的结构化数据 ——
// 哪个样式面存在、选择器命中几个、最终计算样式是否真的被改写。
// ========================================================
function hostDomAudit() {
  const surface = (id, label, selector, opts) => {
    const o = opts || {};
    let els = [];
    try { els = Array.from(document.querySelectorAll(selector)); } catch (e) {
      return { id, label, selector, count: 0, optional: !!o.optional, error: e.message };
    }
    const el = els[0];
    if (!el) return { id, label, selector, count: 0, optional: !!o.optional, present: false };
    const cs = getComputedStyle(el);
    const radius = parseFloat(cs.borderTopLeftRadius) || 0;
    const marginTop = parseFloat(cs.marginTop) || 0;
    const width = parseFloat(cs.width) || 0;
    const backdrop = (cs.backdropFilter && cs.backdropFilter !== "none")
      ? cs.backdropFilter
      : (cs.webkitBackdropFilter && cs.webkitBackdropFilter !== "none") ? cs.webkitBackdropFilter : "none";

    // 判定方式：
    //   card     —— 吃到圆角 / 外边距 / 模糊，任一即可认为卡片化生效
    //   position —— 规则用的是 top/left 偏移，检查 top 是否被改写
    const top = parseFloat(cs.top);
    let applied = true;
    if (o.card) applied = radius > 0 || marginTop > 0 || backdrop !== "none";
    else if (o.position) applied = !Number.isNaN(top) && top > 0;
    // 折叠状态（如右侧面板收起时 width=0）不算失败
    const collapsed = o.collapsible ? (width === 0) : false;

    // 不能只看元素自身：左侧边栏和中央面板的材质画在 ::before 上。
    // 元素自身 backdrop-filter:none 是刻意规避 Chromium 嵌套滤镜限制，并非材质缺失。
    const readPaint = (pseudo) => {
      const style = getComputedStyle(el, pseudo);
      const bd = style.backdropFilter && style.backdropFilter !== "none"
        ? style.backdropFilter
        : style.webkitBackdropFilter && style.webkitBackdropFilter !== "none"
          ? style.webkitBackdropFilter
          : "none";
      return {
        content: String(style.content || "").slice(0, 40),
        backgroundColor: String(style.backgroundColor || "").slice(0, 160),
        backgroundImage: String(style.backgroundImage || "none").slice(0, 240),
        backdrop: String(bd).slice(0, 240),
        opacity: style.opacity,
        zIndex: style.zIndex,
        position: style.position,
        overflow: style.overflow
      };
    };
    const selfPaint = readPaint(null);
    const beforePaint = readPaint("::before");
    const glassExpected = ["sidebar", "main-pane", "aux-pane"].includes(id);
    const glassFilter = [selfPaint.backdrop, beforePaint.backdrop]
      .some((v) => v !== "none" && /blur\(|ag-filter-liquid-refract/.test(v));

    return {
      id, label, selector,
      count: els.length,
      present: true,
      optional: !!o.optional,
      collapsed,
      tag: el.tagName.toLowerCase(),
      cls: String(el.className || "").slice(0, 140),
      radius, marginTop, width, backdrop, top,
      glassExpected,
      glassFilter,
      paint: { self: selfPaint, before: beforePaint },
      browserHoleAncestor: String(el.className || "").includes("browser-hole-ancestor"),
      applied,
      status: collapsed ? "collapsed" : (applied ? "applied" : "not-applied")
    };
  };

  const S = [
    surface("sidebar", "左侧边栏卡片", ".agy-shell > div.flex-1 > div.relative.flex > div.flex:first-child", { card: true }),
    surface("sheet", "主容器 .agy-sheet", ".agy-sheet", {}),
    surface("main-pane", "中央主面板", ".agy-sheet > div.relative.flex.w-full.h-full > div.flex:first-child", { card: true }),
    surface("aux-pane", "右侧辅助面板", ".agy-sheet > div.relative.flex.w-full.h-full > div:last-child", { card: true, collapsible: true, optional: true }),
    surface("composer", "输入栏", ".surface-composer", { card: true, optional: true }),
    surface("viewport", "对话滚动视口", "[data-testid='autoscroll-viewport']", { optional: true }),
    surface("settings", "设置弹窗", ".settings-modal-container", { optional: true, card: true }),
    surface("titlebar", "顶栏", "div:has(> .flex.items-center.pl-2 > [data-testid='app-icon-new-conversation-button'])", { position: true, optional: true })
  ];

  const outline = (el, depth, budget) => {
    if (!el || depth < 0 || budget.n <= 0) return null;
    budget.n--;
    const kids = [];
    for (const c of Array.from(el.children).slice(0, 6)) {
      if (budget.n <= 0) break;
      kids.push(outline(c, depth - 1, budget));
    }
    return {
      tag: el.tagName.toLowerCase(),
      cls: String(el.className || "").slice(0, 100),
      testid: (el.getAttribute && el.getAttribute("data-testid")) || undefined,
      children: kids.filter(Boolean)
    };
  };

  const injectedEl = document.getElementById("ag-user-theme");
  const shell = document.querySelector(".agy-shell");
  const required = S.filter((s) => s.present && !s.collapsed);

  return {
    ts: Date.now(),
    view: (document.title || "").slice(0, 120),
    injected: !!injectedEl,
    injectedChars: injectedEl ? (injectedEl.textContent || "").length : 0,
    material: document.documentElement.getAttribute("data-ag-material") || "none",
    bodyClass: String(document.body.className || "").slice(0, 120),
    userAgent: navigator.userAgent,
    hasShell: !!shell,
    hasSheet: !!document.querySelector(".agy-sheet"),
    browserHole: {
      shell: String((shell && shell.className) || "").includes("browser-hole-ancestor"),
      sheet: String((document.querySelector(".agy-sheet") || {}).className || "").includes("browser-hole-ancestor"),
      count: document.querySelectorAll(".browser-hole-ancestor").length
    },
    floatingVars: (() => {
      const ds = getComputedStyle(document.documentElement);
      const v = (n) => ds.getPropertyValue(n).trim();
      return {
        material: document.documentElement.getAttribute("data-ag-material") || "none",
        gutter: v("--ag-gutter"),
        radius: v("--ag-glass-radius"),
        glassOpacity: v("--ag-glass-opacity"),
        glassBlur: v("--ag-glass-blur"),
        liquidOpacity: v("--ag-liquid-opacity"),
        liquidBlur: v("--ag-liquid-blur"),
        liquidRefract: v("--ag-liquid-refraction")
      };
    })(),
    paint: (() => {
      const bg = (el) => {
        if (!el) return null;
        const cs = getComputedStyle(el);
        return {
          color: String(cs.backgroundColor || "").slice(0, 40),
          image: String(cs.backgroundImage || "").slice(0, 40)
        };
      };
      const wpEl = document.getElementById("ag-wallpaper-container");
      const wpImg = document.getElementById("ag-wallpaper-img");
      return {
        html: bg(document.documentElement),
        body: bg(document.body),
        shell: bg(document.querySelector(".agy-shell")),
        wallpaper: {
          layer: !!wpEl,
          layerZ: wpEl ? getComputedStyle(wpEl).zIndex : null,
          imgSrc: wpImg ? String(wpImg.getAttribute("src") || "").slice(0, 80) : null,
          imgLoaded: wpImg ? (wpImg.complete && wpImg.naturalWidth > 0) : false,
          imgSize: wpImg && wpImg.naturalWidth ? wpImg.naturalWidth + "x" + wpImg.naturalHeight : null
        }
      };
    })(),
    surfaces: S,
    summary: {
      total: required.length,
      applied: required.filter((s) => s.applied).length,
      collapsed: S.filter((s) => s.collapsed).map((s) => s.label),
      absent: S.filter((s) => !s.present).map((s) => s.label),
      notApplied: required.filter((s) => !s.applied).map((s) => s.label),
      materialMissing: required.filter((s) => s.glassExpected && !s.glassFilter).map((s) => s.label)
    },
    outline: shell ? outline(shell, 2, { n: 45 }) : outline(document.body, 2, { n: 30 })
  };
}

function hostDomInject(userCSS, config, sidecarPort) {
  try {
    // ── 注入前闸门：兼容性巡检 ──
    const probe = hostDomProbe();
    if (!probe.ok) {
      throw new Error(
        "宿主 DOM 兼容性校验未通过，已终止注入：" + probe.failed.join("、") +
        "（官方界面可能已更新，请等待插件适配）"
      );
    }

    const root = document.getElementById("root") || document.querySelector(".agy-shell") || document.body;
    if (!root) {
      throw new Error("宿主界面尚未就绪或 DOM 根节点不可访问");
    }

    let el = document.getElementById("ag-user-theme");
    if (!el) {
      el = document.createElement("style");
      el.id = "ag-user-theme";
      (document.head || document.documentElement).appendChild(el);
    }
    el.textContent = userCSS;

    // Apply theme config（内部任何异常都会冒泡到下面的 catch）
    hostDomApply(config, sidecarPort);

    // ── 左侧边栏超窄拖拽增强（允许拖到比原生 200-224px 更窄，最低 148px） ──
    try {
      const rootEl = document.documentElement;
      const STORAGE_KEY = "ag-left-sidebar-width";
      const MIN_W = 148;
      const MAX_NARROW_W = 240;
      const DEFAULT_W = 188;

      const applyNarrowWidth = (w) => {
        if (typeof w === "number" && Number.isFinite(w) && w >= MIN_W && w <= MAX_NARROW_W) {
          rootEl.style.setProperty("--ag-left-sidebar-width", `${Math.round(w)}px`);
          rootEl.setAttribute("data-ag-left-narrow", "on");
        } else {
          rootEl.removeAttribute("data-ag-left-narrow");
          rootEl.style.removeProperty("--ag-left-sidebar-width");
        }
      };

      const savedRaw = Number(window.localStorage?.getItem(STORAGE_KEY));
      if (Number.isFinite(savedRaw) && savedRaw >= MIN_W && savedRaw <= MAX_NARROW_W) {
        applyNarrowWidth(savedRaw);
      } else {
        applyNarrowWidth(DEFAULT_W);
      }

      if (!window.__agLeftNarrowResizeController) {
        const ac = new AbortController();
        let dragging = false;
        let startLeft = 0;

        const getSidebarBox = () => {
          const split = document.querySelector('[data-testid="sidebar-split"]');
          const panel = split && split.firstElementChild;
          if (!panel) return null;
          const rect = panel.getBoundingClientRect();
          if (rect.width < 40) return null;
          return { panel, rect };
        };

        const isNearDivider = (ev) => {
          const box = getSidebarBox();
          if (!box) return null;
          const target = ev.target;
          const onHandle = target && target.closest && target.closest('[data-testid="sidebar-split"] [role="separator"], [data-testid="sidebar-split"] .cursor-col-resize');
          if (onHandle || Math.abs(ev.clientX - box.rect.right) <= 8) {
            return box;
          }
          return null;
        };

        window.addEventListener("pointerdown", (ev) => {
          if (ev.button !== 0) return;
          const box = isNearDivider(ev);
          if (!box) return;
          dragging = true;
          startLeft = box.rect.left;
        }, { capture: true, signal: ac.signal });

        window.addEventListener("pointermove", (ev) => {
          if (!dragging) return;
          const nextW = Math.round(ev.clientX - startLeft);
          if (nextW < 80) return; // 让原生折叠逻辑处理彻底收起
          if (nextW <= MAX_NARROW_W) {
            const clamped = Math.max(MIN_W, nextW);
            applyNarrowWidth(clamped);
            try { window.localStorage?.setItem(STORAGE_KEY, String(clamped)); } catch (e) {}
          } else {
            applyNarrowWidth(null);
            try { window.localStorage?.removeItem(STORAGE_KEY); } catch (e) {}
          }
        }, { capture: true, signal: ac.signal });

        const stopDrag = () => { dragging = false; };
        window.addEventListener("pointerup", stopDrag, { capture: true, signal: ac.signal });
        window.addEventListener("pointercancel", stopDrag, { capture: true, signal: ac.signal });

        window.addEventListener("dblclick", (ev) => {
          const box = isNearDivider(ev);
          if (!box) return;
          applyNarrowWidth(DEFAULT_W);
          try { window.localStorage?.setItem(STORAGE_KEY, String(DEFAULT_W)); } catch (e) {}
        }, { capture: true, signal: ac.signal });

        window.__agLeftNarrowResizeController = ac;
      }
    } catch (e) {}

    // ── 注入后校验：确认真的挂上了 ──
    const applied = document.getElementById("ag-user-theme");
    if (!applied) {
      throw new Error("样式表挂载校验失败：#ag-user-theme 未挂载");
    }
    const expectedLen = (userCSS || "").length;
    const actualLen = (applied.textContent || "").length;
    if (expectedLen > 0 && actualLen !== expectedLen) {
      throw new Error(`样式表挂载校验失败：期望 ${expectedLen} 字符，实际 ${actualLen} 字符`);
    }

    const wp = config && config.wallpaper;
    const wallpaperOn = !!(wp && wp.enabled && wp.type && wp.type !== "none");
    if (wallpaperOn) {
      const container = document.getElementById("ag-wallpaper-container");
      if (!container) {
        throw new Error("壁纸层校验失败：#ag-wallpaper-container 未创建");
      }
      const cs = getComputedStyle(container);
      if (cs.position !== "fixed" || cs.pointerEvents !== "none" || cs.zIndex !== "-99999") {
        throw new Error(
          `壁纸层校验失败：position=${cs.position} pointer-events=${cs.pointerEvents} z-index=${cs.zIndex}`
        );
      }
    }

    return {
      success: true,
      verified: {
        styleChars: actualLen,
        wallpaperLayer: wallpaperOn,
        injected: true
      },
      probe
    };
  } catch (err) {
    // 失败必须干净回滚，不留半套样式
    try { hostDomEject(); } catch (e) {}
    throw err;
  }
}

function hostDomApply(config, sidecarPort) {
  if (!config) return;
  const docStyle = document.documentElement.style;

  const floating = config.floating?.enabled === true;
  document.body?.classList.toggle("ag-floating-disabled", !floating);
  if (!floating) {
    document.documentElement.removeAttribute("data-ag-material");
    document.getElementById("ag-liquid-glass-svg")?.remove();
  }
  if (floating) {
    const f = config.floating;
    const material = f.material || "liquid";
    document.documentElement.setAttribute("data-ag-material", material);

    if (f.gutter !== undefined) {
      docStyle.setProperty("--ag-gutter", `${f.gutter}px`);
      docStyle.setProperty("--ag-gutter-half", `${f.gutter / 2}px`);
    }
    if (f.radius !== undefined) docStyle.setProperty("--ag-glass-radius", `${f.radius}px`);

    const frosted = f.frosted || {};
    const fOpacity = frosted.opacity !== undefined ? frosted.opacity : (f.opacity !== undefined ? f.opacity : 0.65);
    const fBlur = frosted.blur !== undefined ? frosted.blur : (f.blur !== undefined ? f.blur : 24);
    docStyle.setProperty("--ag-glass-opacity", `${fOpacity}`);
    docStyle.setProperty("--ag-glass-blur", `${fBlur}px`);

    // 兼容社区常见毛玻璃主题变量规范 (如 AreSet01/antigravity-theme 等)
    docStyle.setProperty("--glass-blur", `${fBlur}px`);
    docStyle.setProperty("--glass-alpha", `${fOpacity}`);
    docStyle.setProperty("--glass-opacity", `${fOpacity}`);
    docStyle.setProperty("--glass-radius", `${f.radius}px`);
    docStyle.setProperty("--gutter", `${f.gutter}px`);
    docStyle.setProperty("--sidebar-blur", `${fBlur}px`);

    const liquid = f.liquid || {};
    const lOpacity = liquid.opacity !== undefined ? liquid.opacity : 0.35;
    const lRefract = liquid.refraction !== undefined ? liquid.refraction : 20;
    const lWave = liquid.wave !== undefined ? liquid.wave : 2;
    const lBlur = liquid.blur !== undefined ? liquid.blur : 8;
    const lSpecular = liquid.specular !== undefined ? liquid.specular : 0.75;
    const lInnerGlow = liquid.innerGlow !== undefined ? liquid.innerGlow : 0.25;

    docStyle.setProperty("--ag-liquid-opacity", `${lOpacity}`);
    docStyle.setProperty("--ag-liquid-blur", `${lBlur}px`);
    docStyle.setProperty("--ag-liquid-specular", `${lSpecular}`);
    docStyle.setProperty("--ag-liquid-inner-glow", `${lInnerGlow}`);

    let svg = document.getElementById("ag-liquid-glass-svg");
    if (!svg) {
      svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.id = "ag-liquid-glass-svg";
      svg.setAttribute("style", "position: absolute; width: 0; height: 0; pointer-events: none; overflow: hidden;");
      svg.setAttribute("aria-hidden", "true");
      svg.innerHTML = `
      <defs>
        <filter id="ag-filter-liquid-refract" x="-20%" y="-20%" width="140%" height="140%" filterUnits="objectBoundingBox">
          <feTurbulence id="ag-filter-turb" type="fractalNoise" baseFrequency="0.015" numOctaves="3" result="noise" />
          <feGaussianBlur in="noise" stdDeviation="3" result="smoothNoise" />
          <feDisplacementMap id="ag-filter-disp" in="SourceGraphic" in2="smoothNoise" scale="20" xChannelSelector="R" yChannelSelector="G" result="refracted" />
        </filter>
      </defs>`;
      (document.body || document.documentElement).appendChild(svg);
    }
    const disp = document.getElementById("ag-filter-disp");
    if (disp) disp.setAttribute("scale", `${lRefract}`);
    const turb = document.getElementById("ag-filter-turb");
    if (turb) turb.setAttribute("baseFrequency", `${(lWave * 0.0075).toFixed(4)}`);

  }

  if (config.appearance) {
    const a = config.appearance;
    const clamp = (value, fallback, max = 100) =>
      typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(max, value)) : fallback;
    const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
    const glaze = Math.max(0.10, 0.25 - clamp(a.transparency, 40) * 0.0015);
    const opacity = (fidelity, fallback) => {
      const floor = 0.0059 * clamp(fidelity, fallback);
      return (floor + glaze * (1 - floor)) * 100;
    };
    const vars = {
      accent: color(a.accent, "#b89cff"),
      tint: color(a.tint, "#141126"),
      "chat-color": color(a.chatColor, "#ffffff"),
      border: clamp(a.border, 24) + "%",
      frost: clamp(a.blur, 12, 40) + "px",
      "sidebar-frost": (a.sidebarGlass === false ? 0 : clamp(a.blur, 12, 40)) + "px",
      "sidebar-opacity": (a.sidebarGlass === false ? 72 : opacity(a.fidelity, 16)) + "%",
      "chat-opacity": opacity(a.chatFidelity, 0) + "%",
      "composer-opacity": (glaze * 100) + "%",
      "left-radius": clamp(a.leftRadius, 16, 40) + "px",
      "right-radius": clamp(a.rightRadius, 16, 40) + "px"
    };
    for (const [key, value] of Object.entries(vars)) docStyle.setProperty("--ag-dsh-" + key, value);
  }

  if (config.wallpaper) {
    const wp = config.wallpaper;
    const mediaFilter = `blur(${wp.blur || 0}px) brightness(${wp.brightness ?? 1}) contrast(${wp.contrast ?? 1}) saturate(${wp.saturation ?? 1})`;
    // 供 CSS 判断是否该让出官方自带底色（2.29.0 起 .agy-sheet 自带白底 + 径向渐变）
    const wpOn = !!(wp.enabled && wp.type && wp.type !== "none" && wp.url);
    document.documentElement.setAttribute("data-ag-wallpaper", wpOn ? "on" : "off");
    if (navigator.platform.startsWith("Mac")) document.documentElement.setAttribute("data-ag-platform", "mac");
    void hostDomUpdateTitleBar(wpOn);

    if (wp.blur !== undefined) docStyle.setProperty("--ag-wallpaper-blur", `${wp.blur}px`);
    if (wp.brightness !== undefined) docStyle.setProperty("--ag-wallpaper-brightness", `${wp.brightness}`);
    if (wp.dim !== undefined) docStyle.setProperty("--ag-wallpaper-dim", `${wp.dim}`);
    if (wp.fit !== undefined) docStyle.setProperty("--ag-wallpaper-fit", wp.fit);

    let container = document.getElementById("ag-wallpaper-container");
    if (!container) {
      container = document.createElement("div");
      container.id = "ag-wallpaper-container";
      container.innerHTML = `
        <img id="ag-wallpaper-img" style="display:none;" />
        <video id="ag-wallpaper-video" autoplay loop muted playsinline style="display:none;"></video>
        <div id="ag-wallpaper-overlay"></div>
      `;
      const root = document.getElementById("root") || document.body;
      if (root && root.parentElement) {
        root.parentElement.insertBefore(container, root);
      } else if (document.body) {
        document.body.appendChild(container);
      }
    }

    // 防御性内联样式：确保背景壁纸永远沉在最底层，绝不会阻挡或遮盖操作界面
    container.style.cssText = "position: fixed !important; top: 0 !important; left: 0 !important; width: 100vw !important; height: 100vh !important; z-index: -99999 !important; pointer-events: none !important; overflow: hidden !important; background: transparent !important;";

    const img = document.getElementById("ag-wallpaper-img");
    const video = document.getElementById("ag-wallpaper-video");
    const overlay = document.getElementById("ag-wallpaper-overlay");
    const opacity = Number.isFinite(wp.opacity) ? String(Math.min(1, Math.max(0, wp.opacity))) : "";

    if (img) {
      img.style.position = "absolute";
      img.style.top = "0";
      img.style.left = "0";
      img.style.width = "100%";
      img.style.height = "100%";
      img.style.objectFit = wp.fit || "cover";
      img.style.filter = mediaFilter;
      img.style.opacity = opacity;
      img.style.objectPosition = "center";
    }

    if (video) {
      video.style.position = "absolute";
      video.style.top = "0";
      video.style.left = "0";
      video.style.width = "100%";
      video.style.height = "100%";
      video.style.objectFit = wp.fit || "cover";
      video.style.filter = mediaFilter;
      video.style.opacity = opacity;
      video.style.objectPosition = "center";
    }

    if (overlay) {
      overlay.style.position = "absolute";
      overlay.style.inset = "0";
      overlay.style.pointerEvents = "none";
      overlay.style.background = `rgba(0, 0, 0, ${wp.dim ?? 0.1})`;
    }

    function resolveMediaUrl(rawUrl) {
      if (!rawUrl) return "";
      if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://") || rawUrl.startsWith("data:") || rawUrl.startsWith("blob:")) {
        return rawUrl;
      }
      let clean = rawUrl;
      if (clean.startsWith("file://")) clean = clean.slice(7);
      return `http://127.0.0.1:${sidecarPort}/api/media?file=${encodeURIComponent(clean)}`;
    }

    const resolvedUrl = resolveMediaUrl(wp.url);
    if (img && (!wpOn || wp.type !== "image")) img.removeAttribute("src");
    if (video && !video.wallpaperPlayback) {
      const lifecycle = new AbortController();
      const options = { signal: lifecycle.signal };
      const sync = () => {
        if (!video.isConnected || video.dataset.active !== "true") return;
        if (video.dataset.paused === "true" ||
            (document.hidden && video.dataset.pauseOnHidden === "true")) {
          if (!video.paused) video.pause();
        } else if (video.paused && !video.error) {
          video.play().catch(() => {});
        }
      };
      document.addEventListener("visibilitychange", sync, options);
      window.addEventListener("focus", sync, options);
      video.wallpaperPlayback = { lifecycle, sync };
    }
    if (video) {
      video.dataset.active = String(wpOn && wp.type === "video" && !!resolvedUrl);
      video.dataset.pauseOnHidden = String(wp.pauseOnHidden !== false);
      video.dataset.paused = String(wp.paused === true);
      video.autoplay = wp.paused !== true;
    }

    if (!wp.enabled || wp.type === "none" || !resolvedUrl) {
      if (img) img.style.display = "none";
      if (video) {
        video.style.display = "none";
        try { video.pause(); } catch (e) {}
      }
    } else if (wp.type === "video") {
      if (img) img.style.display = "none";
      if (video) {
        video.style.display = "block";
        video.muted = true;
        video.defaultMuted = true;
        video.loop = true;
        video.playsInline = true;
        if (video.src !== resolvedUrl) {
          video.src = resolvedUrl;
        }
        video.playbackRate = wp.playbackRate ?? 1;
        video.wallpaperPlayback.sync();
      }
    } else if (wp.type === "image") {
      if (video) {
        video.style.display = "none";
        try { video.pause(); } catch (e) {}
      }
      if (img) {
        img.style.display = "block";
        if (img.src !== resolvedUrl) {
          img.src = resolvedUrl;
        }
      }
    }
  }
}

async function hostDomUpdateTitleBar(active) {
  const native = window.electronNative;
  const bar = document.querySelector('[data-testid="title-menu-bar"]');
  if (navigator.platform !== "Win32" || typeof native?.setTitleBarOverlay !== "function" || !bar) return;

  const root = document.documentElement;
  if (!active && root.dataset.agWallpaperCaption !== "glass") return;
  const normal = getComputedStyle(bar);
  const colors = active
    ? { color: "#00000000", symbolColor: "#f0f4ff" }
    : { color: normal.backgroundColor, symbolColor: normal.color };
  try {
    await native.setTitleBarOverlay(colors);
    if (active) root.dataset.agWallpaperCaption = "glass";
    else delete root.dataset.agWallpaperCaption;
  } catch {
    // Builds with custom-drawn window buttons can reject the native overlay call.
  }
}

function hostDomSyncTrayHook(enabled, sidecarPort) {
  const active = !!enabled;
  window.__agTrayCloseEnabled = active;
  window.__agTraySidecarPort = sidecarPort || 0;
  window.__agTrayAllowRealClose = false;

  const updateCloseBtnTitle = () => {
    const closeBtn = document.querySelector('[data-testid="window-control-close"]');
    if (!closeBtn) return;
    if (window.__agTrayCloseEnabled) {
      closeBtn.setAttribute("title", "最小化到系统托盘（右键托盘退出 · Shift+点击直接退出）");
    } else {
      closeBtn.setAttribute("title", "Close");
    }
  };

  if (active && !window.__agTrayCloseListener) {
    window.__agTrayCloseListener = (event) => {
      const target = event.target;
      const closeBtn = target && target.closest ? target.closest('[data-testid="window-control-close"]') : null;
      if (!closeBtn) return;
      if (!window.__agTrayCloseEnabled || window.__agTrayAllowRealClose || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (typeof window.__agTrayAction === "function") {
        try {
          window.__agTrayAction("hide");
          return;
        } catch {}
      }
      if (window.__agTraySidecarPort) {
        fetch(`http://127.0.0.1:${window.__agTraySidecarPort}/api/tray/hide`, { method: "POST" }).catch(() => {});
      }
    };
    document.addEventListener("click", window.__agTrayCloseListener, true);
  } else if (!active && window.__agTrayCloseListener) {
    document.removeEventListener("click", window.__agTrayCloseListener, true);
    window.__agTrayCloseListener = null;
  }

  updateCloseBtnTitle();
  return { hooked: active, hasBinding: typeof window.__agTrayAction === "function" };
}

function hostDomRealClose() {
  window.__agTrayAllowRealClose = true;
  window.__agTrayCloseEnabled = false;
  if (window.__agTrayCloseListener) {
    document.removeEventListener("click", window.__agTrayCloseListener, true);
    window.__agTrayCloseListener = null;
  }
  const closeBtn = document.querySelector('[data-testid="window-control-close"]');
  if (closeBtn) closeBtn.setAttribute("title", "Close");
  if (window.electronNative && typeof window.electronNative.close === "function") {
    window.electronNative.close();
    return { closedVia: "electronNative" };
  }
  if (closeBtn) {
    closeBtn.click();
    return { closedVia: "button" };
  }
  window.close();
  return { closedVia: "window.close" };
}

function hostDomEject() {
  document.getElementById("ag-wallpaper-img")?.removeAttribute("src");
  hostDomSyncTrayHook(false, 0);
  document.getElementById("ag-user-theme")?.remove();

  const wp = document.getElementById("ag-wallpaper-container");
  if (wp) {
    wp.querySelector("video")?.wallpaperPlayback?.lifecycle.abort();
    wp.remove();
  }

  const svg = document.getElementById("ag-liquid-glass-svg");
  if (svg) svg.remove();

  const sub = document.getElementById("ag-subframe-radius");
  if (sub) sub.remove();

  document.documentElement.removeAttribute("data-ag-material");
  document.documentElement.removeAttribute("data-ag-wallpaper");
  document.documentElement.removeAttribute("data-ag-platform");
  document.documentElement.removeAttribute("data-ag-left-narrow");
  if (window.__agLeftNarrowResizeController) {
    try { window.__agLeftNarrowResizeController.abort(); } catch (e) {}
    delete window.__agLeftNarrowResizeController;
  }
  void hostDomUpdateTitleBar(false);
  document.body?.classList.remove("ag-floating-disabled");

  const style = document.documentElement.style;
  const props = [];
  for (let i = 0; i < style.length; i++) {
    const prop = style[i];
    if (prop && prop.startsWith("--ag-")) props.push(prop);
  }
  props.forEach(p => style.removeProperty(p));
  style.removeProperty("--ag-wallpaper-fit");

  return { success: true };
}

function hostDomGetState() {
  const el = document.getElementById("ag-user-theme");
  const wp = document.getElementById("ag-wallpaper-container");
  const image = document.getElementById("ag-wallpaper-img");
  const video = document.getElementById("ag-wallpaper-video");
  const mat = document.documentElement.getAttribute("data-ag-material");
  const docStyle = document.documentElement.style;
  return {
    isInjected: !!el,
    hasWallpaper: !!wp,
    wallpaperReady: (image?.style.display === "block" && image.naturalWidth > 0)
      || (video?.style.display === "block" && video.videoWidth > 0 && !video.error),
    visibility: document.visibilityState,
    video: (() => {
      return video && video.style.display !== "none" ? { ready: video.readyState, time: video.currentTime, frames: video.getVideoPlaybackQuality().totalVideoFrames, paused: video.paused, width: video.videoWidth, error: video.error?.code ?? null } : null;
    })(),
    material: mat || "none",
    glassBlur: docStyle.getPropertyValue("--ag-glass-blur") || null,
    liquidBlur: docStyle.getPropertyValue("--ag-liquid-blur") || null
  };
}

// ========================================================
// 插件侧栏 iframe（Codex Monitor）皮肤注入与回滚函数
// 仅命中 Codex Monitor iframe，绝不干扰其他第三方插件视图
// ========================================================
function monitorDomInject(monitorCSS, vars, wpOn) {
  const pending = document.readyState === "loading" || !document.body || document.body.children.length === 0;
  const isMonitor =
    document.title === "Codex Monitor" ||
    !!document.querySelector(".shell #chat-pane, #multi-task-deck, #route-options");
  if (!isMonitor) {
    return { matched: false, injected: false, pending };
  }
  const styleHost = document.head || document.documentElement;
  if (!styleHost) {
    return { matched: true, injected: false };
  }
  let el = document.getElementById("ag-monitor-skin");
  if (!el) {
    el = document.createElement("style");
    el.id = "ag-monitor-skin";
    styleHost.appendChild(el);
  }
  if (el.textContent !== monitorCSS) {
    el.textContent = monitorCSS;
  }
  const root = document.documentElement;
  root.setAttribute("data-ag-monitor-skin", "on");
  root.setAttribute("data-ag-wallpaper", wpOn ? "on" : "off");
  if (vars && typeof vars === "object") {
    for (const [key, value] of Object.entries(vars)) {
      root.style.setProperty("--ag-dsh-" + key, value);
    }
  }
  return { matched: true, injected: !!document.getElementById("ag-monitor-skin"), chars: (el.textContent || "").length };
}

function monitorDomEject() {
  const el = document.getElementById("ag-monitor-skin");
  if (el) el.remove();
  const root = document.documentElement;
  root.removeAttribute("data-ag-monitor-skin");
  root.removeAttribute("data-ag-wallpaper");
  const style = root.style;
  const props = [];
  for (let i = 0; i < style.length; i++) {
    const prop = style[i];
    if (prop && prop.startsWith("--ag-")) props.push(prop);
  }
  props.forEach(p => style.removeProperty(p));
  return { success: true };
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
  ".ogg": "video/ogg"
};

let debouncedSaveTimer = null;

// ========================================================
// 引擎启动性能参数管理（需重启 Antigravity 生效，独立开关控制）
// ========================================================
const WRAPPER_PATH = join(os.homedir(), ".local/bin/antigravity");
const WRAPPER_BACKUP_PATH = join(CONFIG_DIR, "antigravity.wrapper.bak");

function computeRecommendedLaunchPerf() {
  const cpuThreads = Math.max(1, (os.cpus() || []).length);
  const totalMemGB = Math.max(1, Math.round(os.totalmem() / 1073741824));
  // 按逻辑核心数一半动态分配光栅线程，范围限制在 2~8，避免低配机过载
  const rasterThreads = Math.min(8, Math.max(2, Math.floor(cpuThreads / 2)));
  // 按物理内存分档分配 V8 堆上限，低内存机器保守控制避免 OOM
  const maxOldSpaceMB = totalMemGB >= 32
    ? 12288
    : (totalMemGB >= 16 ? 8192 : (totalMemGB >= 12 ? 6144 : (totalMemGB >= 8 ? 4096 : 2048)));
  return { cpuThreads, totalMemGB, rasterThreads, maxOldSpaceMB };
}

async function detectRunningHostFlags() {
  const active = { detected: false, rasterThreads: null, maxOldSpaceMB: null, vulkan: false, raw: "" };
  if (process.platform !== "linux") return active;
  try {
    const entries = await readdir("/proc");
    for (const name of entries) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const raw = (await readFile(`/proc/${name}/cmdline`, "utf8")).replace(/\0/g, " ").trim();
        if (!raw) continue;
        if ((raw.includes("/opt/Antigravity/antigravity") || raw.includes("/usr/bin/antigravity")) && !raw.includes("--type=") && !raw.includes("register_loader.js")) {
          active.detected = true;
          active.raw = raw;
          const mRaster = raw.match(/--num-raster-threads=(\d+)/);
          if (mRaster) active.rasterThreads = Number(mRaster[1]);
          const mHeap = raw.match(/--max-old-space-size=(\d+)/);
          if (mHeap) active.maxOldSpaceMB = Number(mHeap[1]);
          active.vulkan = /--enable-features=[^\s]*Vulkan/.test(raw);
          break;
        }
      } catch {}
    }
  } catch {}
  return active;
}

function buildLaunchCliArgs(launchPerf, rec) {
  const args = [`--remote-debugging-port="$CDP_PORT"`];
  if (launchPerf && launchPerf.enabled) {
    args.push(`--num-raster-threads=${rec.rasterThreads}`);
    args.push(`--js-flags="--max-old-space-size=${rec.maxOldSpaceMB}"`);
    if (launchPerf.vulkan) {
      args.push(`--enable-features=Vulkan,DefaultANGLEVulkan,VulkanFromANGLE`);
    }
  }
  return args;
}

async function inspectLaunchPerfStatus(cfg) {
  const rec = computeRecommendedLaunchPerf();
  const lp = Object.assign({ enabled: false, vulkan: false }, cfg?.launchPerf || {});
  const supported = process.platform === "linux";
  let wrapperText = "";
  let hasWrapper = false;
  if (supported && existsSync(WRAPPER_PATH)) {
    hasWrapper = true;
    try { wrapperText = await readFile(WRAPPER_PATH, "utf8"); } catch {}
  }
  const wrapperHasPerf = /--num-raster-threads=/.test(wrapperText) || /--max-old-space-size=/.test(wrapperText);
  const wrapperHasVulkan = /--enable-features=[^\n]*Vulkan/.test(wrapperText);
  // 若配置从未显式设置过，但本机包装器已存在性能参数，自动同步显示状态
  if (cfg && cfg.launchPerf === undefined && wrapperHasPerf) {
    lp.enabled = true;
    lp.vulkan = wrapperHasVulkan;
  }

  const active = await detectRunningHostFlags();
  const activeHasPerf = !!(active.rasterThreads || active.maxOldSpaceMB);
  const needsRestart = supported && active.detected && (
    (lp.enabled !== activeHasPerf) ||
    (lp.enabled && lp.vulkan !== active.vulkan)
  );

  const previewArgs = buildLaunchCliArgs(lp, rec)
    .map(a => a.replace('"$CDP_PORT"', "39888"))
    .join(" ");

  return {
    supported,
    platform: process.platform,
    wrapperPath: supported ? WRAPPER_PATH : null,
    hasWrapper,
    wrapperHasPerf,
    wrapperHasVulkan,
    config: lp,
    recommended: rec,
    active,
    needsRestart,
    cliPreview: `antigravity ${previewArgs}`
  };
}

async function applyLaunchWrapper(launchPerf) {
  if (process.platform !== "linux") {
    return { updated: false, reason: "当前仅 Linux 自动写入启动包装器，其他平台请手动附加下方启动参数" };
  }
  const rec = computeRecommendedLaunchPerf();
  const realBin = existsSync("/usr/bin/antigravity")
    ? "/usr/bin/antigravity"
    : (existsSync("/opt/Antigravity/antigravity") ? "/opt/Antigravity/antigravity" : "/usr/bin/antigravity");

  const binDir = dirname(WRAPPER_PATH);
  if (!existsSync(binDir)) await mkdir(binDir, { recursive: true });
  if (!existsSync(CONFIG_DIR)) await mkdir(CONFIG_DIR, { recursive: true });

  if (existsSync(WRAPPER_PATH) && !existsSync(WRAPPER_BACKUP_PATH)) {
    try {
      const orig = await readFile(WRAPPER_PATH, "utf8");
      if (!orig.includes("Theme Control Center")) {
        await writeFile(WRAPPER_BACKUP_PATH, orig, "utf8");
      }
    } catch {}
  }

  const args = buildLaunchCliArgs(launchPerf, rec);
  const script = [
    "#!/usr/bin/env bash",
    "# Managed by Antigravity Theme Control Center",
    "CDP_PORT=39888",
    "if ss -ltn 2>/dev/null | grep -qE '(:|\\])39888\\b'; then",
    "  CDP_PORT=0",
    "fi",
    `exec ${realBin} \\`,
    ...args.map(a => `  ${a} \\`),
    '  "$@"',
    ""
  ].join("\n");

  await writeFile(WRAPPER_PATH, script, "utf8");
  await chmod(WRAPPER_PATH, 0o755);

  // 确保桌面启动器指向 ~/.local/bin/antigravity（仅在不存在时创建，不破坏用户自定义）
  const desktopDir = join(os.homedir(), ".local/share/applications");
  const desktopFile = join(desktopDir, "antigravity.desktop");
  if (!existsSync(desktopFile)) {
    try {
      await mkdir(desktopDir, { recursive: true });
      await writeFile(desktopFile, [
        "[Desktop Entry]",
        "Name=Antigravity",
        "Comment=Experience liftoff",
        "GenericName=Agentic Platform",
        `Exec=${WRAPPER_PATH} %U`,
        "Icon=antigravity",
        "Type=Application",
        "StartupNotify=false",
        "StartupWMClass=Antigravity",
        "Categories=Development;Utility;",
        ""
      ].join("\n"), "utf8");
    } catch {}
  }

  return { updated: true, wrapperPath: WRAPPER_PATH };
}

// ========================================================
// 媒体文件检查 / 本地文件选择 / 目录浏览
// ========================================================

const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif", ".svg"]);
const VIDEO_EXT = new Set([".mp4", ".webm", ".mov", ".m4v", ".mkv", ".avi", ".ogv"]);

function normalizeLocalPath(raw) {
  if (!raw) return "";
  let p = String(raw).trim();
  if (p.startsWith("file://")) {
    try { p = decodeURIComponent(p.slice(7)); } catch { p = p.slice(7); }
  }
  if (p.startsWith("~")) p = join(os.homedir(), p.slice(1));
  return p;
}

async function checkMediaFile(rawPath) {
  const filePath = normalizeLocalPath(rawPath);
  const out = { path: filePath, exists: false, readable: false, isFile: false, size: 0, mime: null, reason: "" };
  if (!filePath) { out.reason = "路径为空"; return out; }
  if (!filePath.startsWith(sep) && !/^[A-Za-z]:[\\/]/.test(filePath)) {
    out.reason = "不是绝对路径";
    return out;
  }
  out.exists = existsSync(filePath);
  if (!out.exists) { out.reason = "文件不存在"; return out; }
  try {
    const st = await stat(filePath);
    out.isFile = st.isFile();
    out.size = st.size;
    if (!out.isFile) { out.reason = "不是普通文件（可能是目录）"; return out; }
  } catch (e) {
    out.reason = "无法读取文件状态：" + e.message;
    return out;
  }
  try {
    await access(filePath, FS_CONSTANTS.R_OK);
    out.readable = true;
  } catch (e) {
    out.reason = "没有读取权限";
    return out;
  }
  const ext = extname(filePath).toLowerCase();
  out.mime = MIME_TYPES[ext] || null;
  out.kind = IMAGE_EXT.has(ext) ? "image" : VIDEO_EXT.has(ext) ? "video" : "unknown";
  if (out.size === 0) out.reason = "文件为空 (0 字节)";
  return out;
}

// 用原生 GTK 对话框（zenity）取绝对路径 —— 浏览器 <input type=file> 拿不到完整路径
function pickWithNativeDialog(kind) {
  return new Promise((resolve) => {
    const filters = kind === "video"
      ? ["--file-filter=视频文件 | *.mp4 *.webm *.mov *.m4v *.mkv *.avi", "--file-filter=所有文件 | *"]
      : ["--file-filter=图片文件 | *.jpg *.jpeg *.png *.webp *.gif *.bmp *.avif", "--file-filter=所有文件 | *"];

    const args = [
      "--file-selection",
      `--title=${kind === "video" ? "选择动态壁纸视频" : "选择壁纸图片"}`,
      "--filename=" + os.homedir() + "/",
      ...filters
    ];

    let child;
    try {
      child = spawn("zenity", args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return resolve({ ok: false, code: "NO_DIALOG", error: "无法启动 zenity：" + e.message });
    }

    let out = "";
    let errOut = "";
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };

    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch (e) {}
      done({ ok: false, code: "TIMEOUT", error: "对话框等待超时" });
    }, 10 * 60 * 1000);

    child.stdout.on("data", (d) => { out += d.toString(); });
    child.stderr.on("data", (d) => { errOut += d.toString(); });

    child.on("error", (e) => {
      const noBin = e && e.code === "ENOENT";
      done({
        ok: false,
        code: noBin ? "NO_DIALOG" : "DIALOG_FAILED",
        error: noBin ? "系统未安装 zenity，改用内置文件浏览器" : e.message
      });
    });

    child.on("close", (code) => {
      if (code === 0) {
        const picked = out.trim();
        if (!picked) return done({ ok: false, code: "CANCELLED" });
        return done({ ok: true, path: picked });
      }
      if (code === 1) return done({ ok: false, code: "CANCELLED" });
      done({
        ok: false,
        code: "DIALOG_FAILED",
        error: (errOut.trim() || `zenity 退出码 ${code}`)
      });
    });
  });
}

// 内置目录浏览器兜底（zenity 不可用 / 远程环境）
async function listDirectory(rawDir) {
  const target = normalizeLocalPath(rawDir) || os.homedir();
  const dir = resolvePath(target);
  let st;
  try {
    st = await stat(dir);
  } catch (e) {
    const err = new Error(e.code === "ENOENT" ? "目录不存在：" + dir
      : e.code === "EACCES" ? "没有访问权限：" + dir
      : "无法读取目录：" + e.message);
    err.status = e.code === "ENOENT" ? 404 : e.code === "EACCES" ? 403 : 500;
    throw err;
  }
  if (!st.isDirectory()) {
    const err = new Error("不是目录：" + dir);
    err.status = 400;
    throw err;
  }
  const entries = await readdir(dir, { withFileTypes: true });
  const dirs = [];
  const files = [];
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      dirs.push({ name: e.name, path: full, type: "dir" });
    } else if (e.isFile()) {
      const ext = extname(e.name).toLowerCase();
      const kind = IMAGE_EXT.has(ext) ? "image" : VIDEO_EXT.has(ext) ? "video" : null;
      if (!kind) continue;
      files.push({ name: e.name, path: full, type: kind });
    }
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, "zh"));
  files.sort((a, b) => a.name.localeCompare(b.name, "zh"));
  const parent = dirname(dir);
  return {
    dir,
    parent: parent === dir ? null : parent,
    home: os.homedir(),
    entries: [...dirs, ...files]
  };
}

const STEAM_ROOT = isMac ? join(os.homedir(), "Library/Application Support/Steam")
  : join(process.env["ProgramFiles(x86)"] || "C:/Program Files (x86)", "Steam");
const WORKSHOP_ROOT = process.env.WALLPAPER_ENGINE_WORKSHOP || join(STEAM_ROOT, "steamapps/workshop/content/431960");
const WORKSHOP_MEDIA = new Set([".mp4", ".webm", ".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"]);
const IMPORT_MEDIA = new Set([...WORKSHOP_MEDIA, ".mov", ".m4v", ".bmp"]);

async function allowedMediaPath(raw) {
  if (isMac && raw) {
    const candidate = normalizeLocalPath(raw);
    const parts = relative(IMPORT_ROOT, candidate).split(sep);
    if (parts.length === 2 && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(parts[0])
      && IMPORT_MEDIA.has(extname(parts[1]).toLowerCase())) {
      try {
        const root = await realpath(IMPORT_ROOT);
        const canonical = await realpath(candidate);
        if (canonical === join(root, ...parts)) return canonical;
      } catch {}
    }
  }
  return await engineFile(normalizeLocalPath(raw)) || workshopMediaPath(raw);
}

async function importWallpaper(req, res, url) {
  const name = basename(url.searchParams.get("name") || "");
  const ext = extname(name).toLowerCase();
  const size = Number(req.headers["content-length"]);
  if (!IMPORT_MEDIA.has(ext) || /[?#\\\x00-\x1f]/.test(name) || Buffer.byteLength(name) > 240 || !(size > 0 && size <= IMPORT_LIMIT)) {
    return res.writeHead(400).end(JSON.stringify({ error: "请选择受支持的图片或视频，单个文件最大 256 MB。" }));
  }
  const folder = join(IMPORT_ROOT, randomUUID());
  const destination = join(folder, name);
  const temporary = join(folder, ".upload");
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    let received = 0;
    const limit = new Transform({
      transform(chunk, _encoding, done) {
        received += chunk.length;
        if (received > size) return done(new Error("文件大小超出限制"));
        done(null, chunk);
      }
    });
    await pipeline(req, limit, createWriteStream(temporary, { flags: "wx", mode: 0o600 }));
    if (received !== size) throw new Error("文件上传不完整");
    await rename(temporary, destination);
    res.writeHead(201).end(JSON.stringify({ path: destination }));
  } catch {
    await rm(folder, { recursive: true, force: true }).catch(() => {});
    if (!res.destroyed) res.writeHead(500).end(JSON.stringify({ error: "保存壁纸失败" }));
  }
}

const mediaReader = join(__dirname, "../../media-win/ChatGptSkinStudio.exe");
const hasReader = process.platform === "win32" && existsSync(mediaReader);
const runReader = promisify(execFile);
const projectMedia = new Map();
const pendingMedia = new Map();
const liveScenes = new Map();
const selectedScenes = new Set();

// Both the preview and the host subscribe to the same Wallpaper Engine window.
function subscribeScene(id, response) {
  let scene = liveScenes.get(id);
  if (!scene) {
    if (liveScenes.size >= 4) return response.writeHead(429).end();
    const child = spawn(mediaReader, ["--engine-stream", id], {
      windowsHide: true, stdio: ["pipe", "pipe", "ignore"]
    });
    scene = {child, viewers: new Set(), timer: null};
    liveScenes.set(id, scene);
    const finish = () => {
      if (liveScenes.get(id) !== scene) return;
      liveScenes.delete(id);
      clearTimeout(scene.timer);
      child.stdin.end();
      for (const viewer of scene.viewers) {
        if (!viewer.headersSent) viewer.writeHead(503);
        viewer.end();
      }
    };
    child.on("error", finish);
    child.on("exit", finish);
    child.stdin.on("error", finish);
    let buffer = Buffer.alloc(0);
    child.stdout.on("data", chunk => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      while (buffer.length >= 4) {
        const length = buffer.readUInt32LE(0);
        if (!length || length > 16 * 1024 * 1024) return finish();
        if (buffer.length < length + 4) return;
        const frame = buffer.subarray(4, 4 + length);
        buffer = buffer.subarray(4 + length);
        for (const viewer of scene.viewers) {
          if (viewer.destroyed || viewer.writableNeedDrain) continue;
          if (!viewer.headersSent) viewer.writeHead(200, {
            "Content-Type": "multipart/x-mixed-replace; boundary=skinframe",
            "Cache-Control": "no-store"
          });
          viewer.write("--skinframe\r\nContent-Type: image/jpeg\r\nContent-Length: " + length + "\r\n\r\n");
          viewer.write(frame);
          viewer.write("\r\n");
        }
      }
    });
  }
  clearTimeout(scene.timer);
  scene.viewers.add(response);
  response.once("close", () => {
    scene.viewers.delete(response);
    if (scene.viewers.size || liveScenes.get(id) !== scene) return;
    scene.timer = setTimeout(() => {
      liveScenes.delete(id);
      scene.child.stdin.end();
    }, 500);
  });
}
let inventoryRequest;

async function engineCommand(command, ...args) {
  await mkdir(CONFIG_DIR, { recursive: true });
  const report = join(CONFIG_DIR, "media-" + randomUUID() + ".json");
  try {
    await runReader(mediaReader, [command, ...args, report], { windowsHide: true, timeout: 960000 });
    return JSON.parse(await readFile(report, "utf8"));
  } catch {
    const error = await readFile(report + ".error.txt", "utf8").catch(() => "");
    throw new Error(error.split(/\r?\n/)[0].replace(/^System\.\w+: /, "") || "无法读取壁纸，请检查安装和原素材。");
  } finally {
    await Promise.all([report, report + ".error.txt"].map(file => rm(file, {force:true}).catch(() => {})));
  }
}

async function engineInventory() {
  if (!inventoryRequest) {
    inventoryRequest = engineCommand("--engine-inventory").then(items => {
      const projects = items.map(item => ({
        id: item.Id, title: item.Title, kind: item.Kind, preview: item.Preview,
        media: ["image","video"].includes(item.Kind) ? item.Path : null,
        problem: item.Problem, resolve: true
      }));
      projectMedia.clear();
      for (const project of projects) projectMedia.set(project.id, project);
      return projects;
    }).finally(() => { inventoryRequest = null; });
  }
  return inventoryRequest;
}

async function engineFile(file) {
  if (!hasReader || !isAbsolute(file) || !IMPORT_MEDIA.has(extname(file).toLowerCase())) return null;
  const canonical = await realpath(file).catch(() => null);
  if (!canonical || relative(file, canonical) !== "") return null;
  const data = join(process.env.LOCALAPPDATA || join(os.homedir(), "AppData/Local"), "ChatGptSkinStudio");
  const local = relative(data, canonical).split(sep).join("/");
  if (/^(?:extracted\/[a-f0-9]{24}\/original\.(?:png|jpg|mp4|webm|m4v)|compatible\/[a-f0-9]{24}\.(?:mp4|png)|engine-recordings\/wallpaper-[a-f0-9]{24}\.mp4)$/i.test(local))
    return canonical;
  if (!projectMedia.size) await engineInventory().catch(() => {});
  for (const project of projectMedia.values()) {
    if ([project.preview, project.media].some(path => path && relative(path, canonical) === "")) return canonical;
  }
  return null;
}

async function workshopMediaPath(raw) {
  const file = normalizeLocalPath(raw);
  if (!isAbsolute(file) || !WORKSHOP_MEDIA.has(extname(file).toLowerCase())) return null;
  const inside = (base, candidate) => {
    const parts = relative(base, candidate).split(sep);
    return parts.length === 2 && /^\d+$/.test(parts[0]) && !!parts[1];
  };
  if (!inside(WORKSHOP_ROOT, file)) return null;
  try {
    const base = await realpath(WORKSHOP_ROOT);
    const canonical = await realpath(file);
    return inside(base, canonical) ? canonical : null;
  } catch {
    return null;
  }
}

async function workshopWallpapers() {
  if (hasReader) return engineInventory();
  const directories = await readdir(WORKSHOP_ROOT, { withFileTypes: true });
  const projects = await Promise.all(directories.filter(entry => entry.isDirectory() && /^\d+$/.test(entry.name)).map(async entry => {
    try {
      const folder = join(WORKSHOP_ROOT, entry.name);
      const project = JSON.parse((await readFile(join(folder, "project.json"), "utf8")).replace(/^\uFEFF/, ""));
      const kind = String(project.type || "image").toLowerCase();
      const preview = typeof project.preview === "string" ? await workshopMediaPath(join(folder, project.preview)) : null;
      const candidate = typeof project.file === "string" ? join(folder, project.file) : "";
      const media = dirname(candidate) === folder ? await workshopMediaPath(candidate) : null;
      return { id: entry.name, title: String(project.title || entry.name), kind, media, preview,
        problem: media ? "" : "此版本只能显示封面，请用完整 Windows 包提取场景或导入渲染后的视频。" };
    } catch {
      return null;
    }
  }));
  return projects.filter(Boolean).sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
}

const server = createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (isMac && ![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host)) {
    res.writeHead(403).end();
    return;
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (isMac && url.pathname === "/api/import" && req.method === "POST") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    const origin = req.headers.origin;
    if ((origin !== url.origin && origin !== "plugin://theme-control-center") || req.headers["x-skin-import"] !== "1") {
      res.writeHead(403).end(JSON.stringify({ error: "请从本机皮肤控制台选择文件" }));
      return;
    }
    await importWallpaper(req, res, url);
    return;
  }

  if (req.method === "POST" && req.headers.origin) {
    const origin = req.headers.origin;
    const ownPanel = /^plugin:\/\/theme-control-center(?:[./:-]|$)/.test(origin);
    if (!ownPanel && origin !== url.origin && (isMac || origin !== "null")) {
      res.writeHead(403).end();
      return;
    }
  }
  if (["/api/pick", "/api/browse", "/api/launch-perf"].includes(url.pathname) && req.method === "POST") {
    res.writeHead(404).end();
    return;
  }
  if (url.pathname === "/api/browse") {
    res.writeHead(404).end();
    return;
  }
  if (url.pathname === "/api/workshop/resolve" && req.method === "POST") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    const id = url.searchParams.get("id");
    const project = projectMedia.get(id);
    const record = url.searchParams.get("record") === "1";
    if (!hasReader || !project || req.headers["x-skin-media"] !== "1" ||
        !['127.0.0.1:' + PORT, 'localhost:' + PORT].includes(req.headers.host) ||
        (record && !["scene", "web"].includes(project.kind))) {
      res.writeHead(403).end(JSON.stringify({error:"请从本机壁纸库选择作品。"}));
      return;
    }
    if (!record && ["scene", "web"].includes(project.kind)) {
      selectedScenes.add(id);
      res.end(JSON.stringify({media: "engine-live:" + id, kind: "image", description: "Wallpaper Engine · 实时合成"}));
      return;
    }
    const key = id + (record ? ":record" : "");
    try {
      if (!pendingMedia.has(key)) {
        if (record && [...pendingMedia.keys()].some(item => item.endsWith(":record"))) throw new Error("已有场景正在录制，请稍后再试。");
        if (pendingMedia.size >= 2) throw new Error("正在处理其他壁纸，请稍后再试。");
        pendingMedia.set(key, engineCommand(record ? "--engine-record" : "--engine-media", id)
          .finally(() => pendingMedia.delete(key)));
      }
      const result = await pendingMedia.get(key);
      if (!(await engineFile(result.Path))) throw new Error("请安装 FFmpeg 以转换此格式。");
      res.end(JSON.stringify({media: result.Path, kind: result.Kind, description: result.Description}));
    } catch (error) {
      res.writeHead(422).end(JSON.stringify({error: error.message}));
    }
    return;
  }
  if (url.pathname === "/api/workshop" && req.method === "GET") {
    try {
      const wallpapers = await workshopWallpapers();
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(wallpapers));
    } catch {
      res.writeHead(503, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "Wallpaper Engine 创意工坊目录不可读" }));
    }
    return;
  }

  // API: Get status & CDP connectivity
  if (url.pathname === "/api/status" && req.method === "GET") {
    const cfg = await getOrCreateConfig();
    const cdpOk = await cdp.connect();
    let hostState = null;
    if (cdpOk) {
      try {
        hostState = await cdp.evaluate(hostDomGetState);
      } catch (e) {}
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      cdpConnected: cdpOk,
      cdpPort: cdp.port,
      isInjected: hostState?.isInjected === true,
      hostState,
      monitorSkin: cdp.lastMonitorSync,
      tray: tray.getStatus(cfg),
      config: cfg
    }));
    return;
  }

  // API: Windows System Tray controls (close-to-tray, show/hide, real quit)
  if (url.pathname === "/api/tray/status" && req.method === "GET") {
    const cfg = await getOrCreateConfig();
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(tray.getStatus(cfg)));
    return;
  }
  if (url.pathname === "/api/tray/hide" && req.method === "POST") {
    const cfg = await getOrCreateConfig();
    if (!tray.ready) await tray.ensureStarted(cfg);
    const ok = tray.hide(true);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok, tray: tray.getStatus(cfg) }));
    return;
  }
  if (url.pathname === "/api/tray/show" && req.method === "POST") {
    const cfg = await getOrCreateConfig();
    const ok = tray.show();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok, tray: tray.getStatus(cfg) }));
    return;
  }
  if (url.pathname === "/api/tray/toggle" && req.method === "POST") {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", async () => {
      try {
        const payload = body ? JSON.parse(body) : {};
        const status = await tray.setEnabled(payload.enabled !== false);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, tray: status }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
    return;
  }
  if (url.pathname === "/api/tray/quit" && req.method === "POST") {
    tray.quitInProgress = true;
    try {
      if (await cdp.connect()) await cdp.evaluate(hostDomRealClose);
    } catch {}
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // API: 宿主结构诊断（哪个样式面没生效、DOM 轮廓、生效样式表来源）
  if (url.pathname === "/api/audit" && req.method === "GET") {
    try {
      const cdpOk = await cdp.connect();
      const version = { plugin: PLUGIN_VERSION, cdpPort: cdp.port, sidecarPort: PORT };
      if (!cdpOk) {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ ok: false, error: `无法连接宿主 CDP 端口 ${cdp.port}`, css: await effectiveCSSSource(), version }));
        return;
      }
      const audit = await cdp.evaluate(hostDomAudit);
      const css = await effectiveCSSSource();
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({
        ok: true,
        host: { title: audit.hostTitle, ua: audit.userAgent },
        css,
        version,
        audit
      }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  // API: Inject theme via CDP（先巡检 → 再注入 → 再验证；任一环节失败即回滚并报错）
  if (url.pathname === "/api/inject" && req.method === "POST") {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", async () => {
      let probe = null;
      try {
        const stored = await getOrCreateConfig();
        const payload = body ? JSON.parse(body) : stored;
        // 与已存配置合并：部分字段的调用（如只带 injection）不再清空壁纸/悬浮设置
        const cfg = deepMerge(stored, payload.config || payload);

        // Load bundled base CSS + optional user custom overrides
        const userCSS = await getEffectiveCSS();

        const cdpOk = await cdp.connect();
        if (!cdpOk) {
          throw new Error(`无法连接到 Antigravity 宿主调试端口 (${cdp.port})。请使用官方包装器启动或附带 --remote-debugging-port=${cdp.port}`);
        }

        // ── 步骤 1：注入前兼容性巡检（不写任何东西） ──
        probe = await cdp.evaluate(hostDomProbe);
        if (!probe || !probe.ok) {
          const failedLabels = (probe && probe.failed && probe.failed.length)
            ? probe.failed.join("、")
            : "宿主 respond 异常";
          const err = new Error(`兼容性校验未通过，已取消注入：${failedLabels}`);
          err.code = "COMPAT_FAILED";
          err.checks = (probe && probe.checks) || [];
          throw err;
        }

        // ── 步骤 2：注入（页面内还有一道闸门与注入后自检） ──
        const result = await cdp.evaluate(hostDomInject, userCSS, cfg, PORT);
        if (!result || !result.success) {
          const err = new Error("注入执行未返回成功状态");
          err.code = "INJECT_FAILED";
          throw err;
        }

        cfg.injection = cfg.injection || {};
        cfg.injection.enabled = true;
        cfg.injection.lastError = null;
        await saveConfig(cfg);
        const monitorSync = await cdp.syncMonitorFrames(cfg, { force: true }).catch(() => null);
        if (isWin && cfg?.tray?.closeToTray !== false) {
          await tray.ensureStarted(cfg).catch(() => {});
          await tray.syncHostCloseHook(true, { force: true }).catch(() => {});
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          success: true,
          isInjected: true,
          verified: result.verified || null,
          monitorSkin: monitorSync,
          checks: (result.probe && result.probe.checks) || probe.checks
        }));
      } catch (err) {
        console.error("[CDP Inject Error]:", err);
        try {
          if (cdp.connected) {
            await cdp.evaluate(hostDomEject);
          }
        } catch (e) {}

        try {
          const cfg = await getOrCreateConfig();
          cfg.injection = cfg.injection || {};
          cfg.injection.enabled = false;
          cfg.injection.lastError = err.message;
          await saveConfig(cfg);
        } catch (e) {}

        const status = err.code === "COMPAT_FAILED" ? 409 : 500;
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          success: false,
          error: err.message,
          code: err.code || "INJECT_ERROR",
          checks: err.checks || (probe && probe.checks) || []
        }));
      }
    });
    return;
  }

  // API: 只做兼容性巡检，不注入（供 UI 预检与"重新校验"）
  if (url.pathname === "/api/diagnose" && req.method === "GET") {
    try {
      const cdpOk = await cdp.connect();
      if (!cdpOk) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          connected: false,
          ok: false,
          error: `无法连接宿主 CDP 端口 ${cdp.port}`,
          checks: []
        }));
        return;
      }
      const probe = await cdp.evaluate(hostDomProbe);
      const hostState = await cdp.evaluate(hostDomGetState).catch(() => null);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ connected: true, ...probe, hostState }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ connected: cdp.connected, ok: false, error: err.message, checks: [] }));
    }
    return;
  }

  // API: Eject theme via CDP
  if (url.pathname === "/api/eject" && req.method === "POST") {
    try {
      const cdpOk = await cdp.connect();
      if (cdpOk) {
        await cdp.evaluate(hostDomEject);
        await cdp.syncMonitorFrames(null, { eject: true }).catch(() => {});
      }
      const cfg = await getOrCreateConfig();
      cfg.injection = cfg.injection || {};
      cfg.injection.enabled = false;
      cfg.injection.lastError = null;
      await saveConfig(cfg);

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true, isInjected: false }));
    } catch (err) {
      console.error("[CDP Eject Error]:", err);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // API: Realtime theme change via CDP
  if (url.pathname === "/api/theme-change" && req.method === "POST") {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", async () => {
      try {
        const payload = JSON.parse(body);
        const cfg = payload.config || payload;

        cdp.evaluate(hostDomApply, cfg, PORT).catch(e => console.warn("[CDP Apply Warn]:", e.message));
        cdp.syncMonitorFrames(cfg).catch(() => {});
        if (isWin && cfg.tray && cfg.tray.closeToTray !== undefined) {
          tray.setEnabled(cfg.tray.closeToTray !== false).catch(() => {});
        }

        clearTimeout(debouncedSaveTimer);
        debouncedSaveTimer = setTimeout(() => {
          saveConfig(cfg).catch(e => console.error("Debounced save error:", e));
        }, 400);

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // API: Get current config
  if (url.pathname === "/api/config" && req.method === "GET") {
    const cfg = await getOrCreateConfig();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(cfg));
    return;
  }

  // API: Save config
  if (url.pathname === "/api/config" && req.method === "POST") {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", async () => {
      try {
        const cfg = JSON.parse(body);
        await saveConfig(cfg);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // API: 媒体文件预检（不读内容，只回答"能不能加载"以及为什么）
  if (url.pathname === "/api/media-info" && req.method === "GET") {
    const authorizedPath = await allowedMediaPath(url.searchParams.get("file"));
    const info = await checkMediaFile(authorizedPath);
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(info));
    return;
  }

  // API: 原生文件选择对话框（返回绝对路径）
  if (url.pathname === "/api/pick" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", async () => {
      let kind = "image";
      try { kind = (JSON.parse(body || "{}").kind) || "image"; } catch (e) {}
      const result = await pickWithNativeDialog(kind);
      const status = result.ok ? 200 : (result.code === "CANCELLED" ? 200 : 501);
      if (result.ok) {
        const info = await checkMediaFile(result.path);
        result.info = info;
        if (!info.exists || !info.readable) {
          result.ok = false;
          result.code = "BAD_FILE";
          result.error = info.reason || "所选文件不可用";
        }
      }
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(result));
    });
    return;
  }

  // API: 目录浏览（内置浏览器兜底）
  if (url.pathname === "/api/browse" && req.method === "GET") {
    try {
      const listing = await listDirectory(url.searchParams.get("dir") || os.homedir());
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, ...listing }));
    } catch (err) {
      res.writeHead(err.status || 500, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  // API: Get launch performance tuning status (requires restart)
  if (url.pathname === "/api/launch-perf" && req.method === "GET") {
    const cfg = await getOrCreateConfig();
    const status = await inspectLaunchPerfStatus(cfg);
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(status));
    return;
  }

  // API: Update launch performance tuning flags & write launcher wrapper
  if (url.pathname === "/api/launch-perf" && req.method === "POST") {
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      const patch = JSON.parse(body || "{}");
      const cfg = await getOrCreateConfig();
      const prev = Object.assign({ enabled: false, vulkan: false }, cfg.launchPerf || {});
      const next = {
        enabled: patch.enabled !== undefined ? !!patch.enabled : prev.enabled,
        vulkan: patch.vulkan !== undefined ? !!patch.vulkan : prev.vulkan
      };
      if (!next.enabled) next.vulkan = false;
      cfg.launchPerf = next;
      await saveConfig(cfg);
      const writeRes = await applyLaunchWrapper(next);
      const status = await inspectLaunchPerfStatus(cfg);
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, writeRes, ...status }));
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    }
    return;
  }

  // API: Stream local video / image media file
  if (url.pathname === "/api/media" && req.method === "GET") {
    const file = url.searchParams.get("file");
    const live = /^engine-live:(wallpaper-[A-F0-9]{24})$/.exec(file);
    if (hasReader && live) {
      const id = live[1];
      if (!selectedScenes.has(id) && (await getOrCreateConfig()).wallpaper?.url !== file) {
        res.writeHead(403).end();
        return;
      }
      if (!res.destroyed) subscribeScene(id, res);
      return;
    }
    const filePath = await allowedMediaPath(file);
    if (!filePath) { res.writeHead(404).end(); return; }
    const info = await checkMediaFile(filePath);

    if (!info.exists || !info.isFile || !info.readable) {
      const status = !info.exists ? 404 : (!info.isFile ? 400 : 403);
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store"
      });
      res.end(JSON.stringify({
        error: info.reason || "无法读取媒体文件",
        path: filePath,
        exists: info.exists,
        readable: info.readable,
        isFile: info.isFile
      }));
      return;
    }

    try {
      const stats = await stat(filePath);
      const ext = extname(filePath).toLowerCase();
      const mime = MIME_TYPES[ext] || "application/octet-stream";
      const range = req.headers.range;

      if (range) {
        const parts = range.replace(/bytes=/, "").split("-");
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : stats.size - 1;
        if (!Number.isInteger(start) || !Number.isInteger(end) || end < start || start >= stats.size || start < 0) {
          res.writeHead(416, { "Content-Range": `bytes */${stats.size}` });
          res.end();
          return;
        }
        const safeEnd = Math.min(end, stats.size - 1);
        const chunksize = safeEnd - start + 1;
        res.writeHead(206, {
          "Content-Range": `bytes ${start}-${safeEnd}/${stats.size}`,
          "Accept-Ranges": "bytes",
          "Content-Length": chunksize,
          "Content-Type": mime
        });
        const stream = createReadStream(filePath, { start, end: safeEnd });
        res.once("close", () => stream.destroy());
        stream.on("error", () => res.destroy()).pipe(res);
      } else {
        res.writeHead(200, {
          "Content-Length": stats.size,
          "Accept-Ranges": "bytes",
          "Content-Type": mime
        });
        const stream = createReadStream(filePath);
        res.once("close", () => stream.destroy());
        stream.on("error", () => res.destroy()).pipe(res);
      }
    } catch (e) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "读取失败：" + e.message, path: filePath }));
    }
    return;
  }

  // Static files for Control Center UI
  if (url.pathname !== "/" && url.pathname !== "/index.html") { res.writeHead(404).end(); return; }
  const filePath = join(__dirname, "index.html");

  try {
    const ext = extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || "text/html; charset=utf-8";
    const html = await readFile(filePath);
    const content = isMac ? html.toString("utf8").replace(/<html\b/, '<html data-skin-platform="mac"') : html;
    res.writeHead(200, { "Content-Type": mime });
    res.end(content);
  } catch (err) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found: " + err.message);
  }
});

// 监听主样式与 Monitor 样式变动，热推送到宿主 DOM 与插件 iframe
let cssWatchTimer = null;
function scheduleCssHotReload(kind) {
  clearTimeout(cssWatchTimer);
  cssWatchTimer = setTimeout(async () => {
    try {
      const cfg = await getOrCreateConfig();
      if (!cfg?.injection?.enabled) return;
      if (kind === "host" || kind === "all") {
        const newCSS = await getEffectiveCSS();
        await cdp.evaluate((css) => {
          const el = document.getElementById("ag-user-theme");
          if (el) el.textContent = css;
        }, newCSS);
        console.log("[Sidecar] Hot reloaded host CSS");
      }
      if (kind === "monitor" || kind === "all") {
        await cdp.syncMonitorFrames(cfg, { force: true });
        console.log("[Sidecar] Hot reloaded Monitor iframe CSS");
      }
    } catch (e) {}
  }, 150);
}

for (const [file, kind] of [
  [CSS_FILE, "host"],
  [DEFAULT_CSS_FILE, "host"],
  [MONITOR_DEFAULT_CSS_FILE, "monitor"],
  [MONITOR_CUSTOM_CSS_FILE, "monitor"]
]) {
  if (existsSync(file)) {
    try {
      watch(file, (event) => {
        if (event === "change") scheduleCssHotReload(kind);
      });
    } catch (e) {}
  }
}

let macConfigKey;
let macSyncing = false;

// macOS 控制台直接保存本地设置，宿主重启和控制台关闭都不影响同步。
async function syncMacSettings() {
  if (macSyncing) return;
  macSyncing = true;
  try {
    const config = await getOrCreateConfig();
    const enabled = config.injection?.enabled === true;
    const key = JSON.stringify(config);
    if (!enabled && macConfigKey === key) return;
    if (!(await cdp.connect())) return;
    const state = await cdp.evaluate(hostDomGetState);
    if (!enabled) {
      if (state?.isInjected) await cdp.evaluate(hostDomEject);
      await cdp.syncMonitorFrames(null, { eject: true });
    } else if (!state?.isInjected) {
      const css = await getEffectiveCSS();
      await cdp.evaluate(hostDomInject, css, config, PORT);
      await cdp.syncMonitorFrames(config, { force: true });
    } else {
      if (macConfigKey !== key) {
        await cdp.evaluate(hostDomApply, config, PORT);
      }
      await cdp.syncMonitorFrames(config);
    }
    macConfigKey = key;
  } catch {
    // The host may still be starting or reloading. Retry with the latest settings.
  } finally {
    macSyncing = false;
  }
}

// 定时自愈与自动重新连接（针对页面刷新 Ctrl+R、新建窗口、新开 Monitor 右侧栏场景）
setInterval(async () => {
  if (isMac) return syncMacSettings();
  try {
    const cfg = await getOrCreateConfig();
    const ok = await cdp.connect();
    if (ok) {
      if (cfg?.injection?.enabled) {
        const state = await cdp.evaluate(hostDomGetState);
        if (!state?.isInjected) {
          const userCSS = await getEffectiveCSS();
          await cdp.evaluate(hostDomInject, userCSS, cfg, PORT);
          console.log("[CDP] Re-injected theme into refreshed host window");
          await cdp.syncMonitorFrames(cfg, { force: true });
          if (isWin && cfg?.tray?.closeToTray !== false) {
            await tray.syncHostCloseHook(true, { force: true });
          }
        } else {
          await cdp.syncMonitorFrames(cfg);
        }
      }
      if (isWin && cfg?.tray?.closeToTray !== false) {
        if (!tray.ready && !tray.starting) {
          await tray.ensureStarted(cfg);
        }
        if (tray.ready) {
          await tray.syncHostCloseHook(true);
        }
      }
    }
  } catch (e) {}
}, isMac ? 1000 : 1800);

server.listen(PORT, "127.0.0.1", async () => {
  console.log(`[Theme Control Center] Sidecar running on http://127.0.0.1:${PORT}`);
  await recordSidecarInfo();
  if (isMac) {
    await syncMacSettings();
    return;
  }
  const cfg = await getOrCreateConfig();

  // On sidecar boot: if injection was previously enabled, automatically reconnect & restore theme
  setTimeout(async () => {
    try {
      const cdpOk = await cdp.connect();
      if (cdpOk && cfg.injection && cfg.injection.enabled === true) {
        const userCSS = await getEffectiveCSS();
        await cdp.evaluate(hostDomInject, userCSS, cfg, PORT);
        await cdp.syncMonitorFrames(cfg, { force: true });
        console.log("[CDP] Automatically restored theme injection on startup");
      }
      if (isWin && cfg?.tray?.closeToTray !== false) {
        const started = await tray.ensureStarted(cfg);
        if (started) {
          await tray.syncHostCloseHook(true, { force: true });
        }
      }
    } catch (e) {
      console.warn("[CDP] Startup auto-inject:", e.message);
    }
  }, 1000);
});

// 优雅停机与卸载清理：在插件被禁用、卸载或进程终止时，完整恢复宿主原生界面
async function cleanShutdown() {
  console.log("[Sidecar] Received shutdown signal, cleaning up host DOM...");
  try {
    tray.shutdown(!tray.quitInProgress);
  } catch (e) {}
  try {
    const ok = await cdp.connect();
    if (ok) {
      await cdp.evaluate(hostDomEject);
      await cdp.syncMonitorFrames(null, { eject: true });
      console.log("[Sidecar] Host DOM cleanly restored before shutdown");
    }
  } catch (e) {}
  process.exit(0);
}

process.on("SIGTERM", cleanShutdown);
process.on("SIGINT", cleanShutdown);

