//
//  main.js
//  Standalone Roblox Electron client powered by RoWeb (Web Play only, barless single-window).
//

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const {
  app,
  BrowserWindow,
  session,
  shell,
  Menu,
  powerSaveBlocker,
} = require("electron");

const IS_VERIFY = process.argv.includes("--verify");
if (IS_VERIFY) {
  app.setPath("userData", path.join(os.tmpdir(), `roblox-web-client-verify-${process.pid}`));
}

const SETTINGS_PATH = path.join(app.getPath("userData"), "settings.json");

function loadSettings() {
  const defaults = { uncapFps: true };
  if (IS_VERIFY) return defaults;
  try {
    const raw = fs.readFileSync(SETTINGS_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return {
      uncapFps: typeof parsed?.uncapFps === "boolean" ? parsed.uncapFps : true,
    };
  } catch {
    return defaults;
  }
}

function saveSettings(next) {
  try {
    fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true });
    fs.writeFileSync(SETTINGS_PATH, JSON.stringify(next, null, 2), "utf8");
  } catch {
    // ignore settings write failures
  }
}

let settings = loadSettings();

// Performance & WebGPU Chromium switches (must run before app.whenReady)
app.commandLine.appendSwitch("enable-unsafe-webgpu");
app.commandLine.appendSwitch("ignore-gpu-blocklist");
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disk-cache-size", "2147483648");
app.commandLine.appendSwitch("js-flags", "--max-old-space-size=4096");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

if (settings.uncapFps !== false) {
  app.commandLine.appendSwitch("disable-gpu-vsync");
  app.commandLine.appendSwitch("disable-frame-rate-limit");
}

const CHROME_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
app.userAgentFallback = CHROME_UA;

const ROOT_DIR = path.resolve(__dirname, "..");
const EXT_PATH = path.join(ROOT_DIR, "extensions", "roweb");
const ICON_PATH = path.join(ROOT_DIR, "assets", "icon.png");
const ROBLOX_PRELOAD_PATH = path.join(__dirname, "preload", "preload-roblox.js");

const HOME_URL = "https://www.roblox.com/home";
const RETURN_MARKER_URL = "https://www.roblox.com/#roweb-return";
const BLOCKED_SCHEMES = ["roblox-player", "roblox", "roblox-studio", "roblox-player-beta"];
const BLOCKED_PROTOCOL_RE = /^roblox(-player|-studio|-player-beta)?:/i;
const INSTALLER_RE =
  /(?:RobloxPlayerInstaller|RobloxPlayerLauncher|RobloxStudioInstaller|RobloxStudioLauncher|RobloxPlayerBeta\.exe|RobloxStudioBeta\.exe|setup\.rbxcdn\.com\/(?!webclient\/).*(?:\.exe|\.msi|\.dmg|Installer|Launcher))/i;

const BLOCK_FILTER_URLS = [
  "https://setup.rbxcdn.com/*.exe*",
  "https://setup.rbxcdn.com/*.msi*",
  "https://setup.rbxcdn.com/*.dmg*",
  "https://setup.rbxcdn.com/*Installer*",
  "https://setup.rbxcdn.com/*Launcher*",
  "*://*/*RobloxPlayerInstaller*",
  "*://*/*RobloxPlayerLauncher*",
  "*://*/*RobloxStudioInstaller*",
  "*://*/*RobloxStudioLauncher*",
  "*://*.fullstory.com/*",
  "*://*.google-analytics.com/*",
  "*://www.googletagmanager.com/*",
  "*://*.doubleclick.net/*",
];

const PRECONNECT_ORIGINS = [
  "https://play.roblox.com",
  "https://setup.rbxcdn.com",
  "https://gamejoin.roblox.com",
  "https://clientsettings.roblox.com",
  "https://apis.roblox.com",
  "https://assetdelivery.roblox.com",
  "https://tr.rbxcdn.com",
];

let mainWindow = null;
let loadedExtension = null;
let isWindowClosing = false;

let lastRobloxUrl = HOME_URL;
let currentUrl = HOME_URL;
let isInGame = false;

let powerBlockerId = null;
const boostedPids = new Set();

function isRobloxHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  return host === "roblox.com" || host.endsWith(".roblox.com") || host === "rbxcdn.com" || host.endsWith(".rbxcdn.com");
}

function isTrackableRobloxUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.toLowerCase() !== "www.roblox.com") return false;
    if (parsed.hash === "#roweb-return") return false;
    if (parsed.searchParams.has("wasmRedirect")) return false;
    return true;
  } catch {
    return false;
  }
}

function setProcessPrioritySafe(pid, priority) {
  if (!pid || typeof pid !== "number") return false;
  try {
    os.setPriority(pid, priority);
    return true;
  } catch {
    return false;
  }
}

function setGamePerformanceMode(active) {
  const wc = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;

  if (active) {
    if (powerBlockerId === null) {
      try {
        powerBlockerId = powerSaveBlocker.start("prevent-display-sleep");
      } catch {
        powerBlockerId = null;
      }
    }

    const aboveNormal = os.constants?.priority?.PRIORITY_ABOVE_NORMAL ?? -10;
    const candidatePids = [process.pid];

    if (wc && !wc.isDestroyed()) {
      try {
        candidatePids.push(wc.getOSProcessId());
      } catch {
        // ignore
      }
      try {
        void wc.setVisualZoomLevelLimits(1, 1);
      } catch {
        // ignore
      }
    }

    try {
      for (const metric of app.getAppMetrics()) {
        if (metric.type === "GPU" && metric.pid) {
          candidatePids.push(metric.pid);
        }
      }
    } catch {
      // ignore
    }

    for (const pid of candidatePids) {
      if (setProcessPrioritySafe(pid, aboveNormal)) {
        boostedPids.add(pid);
      }
    }
    return;
  }

  if (powerBlockerId !== null) {
    try {
      if (powerSaveBlocker.isStarted(powerBlockerId)) {
        powerSaveBlocker.stop(powerBlockerId);
      }
    } catch {
      // ignore
    }
    powerBlockerId = null;
  }

  const normal = os.constants?.priority?.PRIORITY_NORMAL ?? 0;
  for (const pid of boostedPids) {
    setProcessPrioritySafe(pid, normal);
  }
  boostedPids.clear();

  if (wc && !wc.isDestroyed()) {
    try {
      void wc.setVisualZoomLevelLimits(1, 3);
    } catch {
      // ignore
    }
  }
}

function safeDecode(value) {
  let cur = String(value || "");
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(cur);
      if (next === cur) break;
      cur = next;
    } catch {
      break;
    }
  }
  return cur;
}

function parseRobloxProtocolUrl(rawUrl) {
  const result = {
    placeId: "",
    userId: "",
    gameInstanceId: "",
    accessCode: "",
    linkCode: "",
    blockedStudio: false,
  };
  if (!rawUrl || typeof rawUrl !== "string") return result;

  const str = rawUrl.trim();
  if (/^roblox-studio:/i.test(str)) {
    result.blockedStudio = true;
    return result;
  }

  for (const token of str.split("+")) {
    const colonIdx = token.indexOf(":");
    const eqIdx = token.indexOf("=");
    let sepIdx = -1;
    if (colonIdx > 0 && eqIdx > 0) sepIdx = Math.min(colonIdx, eqIdx);
    else sepIdx = Math.max(colonIdx, eqIdx);
    if (sepIdx <= 0) continue;

    const k = token.slice(0, sepIdx).toLowerCase();
    const v = token.slice(sepIdx + 1);
    if (k === "launchmode" && /edit|studio/i.test(v)) {
      result.blockedStudio = true;
      return result;
    }
    if (k === "placelauncherurl") {
      try {
        const launcherUrl = new URL(safeDecode(v), "https://www.roblox.com");
        const sp = launcherUrl.searchParams;
        if (sp.get("placeId")) result.placeId = sp.get("placeId");
        if (sp.get("userId")) result.userId = sp.get("userId");
        if (sp.get("gameId")) result.gameInstanceId = sp.get("gameId");
        if (sp.get("accessCode")) result.accessCode = sp.get("accessCode");
        if (sp.get("linkCode") || sp.get("privateServerLinkCode")) {
          result.linkCode = sp.get("linkCode") || sp.get("privateServerLinkCode");
        }
      } catch {
        // Ignore malformed launcher URL
      }
    }
  }

  try {
    const parsed = new URL(str);
    const sp = parsed.searchParams;
    if (!result.placeId && sp.get("placeId")) result.placeId = sp.get("placeId");
    if (!result.userId && sp.get("userId")) result.userId = sp.get("userId");
    if (!result.gameInstanceId && (sp.get("gameId") || sp.get("gameInstanceId"))) {
      result.gameInstanceId = sp.get("gameId") || sp.get("gameInstanceId");
    }
    if (!result.accessCode && sp.get("accessCode")) result.accessCode = sp.get("accessCode");
    if (!result.linkCode && (sp.get("linkCode") || sp.get("privateServerLinkCode"))) {
      result.linkCode = sp.get("linkCode") || sp.get("privateServerLinkCode");
    }
  } catch {
    // Non-standard URI format is normal for roblox-player:1+...
  }

  return result;
}

