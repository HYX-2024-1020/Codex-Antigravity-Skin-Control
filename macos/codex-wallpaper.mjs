import { createReadStream, renameSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const portFile = join(process.argv[2], "DevToolsActivePort");
const [configFile, statusFile] = process.argv.slice(3);
const types = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
  ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm"
};

function wallpaper(action, value) {
  const id = "skin-control-wallpaper";
  const styleId = "skin-control-wallpaper-style";
  const bufferKey = "__skinControlWallpaperTransfer";
  if (location.protocol !== "app:" || location.host !== "-" || location.pathname !== "/index.html") return false;
  const current = document.getElementById(id);
  const remove = (layer) => {
    if (!layer) return;
    const media = layer.querySelector(".skin-main") ?? layer.firstElementChild;
    for (const video of layer.querySelectorAll("video")) video.pause();
    layer.playbackLifecycle?.abort();
    if (media) URL.revokeObjectURL(media.src);
    layer.remove();
  };
  function configure(layer) {
    const media = layer.querySelector(".skin-main");
    const overlay = layer.querySelector(".skin-dim");
    const style = layer.style;
    const grade = `brightness(${value.brightness}) contrast(${value.contrast}) saturate(${value.saturation})`;
    style.opacity = String(value.opacity);
    overlay.style.backgroundColor = `rgb(0 0 0 / ${value.dim})`;
    media.style.objectFit = value.fit === "cover" ? "cover" : "contain";
    media.style.filter = `blur(${value.blur}px) ${grade}`;
    style.setProperty("--skin-frame", `${value.surface * 100 * 14 / 24}%`);
    style.setProperty("--skin-panel", `${value.surface * 100}%`);
    style.setProperty("--skin-chat-frost", `${value.glassBlur}px`);
    style.setProperty("--skin-chat-tint", value.tint);
    const glaze = Math.max(0.10, 0.25 - 0.15 * value.transparency);
    const floor = 0.59 * value.glassFidelity;
    style.setProperty("--skin-chat-opacity", `${(floor + glaze * (1 - floor)) * 100}%`);
    for (const name of ["--skin-frame", "--skin-panel", "--skin-chat-frost", "--skin-chat-tint", "--skin-chat-opacity"]) {
      document.body.style.setProperty(name, style.getPropertyValue(name));
    }
    layer.toggleAttribute("data-message-glass", value.glassEnabled);
    layer.toggleAttribute("data-paused", value.paused);
    layer.toggleAttribute("data-pause-on-hidden", value.pauseOnHidden);

    let fill = layer.querySelector(".skin-fill");
    if (value.fit === "glass") {
      if (!fill) {
        fill = media.cloneNode(false);
        fill.className = "skin-fill";
        fill.style.removeProperty("object-fit");
        if (fill instanceof HTMLVideoElement) {
          fill.defaultMuted = fill.muted = fill.loop = fill.playsInline = true;
          fill.addEventListener("loadedmetadata", () => { fill.currentTime = media.currentTime; });
        }
        layer.prepend(fill);
      }
      fill.style.filter = `blur(${value.fillBlur}px) ${grade}`;
      fill.style.opacity = String(value.fillOpacity);
    } else if (fill) {
      if (fill instanceof HTMLVideoElement) fill.pause();
      fill.remove();
    }
    for (const video of layer.querySelectorAll("video")) video.playbackRate = value.playbackRate;
    layer.syncPlayback?.();
  }

  if (action === "remove") {
    delete window[bufferKey];
    remove(current);
    document.getElementById(styleId)?.remove();
    for (const name of ["--skin-frame", "--skin-panel", "--skin-chat-frost", "--skin-chat-tint", "--skin-chat-opacity"]) {
      document.body?.style.removeProperty(name);
    }
    return true;
  }
  if (action === "configure") {
    if (!current?.querySelector(".skin-main") || current.dataset.key !== value.key) return false;
    configure(current);
    return true;
  }
  if (action === "start") {
    if (!document.querySelector("#root") || !document.body) return false;
    window[bufferKey] = [];
    return true;
  }
  if (action === "chunk") {
    if (!window[bufferKey]) return false;
    const bytes = Uint8Array.fromBase64
      ? Uint8Array.fromBase64(value)
      : Uint8Array.from(atob(value), (letter) => letter.charCodeAt(0));
    window[bufferKey].push(bytes);
    return true;
  }
  if (!window[bufferKey]) return false;
  const url = URL.createObjectURL(new Blob(window[bufferKey], { type: value.type }));
  delete window[bufferKey];
  const media = document.createElement(value.type.startsWith("video/") ? "video" : "img");
  media.alt = "";
  media.className = "skin-main";
  if (media instanceof HTMLVideoElement) {
    media.muted = true;
    media.loop = true;
    media.playsInline = true;
  }
  return new Promise((resolve) => {
    let timer;
    let decoding = true;
    const finish = async (ok) => {
      if (!decoding) return;
      decoding = false;
      media.onload = media.onloadeddata = media.onerror = null;
      clearTimeout(timer);
      if (ok && media instanceof HTMLVideoElement && !value.paused && !document.hidden) {
        let playbackTimeout;
        try {
          ok = await Promise.race([
            media.play().then(() => !media.paused).catch(() => false),
            new Promise((resolvePlayback) => { playbackTimeout = setTimeout(() => resolvePlayback(false), 1000); })
          ]);
        } finally {
          clearTimeout(playbackTimeout);
        }
      }
      if (!ok) {
        if (media instanceof HTMLVideoElement) media.pause();
        URL.revokeObjectURL(url);
        resolve(false);
        return;
      }
      const layer = document.createElement("div");
      layer.id = id;
      layer.dataset.key = value.key;
      layer.setAttribute("aria-hidden", "true");
      const overlay = document.createElement("div");
      overlay.className = "skin-dim";
      layer.append(media, overlay);
      if (media instanceof HTMLVideoElement) {
        const lifecycle = new AbortController();
        layer.playbackLifecycle = lifecycle;
        layer.syncPlayback = () => {
          const paused = layer.hasAttribute("data-paused") ||
            (document.hidden && layer.hasAttribute("data-pause-on-hidden"));
          for (const video of layer.querySelectorAll("video")) {
            if (paused) video.pause();
            else if (video.paused && !video.error) video.play().catch(() => {});
          }
        };
        document.addEventListener("visibilitychange", layer.syncPlayback, { signal: lifecycle.signal });
        media.addEventListener("timeupdate", () => {
          const fill = layer.querySelector(".skin-fill");
          if (fill?.readyState >= 2 && Math.abs(fill.currentTime - media.currentTime) > 0.25) {
            fill.currentTime = media.currentTime;
          }
        });
      }
      remove(current);
      const oldStyle = document.getElementById(styleId);
      const style = oldStyle ?? document.createElement("style");
      style.id = styleId;
        style.textContent = `
          #${id} { position: fixed; inset: 0; z-index: -1; pointer-events: none; overflow: hidden; }
          #${id} > * { position: absolute; inset: 0; width: 100%; height: 100%; display: block; object-position: center; }
          #${id} > .skin-fill { object-fit: cover; }
          body:has(> #${id}) [data-app-shell-frame="true"] {
            background-color: color-mix(in srgb, var(--color-token-bg-primary, Canvas) var(--skin-frame), transparent) !important;
            background-image: none !important;
          }
          body:has(> #${id}) [data-app-shell-surface-backing="true"] {
            background-color: transparent !important;
          }
          body:has(> #${id}) :is([data-testid="app-shell-main"], [data-app-shell-main-surface],
            .bg-token-main-surface-primary, .bg-token-sidebar-surface-primary) {
            background-color: color-mix(in srgb, var(--color-token-bg-primary, Canvas) var(--skin-panel), transparent) !important;
          }
          body:has(> #${id}[data-message-glass]) [data-user-message-bubble="true"] {
            background-color: color-mix(in srgb,
              color-mix(in srgb, #173e76 45%, var(--skin-chat-tint)) var(--skin-chat-opacity),
              transparent) !important;
            backdrop-filter: blur(var(--skin-chat-frost)) !important;
          }
        `;
      if (!oldStyle) document.head.append(style);
      document.body.insertBefore(layer, document.querySelector("#root"));
      configure(layer);
      resolve(true);
    };
    media.onload = media.onloadeddata = () => finish(true);
    media.onerror = () => finish(false);
    timer = setTimeout(() => finish(false), 4500);
    media.src = url;
  });
}

