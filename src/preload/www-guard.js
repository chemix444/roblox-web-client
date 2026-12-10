//
//  www-guard.js
//  MAIN-world guard injected at document_start on *.roblox.com (excluding play.roblox.com).
//  Intercepts every Roblox desktop client launcher, protocol URL, and download modal,
//  rerouting valid game launches to Web Play (https://play.roblox.com/games/start).
//

(() => {
  "use strict";

  if (globalThis.__RoWebGuardInstalled) return;
  globalThis.__RoWebGuardInstalled = true;

  const PROTOCOL_RE = /^roblox(-player|-studio|-player-beta)?:/i;
  const nativeWindowOpen =
    typeof globalThis.open === "function" ? globalThis.open.bind(globalThis) : () => null;

  const presenceCache = new Map();
  const PRESENCE_TTL_MS = 15000;
  let cachedJoinId = null;
  let joinIdPromise = null;

  async function getJoinId() {
    if (cachedJoinId) return cachedJoinId;
    if (joinIdPromise) return joinIdPromise;

    joinIdPromise = (async () => {
      const userId =
        globalThis.document?.querySelector?.('meta[name="user-data"]')?.dataset?.userid ||
        (await fetch("https://users.roblox.com/v1/users/authenticated", { credentials: "include" })
          .then((res) => (res.ok ? res.json() : null))
          .then((data) => data?.id)
          .catch(() => null));

      if (!userId) return null;

      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(`wasm-hash-v1:${userId}`),
      );
      const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      cachedJoinId = `3f${hex.slice(0, 16)}`;
      return cachedJoinId;
    })().finally(() => {
      joinIdPromise = null;
    });

    return joinIdPromise;
  }

  function getPlaceId(userId) {
    const key = String(userId);
    const cached = presenceCache.get(key);
    if (cached && Date.now() - cached.ts < PRESENCE_TTL_MS) {
      return cached.promise;
    }

    const promise = fetch("https://presence.roblox.com/v1/presence/users", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userIds: [Number(userId)] }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => data?.userPresences?.[0]?.placeId || data?.userPresences?.[0]?.rootPlaceId || null)
      .catch(() => null);

    presenceCache.set(key, { ts: Date.now(), promise });
    return promise;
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

    // Parse key:value or key=value tokens from roblox-player:1+launchmode:play+placelauncherurl:...
    const plusTokens = str.split("+");
    for (const token of plusTokens) {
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
        const decoded = safeDecode(v);
        try {
          const launcherUrl = new URL(decoded, "https://www.roblox.com");
          const sp = launcherUrl.searchParams;
          if (sp.get("placeId")) result.placeId = sp.get("placeId");
          if (sp.get("userId")) result.userId = sp.get("userId");
          if (sp.get("gameId")) result.gameInstanceId = sp.get("gameId");
          if (sp.get("accessCode")) result.accessCode = sp.get("accessCode");
          if (sp.get("linkCode") || sp.get("privateServerLinkCode")) {
            result.linkCode = sp.get("linkCode") || sp.get("privateServerLinkCode");
          }
        } catch {
          // Ignore malformed nested URL
        }
      }
    }

    // Also parse standard URL query parameters if present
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
      // Non-standard URI format is expected for roblox-player:1+...
    }

    return result;
  }

  async function launchWebPlay({ placeId, userId, gameInstanceId, accessCode, linkCode } = {}) {
    await getJoinId().catch(() => null);

    let resolvedPlaceId = placeId ? String(placeId) : "";
    const resolvedUserId = userId ? String(userId) : "";

    if (!resolvedPlaceId && resolvedUserId) {
      resolvedPlaceId = String((await getPlaceId(resolvedUserId).catch(() => null)) || "");
    }

    if (!resolvedPlaceId) return false;

    const base = `https://play.roblox.com/games/start?placeId=${encodeURIComponent(resolvedPlaceId)}`;
    const joinPart = cachedJoinId ? `&wasmJoinId=${encodeURIComponent(cachedJoinId)}` : "";
    const hash = new URLSearchParams();
    if (resolvedUserId) hash.set("followUserId", resolvedUserId);
    if (gameInstanceId) hash.set("gameInstanceId", String(gameInstanceId));
    if (accessCode) hash.set("accessCode", String(accessCode));
    if (linkCode) hash.set("linkCode", String(linkCode));
    const hashStr = hash.toString();

    const targetUrl = base + joinPart + (hashStr ? `#${hashStr}` : "");
    nativeWindowOpen(targetUrl, "_blank", "noopener");
    return true;
  }

  function handleProtocolString(rawUrl) {
    if (!rawUrl || !PROTOCOL_RE.test(String(rawUrl).trim())) return false;
    const parsed = parseRobloxProtocolUrl(String(rawUrl));
    if (!parsed.blockedStudio && (parsed.placeId || parsed.userId)) {
      void launchWebPlay(parsed);
    }
    return true;
  }

  function wrapGameLauncher(gl) {
    if (!gl || typeof gl !== "object" || gl.__RoWebWrapped) return gl;
    try {
      Object.defineProperty(gl, "__RoWebWrapped", { value: true, configurable: true });
    } catch {
      return gl;
    }

    gl.joinMultiplayerGame = function (placeId) {
      void launchWebPlay({ placeId });
      return Promise.resolve(true);
    };
    gl.followPlayerIntoGame = function (userId) {
      void launchWebPlay({ userId });
      return Promise.resolve(true);
    };
    gl.joinGameInstance = function (placeId, gameId) {
      void launchWebPlay({ placeId, gameInstanceId: gameId });
      return Promise.resolve(true);
    };
    gl.joinPrivateGame = function (placeId, accessCode, linkCode) {
      void launchWebPlay({ placeId, accessCode, linkCode });
      return Promise.resolve(true);
    };
    gl.editGameInStudio = function () {
      return Promise.resolve(false);
    };
    gl.openDesktopClient = function () {
      return Promise.resolve(false);
    };
    gl.openPluginInStudio = function () {
      return Promise.resolve(false);
    };
    return gl;
  }

  function wrapProtocolInterface(iface) {
    if (!iface || typeof iface !== "object" || iface.__RoWebWrapped) return iface;
    try {
      Object.defineProperty(iface, "__RoWebWrapped", { value: true, configurable: true });
    } catch {
      return iface;
    }

    const interceptedMethods = [
      "startRobloxGame",
      "openDesktopClient",
      "startGameWithTicket",
      "placeLauncher",
      "startGameWithUrl",
    ];

    for (const method of interceptedMethods) {
      iface[method] = function (...args) {
        for (const arg of args) {
          if (typeof arg === "string" && PROTOCOL_RE.test(arg)) {
            handleProtocolString(arg);
            break;
          }
          if (typeof arg === "string" && /placeId=|userId=|gameId=/i.test(arg)) {
            const parsed = parseRobloxProtocolUrl(`roblox-player:1+placelauncherurl:${encodeURIComponent(arg)}`);
            if (parsed.placeId || parsed.userId) {
              void launchWebPlay(parsed);
              break;
            }
          }
          if (arg && typeof arg === "object" && (arg.placeId || arg.userId || arg.gameId)) {
            void launchWebPlay({
              placeId: arg.placeId,
              userId: arg.userId,
              gameInstanceId: arg.gameId || arg.gameInstanceId,
              accessCode: arg.accessCode,
              linkCode: arg.linkCode || arg.privateServerLinkCode,
            });
            break;
          }
        }
        return Promise.resolve(false);
      };
    }

    return iface;
  }

  function wrapLaunchDialog(dlg) {
    if (!dlg || typeof dlg !== "object" || dlg.__RoWebWrapped) return dlg;
    try {
      Object.defineProperty(dlg, "__RoWebWrapped", { value: true, configurable: true });
    } catch {
      return dlg;
    }
    for (const fn of ["showPrompt", "showDownloadDialog", "showLaunchError"]) {
      dlg[fn] = () => {};
    }
    return dlg;
  }

  function hookNestedProperty(obj, prop, wrapper) {
    if (!obj || typeof obj !== "object") return;
    let current = obj[prop];
    if (current) current = wrapper(current);
    try {
      Object.defineProperty(obj, prop, {
        configurable: true,
        enumerable: true,
        get() {
          return current;
        },
        set(next) {
          current = next ? wrapper(next) : next;
        },
      });
    } catch {
      // Property may be non-configurable if already frozen
    }
  }

  function wrapRobloxNamespace(ns) {
    if (!ns || typeof ns !== "object" || ns.__RoWebNsWrapped) return ns;
    try {
      Object.defineProperty(ns, "__RoWebNsWrapped", { value: true, configurable: true });
    } catch {
      return ns;
    }
    hookNestedProperty(ns, "GameLauncher", wrapGameLauncher);
    hookNestedProperty(ns, "ProtocolHandlerClientInterface", wrapProtocolInterface);
    hookNestedProperty(ns, "GameLaunchAttemptDialog", wrapLaunchDialog);
    return ns;
  }

  // Install property trap on window.Roblox so both early and late scripts get hooked
  let currentRoblox = globalThis.Roblox ? wrapRobloxNamespace(globalThis.Roblox) : undefined;
  try {
    Object.defineProperty(globalThis, "Roblox", {
      configurable: true,
      enumerable: true,
      get() {
        return currentRoblox;
      },
      set(next) {
        currentRoblox = next ? wrapRobloxNamespace(next) : next;
      },
    });
  } catch {
    if (globalThis.Roblox) wrapRobloxNamespace(globalThis.Roblox);
  }

  // Intercept iframe.src protocol launches
  if (typeof HTMLIFrameElement !== "undefined") {
    const srcDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "src");
    if (srcDesc?.set) {
      Object.defineProperty(HTMLIFrameElement.prototype, "src", {
        ...srcDesc,
        set(value) {
          if (handleProtocolString(value)) return;
          return srcDesc.set.call(this, value);
        },
      });
    }
  }

  // Intercept Element.prototype.setAttribute for src/href protocol values
  if (typeof Element !== "undefined" && Element.prototype.setAttribute) {
    const nativeSetAttr = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      const attr = String(name || "").toLowerCase();
      if ((attr === "src" || attr === "href") && handleProtocolString(value)) {
        return;
      }
      return nativeSetAttr.call(this, name, value);
    };
  }

  // Intercept window.open for custom Roblox protocols
  globalThis.open = function (url, target, features) {
    if (handleProtocolString(url)) return null;
    return nativeWindowOpen(url, target, features);
  };

  // Capture-phase anchor click guard
  if (globalThis.document?.addEventListener) {
    globalThis.document.addEventListener(
      "click",
      (event) => {
        const anchor = event.target?.closest?.("a[href]");
        if (!anchor) return;
        const href = anchor.getAttribute("href") || anchor.href || "";
        if (handleProtocolString(href)) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      true,
    );
  }

  // Suppress native Roblox ProtocolHandler / Download-and-Install modals
  function injectModalHideStyle() {
    const doc = globalThis.document;
    if (!doc || doc.getElementById?.("roweb-hide-protocol-modals")) return;
    const root = doc.head || doc.documentElement;
    if (!root) return;
    const style = doc.createElement("style");
    style.id = "roweb-hide-protocol-modals";
    style.textContent = `
      #protocolhandler-starting-roblox-modal,
      #protocolhandler-are-you-sure-modal,
      .protocolhandler-modal,
      #installation-instructions-modal {
        display: none !important;
      }
    `;
    root.appendChild(style);
  }

  injectModalHideStyle();
  if (globalThis.document?.readyState === "loading") {
    globalThis.document.addEventListener("DOMContentLoaded", injectModalHideStyle, { once: true });
  }

  Object.defineProperty(globalThis, "__RoWebParseProtocolUrl", {
    value: parseRobloxProtocolUrl,
    configurable: true,
  });
})();