async function computeWasmJoinId(ses) {
  try {
    const res = await ses.fetch("https://users.roblox.com/v1/users/authenticated");
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.id) return null;
    const hex = crypto.createHash("sha256").update(`wasm-hash-v1:${data.id}`).digest("hex");
    return `3f${hex.slice(0, 16)}`;
  } catch {
    return null;
  }
}

async function resolvePlaceIdFromPresence(ses, userId) {
  try {
    const res = await ses.fetch("https://presence.roblox.com/v1/presence/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userIds: [Number(userId)] }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.userPresences?.[0]?.placeId || data?.userPresences?.[0]?.rootPlaceId || null;
  } catch {
    return null;
  }
}

async function rerouteProtocolUrlToWebPlay(rawUrl) {
  const parsed = parseRobloxProtocolUrl(rawUrl);
  if (parsed.blockedStudio) {
    return;
  }

  const ses = session.defaultSession;
  let placeId = parsed.placeId;
  if (!placeId && parsed.userId) {
    placeId = String((await resolvePlaceIdFromPresence(ses, parsed.userId)) || "");
  }

  if (!placeId) {
    return;
  }

  const joinId = await computeWasmJoinId(ses);
  const base = `https://play.roblox.com/games/start?placeId=${encodeURIComponent(placeId)}`;
  const joinPart = joinId ? `&wasmJoinId=${encodeURIComponent(joinId)}` : "";
  const hash = new URLSearchParams();
  if (parsed.userId) hash.set("followUserId", parsed.userId);
  if (parsed.gameInstanceId) hash.set("gameInstanceId", parsed.gameInstanceId);
  if (parsed.accessCode) hash.set("accessCode", parsed.accessCode);
  if (parsed.linkCode) hash.set("linkCode", parsed.linkCode);
  const hashStr = hash.toString();

  const webPlayUrl = base + joinPart + (hashStr ? `#${hashStr}` : "");
  loadUrlInMainWindow(webPlayUrl);
}

function returnToRoblox() {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen()) {
    mainWindow.setFullScreen(false);
  }

  const target = lastRobloxUrl || HOME_URL;
  isInGame = false;
  setGamePerformanceMode(false);
  currentUrl = target;

  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow(target);
    return;
  }
  mainWindow.setTitle("Roblox Web Client");
  void mainWindow.loadURL(target).catch(() => {});
}

function loadUrlInMainWindow(url) {
  try {
    const nextHost = new URL(url).hostname.toLowerCase();
    if (nextHost === "play.roblox.com" && isTrackableRobloxUrl(currentUrl)) {
      lastRobloxUrl = currentUrl;
    }
  } catch {
    // ignore
  }

  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow(url);
    return;
  }
  void mainWindow.loadURL(url).catch(() => {});
}