async function getTargets() {
  try {
    const [port, browserPath] = (await readFile(portFile, "utf8")).trim().split(/\r?\n/);
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535 ||
        !/^\/devtools\/browser\/[\w-]+$/.test(browserPath)) return [];
    const base = `http://127.0.0.1:${port}`;
    const version = await (await fetch(base + "/json/version", { signal: AbortSignal.timeout(1200) })).json();
    if (version.webSocketDebuggerUrl !== `ws://127.0.0.1:${port}${browserPath}`) return [];
    const response = await fetch(base + "/json/list", { signal: AbortSignal.timeout(1200) });
    const targets = await response.json();
    return targets.filter((target) => target.type === "page" &&
      /^app:\/\/-\/index\.html(?:[?#]|$)/.test(target.url) &&
      target.webSocketDebuggerUrl?.startsWith(`ws://127.0.0.1:${port}/devtools/page/`));
  } catch {
    return [];
  }
}

async function withPage(target, work) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  let nextId = 0;
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("连接 Codex 超时")), 1500);
      socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("无法连接 Codex")); }, { once: true });
    });
    return await work((action, value = null) => new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        socket.removeEventListener("message", receive);
        reject(new Error("Codex 窗口响应超时"));
      }, 6500);
      function receive(event) {
        const msg = JSON.parse(event.data);
        if (msg.id !== id) return;
        clearTimeout(timer);
        socket.removeEventListener("message", receive);
        if (msg.error || msg.result?.exceptionDetails) reject(new Error("Codex 窗口未能应用皮肤"));
        else resolve(msg.result?.result?.value === true);
      }
      socket.addEventListener("message", receive);
      socket.send(JSON.stringify({
        id, method: "Runtime.evaluate", params: {
          expression: `(${wallpaper})(${JSON.stringify(action)},${JSON.stringify(value)})`,
          returnByValue: true, awaitPromise: true
        }
      }));
    }));
  } finally {
    socket.close();
  }
}