function attachWebContentsGuards(wc, isMain) {
  const checkNav = (event, url, allowSubframeSchemes = false) => {
    if (!url) return;
    if (BLOCKED_PROTOCOL_RE.test(url)) {
      event.preventDefault();
      void rerouteProtocolUrlToWebPlay(url);
      return;
    }
    if (INSTALLER_RE.test(url)) {
      event.preventDefault();
      return;
    }
    try {
      const parsed = new URL(url);
      const allowed = new Set(["http:", "https:", "about:"]);
      if (allowSubframeSchemes) {
        allowed.add("blob:");
        allowed.add("data:");
      }
      if (!allowed.has(parsed.protocol)) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  };

  wc.on("will-navigate", (event, url) => {
    if (isMain && (url === RETURN_MARKER_URL || (isInGame && url === "about:blank"))) {
      event.preventDefault();
      returnToRoblox();
      return;
    }
    checkNav(event, url, false);
  });

  wc.on("will-frame-navigate", (event, url) => checkNav(event, url, true));

  wc.setWindowOpenHandler(({ url, features }) => {
    if (!url) return { action: "deny" };

    if (BLOCKED_PROTOCOL_RE.test(url)) {
      void rerouteProtocolUrlToWebPlay(url);
      return { action: "deny" };
    }

    if (INSTALLER_RE.test(url)) {
      return { action: "deny" };
    }

    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return { action: "deny" };
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { action: "deny" };
    }

    const host = parsed.hostname.toLowerCase();
    if (host === "play.roblox.com") {
      loadUrlInMainWindow(url);
      return { action: "deny" };
    }

    if (isRobloxHost(host)) {
      const isAuthPopup =
        /auth|login|oauth|verify|captcha|arkoselabs|funcaptcha/i.test(url) || Boolean(features);
      if (isAuthPopup) {
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            width: 520,
            height: 700,
            autoHideMenuBar: true,
            backgroundColor: "#111216",
            icon: ICON_PATH,
            webPreferences: {
              preload: ROBLOX_PRELOAD_PATH,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: false,
            },
          },
        };
      }
      loadUrlInMainWindow(url);
      return { action: "deny" };
    }

    void shell.openExternal(url);
    return { action: "deny" };
  });

  wc.on("did-create-window", (childWindow) => {
    attachWebContentsGuards(childWindow.webContents, false);
  });

  if (!isMain) return;

  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const mod = input.control || input.meta;
    const key = (input.key || "").toLowerCase();

    if (key === "f11" || (input.alt && key === "enter")) {
      event.preventDefault();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setFullScreen(!mainWindow.isFullScreen());
      }
    } else if (input.alt && key === "arrowleft" && !isInGame) {
      if (wc.navigationHistory.canGoBack()) {
        event.preventDefault();
        wc.navigationHistory.goBack();
      }
    } else if (input.alt && key === "arrowright" && !isInGame) {
      if (wc.navigationHistory.canGoForward()) {
        event.preventDefault();
        wc.navigationHistory.goForward();
      }
    } else if (mod && input.shift && key === "h") {
      event.preventDefault();
      isInGame = false;
      setGamePerformanceMode(false);
      lastRobloxUrl = HOME_URL;
      loadUrlInMainWindow(HOME_URL);
    } else if (mod && input.shift && key === "v") {
      event.preventDefault();
      settings = { ...settings, uncapFps: !(settings.uncapFps !== false) };
      saveSettings(settings);
      setGamePerformanceMode(false);
      app.relaunch();
      app.exit(0);
    } else if (mod && input.shift && key === "i") {
      event.preventDefault();
      wc.toggleDevTools();
    } else if (key === "f5" || (mod && key === "r")) {
      if (isInGame && !(mod && input.shift && key === "r")) {
        event.preventDefault();
      } else if (!input.shift || (mod && input.shift && key === "r")) {
        event.preventDefault();
        wc.reload();
      }
    }
  });

  wc.on("did-navigate", (_e, url) => {
    if (isInGame && url === "about:blank") {
      returnToRoblox();
      return;
    }

    currentUrl = url;
    try {
      const host = new URL(url).hostname.toLowerCase();
      isInGame = host === "play.roblox.com";
      if (isTrackableRobloxUrl(url)) {
        lastRobloxUrl = url;
      }
    } catch {
      isInGame = false;
    }
    setGamePerformanceMode(isInGame);
  });

  wc.on("did-navigate-in-page", (_e, url) => {
    currentUrl = url;
    if (isTrackableRobloxUrl(url)) {
      lastRobloxUrl = url;
    }
  });

  wc.on("page-title-updated", (_e, title) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const clean = String(title || "").replace(/\s*-\s*Roblox$/i, "").trim();
    mainWindow.setTitle(clean ? `${clean} - Roblox Web Client` : "Roblox Web Client");
  });

  wc.on("close", (event) => {
    if (isWindowClosing) return;
    event.preventDefault();
    returnToRoblox();
  });
}

function createMainWindow(initialUrl = HOME_URL) {
  isWindowClosing = false;

  mainWindow = new BrowserWindow({
    width: 1366,
    height: 840,
    minWidth: 900,
    minHeight: 600,
    title: "Roblox Web Client",
    backgroundColor: "#111216",
    autoHideMenuBar: true,
    icon: ICON_PATH,
    webPreferences: {
      preload: ROBLOX_PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });

  try {
    mainWindow.webContents.setBackgroundThrottling(false);
  } catch {
    // ignore
  }

  attachWebContentsGuards(mainWindow.webContents, true);

  mainWindow.on("app-command", (_e, cmd) => {
    if (isInGame || !mainWindow || mainWindow.isDestroyed()) return;
    const wc = mainWindow.webContents;
    if (cmd === "browser-backward" && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    } else if (cmd === "browser-forward" && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    }
  });

  mainWindow.on("close", () => {
    isWindowClosing = true;
    setGamePerformanceMode(false);
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  currentUrl = initialUrl;
  try {
    isInGame = new URL(initialUrl).hostname.toLowerCase() === "play.roblox.com";
  } catch {
    isInGame = false;
  }
  setGamePerformanceMode(isInGame);

  void mainWindow.loadURL(initialUrl).catch(() => {});
}

function setupSessionLayers(ses) {
  ses.setUserAgent(CHROME_UA);

  // Layer 1: Reinforce RoWeb rbx-user-agent header on gamejoin endpoints
  ses.webRequest.onBeforeSendHeaders({ urls: ["https://gamejoin.roblox.com/v1/*"] }, (details, callback) => {
    details.requestHeaders["rbx-user-agent"] = "Roblox/Darwin";
    callback({ requestHeaders: details.requestHeaders });
  });

  // Layer 2: Narrowly block desktop installers & telemetry without adding IPC overhead to CDN asset streaming
  ses.webRequest.onBeforeRequest({ urls: BLOCK_FILTER_URLS }, (details, callback) => {
    const url = details.url || "";
    if (url.startsWith("https://setup.rbxcdn.com/webclient/")) {
      callback({});
      return;
    }
    callback({ cancel: true });
  });

  // Layer 3: Neutralize Roblox protocol schemes so Chromium never invokes OS ShellExecute
  for (const scheme of BLOCKED_SCHEMES) {
    try {
      ses.protocol.handle(scheme, () => new Response(null, { status: 204 }));
    } catch {
      // Ignore if already registered
    }
  }

  // Layer 4: Cancel any desktop installer downloads
  ses.on("will-download", (_event, item) => {
    const filename = item.getFilename() || "";
    const url = item.getURL() || "";
    if (url.startsWith("https://setup.rbxcdn.com/webclient/")) return;
    if (
      /roblox(player|studio)?(installer|launcher|beta)?\.(exe|msi|dmg)/i.test(filename) ||
      INSTALLER_RE.test(url)
    ) {
      item.cancel();
    }
  });

  // Layer 5: Permissions required by Roblox Web Play (WebGPU, pointer lock, fullscreen, voice)
  const ALLOWED_PERMISSIONS = new Set([
    "pointerLock",
    "fullscreen",
    "media",
    "audioCapture",
    "clipboard-sanitized-write",
    "clipboard-read",
    "notifications",
  ]);

  ses.setPermissionRequestHandler((webContents, permission, callback) => {
    if (!ALLOWED_PERMISSIONS.has(permission)) {
      callback(false);
      return;
    }
    try {
      const host = new URL(webContents.getURL()).hostname;
      callback(isRobloxHost(host));
    } catch {
      callback(false);
    }
  });

  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (!ALLOWED_PERMISSIONS.has(permission)) return false;
    try {
      const host = new URL(requestingOrigin).hostname;
      return isRobloxHost(host);
    } catch {
      return false;
    }
  });

  // Pre-warm TLS/HTTP2 sockets to Roblox origins for faster page & engine startup
  if (!IS_VERIFY && typeof ses.preconnect === "function") {
    for (const url of PRECONNECT_ORIGINS) {
      try {
        ses.preconnect({ url, numSockets: 4 });
      } catch {
        // ignore
      }
    }
  }
}

async function loadRoWebExtension(ses) {
  if (ses.extensions?.loadExtension) {
    return ses.extensions.loadExtension(EXT_PATH, { allowFileAccess: true });
  }
  return ses.loadExtension(EXT_PATH, { allowFileAccess: true });
}

async function runVerification() {
  const results = {
    extensionLoaded: false,
    extensionName: null,
    extensionVersion: null,
    extensionId: null,
    cleanChromeUA: false,
    userAgent: CHROME_UA,
    uncapFps: settings.uncapFps !== false,
    protocolHandled: {},
    protocolFetchStatus: null,
    webclientAllowed: !INSTALLER_RE.test(
      "https://setup.rbxcdn.com/webclient/version-f4a4dba57f874ad0-RobloxWebClient/WasmPlayer.js",
    ),
    installerBlocked: INSTALLER_RE.test("https://setup.rbxcdn.com/RobloxPlayerInstaller.exe"),
    webGpuSecureContext: false,
    webGpuPresent: false,
    webGpuAdapterAvailable: false,
  };

  try {
    const ses = session.defaultSession;
    results.extensionLoaded = Boolean(loadedExtension && loadedExtension.id);
    results.extensionName = loadedExtension?.name || null;
    results.extensionVersion = loadedExtension?.version || null;
    results.extensionId = loadedExtension?.id || null;
    results.cleanChromeUA = CHROME_UA.includes("Chrome/") && !CHROME_UA.includes("Electron/");

    for (const scheme of BLOCKED_SCHEMES) {
      results.protocolHandled[scheme] = ses.protocol.isProtocolHandled(scheme);
    }

    const protoRes = await ses.fetch("roblox-player:1+launchmode:play");
    results.protocolFetchStatus = protoRes.status;

    const verifyWin = new BrowserWindow({
      show: false,
      width: 400,
      height: 300,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<!doctype html><title>Verify</title>");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();

    try {
      await verifyWin.loadURL(`http://127.0.0.1:${port}/`);
      const gpuProbe = await verifyWin.webContents.executeJavaScript(`
        (async () => {
          const isSecure = Boolean(window.isSecureContext);
          const hasGpu = typeof navigator.gpu !== "undefined";
          let adapter = false;
          if (hasGpu && navigator.gpu.requestAdapter) {
            try {
              const res = await Promise.race([
                navigator.gpu.requestAdapter({ powerPreference: "high-performance" }),
                new Promise((r) => setTimeout(() => r(null), 6000))
              ]);
              adapter = Boolean(res);
            } catch {}
          }
          return { isSecure, hasGpu, adapter };
        })()
      `);
      results.webGpuSecureContext = Boolean(gpuProbe?.isSecure);
      results.webGpuPresent = Boolean(gpuProbe?.hasGpu);
      results.webGpuAdapterAvailable = Boolean(gpuProbe?.adapter);
    } finally {
      server.close();
    }
    verifyWin.destroy();

    const ok =
      results.extensionLoaded &&
      results.extensionName === "RoWeb" &&
      results.cleanChromeUA &&
      results.protocolFetchStatus === 204 &&
      results.webclientAllowed &&
      results.installerBlocked &&
      results.webGpuAdapterAvailable &&
      Object.values(results.protocolHandled).every(Boolean);

    console.log(JSON.stringify({ ok, results }, null, 2));
    app.exit(ok ? 0 : 1);
  } catch (err) {
    console.error("Verification failed:", err);
    app.exit(1);
  }
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);

  const ses = session.defaultSession;
  setupSessionLayers(ses);

  try {
    loadedExtension = await loadRoWebExtension(ses);
    console.log(
      `[RoWeb] Loaded extension: ${loadedExtension.name} v${loadedExtension.version} (${loadedExtension.id})`,
    );
  } catch (err) {
    console.error("[RoWeb] Failed to load extension:", err);
    if (IS_VERIFY) {
      app.exit(1);
      return;
    }
  }

  if (IS_VERIFY) {
    await runVerification();
    return;
  }

  createMainWindow(HOME_URL);
});

app.on("window-all-closed", () => {
  setGamePerformanceMode(false);
  if (process.platform !== "darwin") {
    app.quit();
  }
});