let configText;
let desired = null;
let lastStatus;
let reset = false;
let stopped = false;

function report(message) {
  if (stopped || lastStatus === message) return;
  try {
    const pending = statusFile + ".tmp";
    writeFileSync(pending, message, { mode: 0o600 });
    renameSync(pending, statusFile);
    lastStatus = message;
  } catch {}
}

process.on("SIGTERM", () => { stopped = true; });

while (!stopped) {
  const text = await readFile(configFile, "utf8").catch(() => null);
  if (text !== configText) {
    try {
      const previous = desired;
      const config = text ? JSON.parse(text) : null;
      desired = config?.enabled ? config : null;
      reset = Boolean(previous) || config?.enabled === false;
      configText = text;
    } catch {}
  }
  const spec = desired;
  try {
    const targets = await getTargets();
    if (!targets.length) {
      report(spec ? "皮肤已保存。下次从原图标打开 Codex 时会自动应用。" : "选择壁纸后点击「应用壁纸」。");
    } else if (!spec) {
      if (reset) {
        reset = false;
        await Promise.allSettled(targets.map((target) => withPage(target, (call) => call("remove"))));
      }
      report("Codex 已连接，可以应用壁纸。");
    } else {
      const info = await stat(spec.file);
      const type = types[extname(spec.file).toLowerCase()];
      if (!type || !info.isFile() || info.size === 0 || info.size > 192 * 1024 * 1024) {
        throw new Error("请选择受支持的图片或视频，单个文件最大 192 MB。");
      }
      const a = spec.appearance ?? {};
      const clamp = (value, fallback, max, min = 0) =>
        Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
      const settings = {
        key: JSON.stringify([spec.file, info.mtimeMs, info.size]), type,
        opacity: clamp(spec.opacity, 0.48, 1, 0.08),
        blur: clamp(spec.blur, 0, 24),
        fit: ["contain", "glass"].includes(spec.fit) ? spec.fit : "cover",
        brightness: clamp(a.brightness, 1, 2),
        contrast: clamp(a.contrast, 1, 2),
        saturation: clamp(a.saturation, 1, 3),
        dim: clamp(a.dim, 0, 1),
        surface: clamp(a.surface, 0.24, 1),
        glassEnabled: a.glassEnabled === true,
        glassBlur: clamp(a.glassBlur, 9, 40),
        transparency: clamp(a.transparency, 0.4, 1),
        glassFidelity: clamp(a.glassFidelity, 0, 1),
        tint: /^#[0-9a-f]{6}$/i.test(a.tint) ? a.tint : "#0d1524",
        fillOpacity: clamp(a.fillOpacity, 0.65, 1),
        fillBlur: clamp(a.fillBlur, 12, 40),
        paused: a.paused === true,
        pauseOnHidden: a.pauseOnHidden !== false,
        playbackRate: clamp(a.playbackRate, 1, 4, 0.25)
      };
      let applied = 0;
      for (const target of targets) {
        if (stopped) break;
        if (await withPage(target, async (call) => {
          if (await call("configure", settings)) return true;
          if (!(await call("start"))) return false;
          report("正在加载壁纸…");
          for await (const chunk of createReadStream(spec.file, { highWaterMark: 384 * 1024 })) {
            if (stopped) return false;
            if (!(await call("chunk", chunk.toString("base64")))) return false;
          }
          return !stopped && await call("finish", settings);
        })) applied++;
      }
      if (!stopped) report(applied ? (settings.paused ? "视频已暂停。" : "壁纸已应用。") : "壁纸未能解码，或 Codex 窗口仍在加载。");
    }
  } catch (error) {
    report(error.code === "ENOENT" ? "找不到所选壁纸。请重新选择。" : error.message);
  }
  if (!stopped) await wait(spec ? 1600 : 3000);
}
