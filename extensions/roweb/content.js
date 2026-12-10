//
//  content.js
//  RoWeb (adapted for standalone Roblox Electron client)
//
//  Original RoWeb by bzzimmy / Overcast Studios (03/11/2026)
//

(() => {
  "use strict";

  if (globalThis.__RoWebMainInstalled) return;
  globalThis.__RoWebMainInstalled = true;

  function install(scope, initialParams = 0) {
    if (scope.__RoWebScopeInstalled) return;
    scope.__RoWebScopeInstalled = true;

    const params =
      typeof initialParams === "object" && initialParams !== null
        ? {
            followUserId: Number(initialParams.followUserId) || 0,
            gameInstanceId: String(initialParams.gameInstanceId || ""),
            accessCode: String(initialParams.accessCode || ""),
            linkCode: String(initialParams.linkCode || ""),
          }
        : {
            followUserId: Number(initialParams) || 0,
            gameInstanceId: "",
            accessCode: "",
            linkCode: "",
          };

    const toHex = (number, width = 2) => number.toString(16).padStart(width, "0");
    const ipToHex = (ip) => ip.split(".").map((o) => toHex(Number(o))).join("");

    function base64ToHex(token) {
      if (!token || typeof token !== "string") return token;
      if (/^[0-9a-f]{32}$/i.test(token)) return token.toLowerCase();
      const normalized = (token.includes("%") ? decodeURIComponent(token) : token)
        .replace(/-/g, "+")
        .replace(/_/g, "/");
      const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), "=");
      return [...atob(padded)].map((c) => toHex(c.charCodeAt(0))).join("");
    }

    const nextIp = (ip) => ip.replace(/\.(\d+)$/, (_, o) => `.${Number(o) + 1}`);

    function buildGameFqdn(js, relay) {
      const { NetStackTokenValue: token, MachineAddress: machine, NetStackPort: port } = js;
      if (!token || !machine || !port || !relay) return null;
      return `${token}-${ipToHex(machine)}-${toHex(Number(port), 4)}.${ipToHex(relay)}.qdmux.roblox.com`;
    }

    function resetOneShotParams() {
      params.followUserId = 0;
      params.gameInstanceId = "";
      params.accessCode = "";
      params.linkCode = "";
    }

    function patchJoin(buffer) {
      const data = JSON.parse(new TextDecoder().decode(buffer));
      const joinScript = data?.joinScript;
      if (!joinScript) return buffer;

      resetOneShotParams();
      joinScript.NetStackTokenValue = base64ToHex(joinScript.NetStackTokenValue);
      joinScript.TokenValue = base64ToHex(joinScript.TokenValue);

      if (!joinScript.gameFqdn) {
        const endpoint = joinScript.UdmuxEndpoints?.[0];
        if (endpoint?.Address) endpoint.Address = nextIp(endpoint.Address);
        const gameFqdn = buildGameFqdn(joinScript, endpoint?.Address);
        if (gameFqdn) joinScript.gameFqdn = gameFqdn;
      }
      return new TextEncoder().encode(JSON.stringify(data)).buffer;
    }

    function wrapWorkerUrl(url) {
      const src = new URL(String(url), scope.location?.href).searchParams.get("src");
      if (!src) return url;
      const serializedParams = JSON.stringify({
        followUserId: params.followUserId,
        gameInstanceId: params.gameInstanceId,
        accessCode: params.accessCode,
        linkCode: params.linkCode,
      });
      const code = `(${install})(self, ${serializedParams});\nimportScripts(${JSON.stringify(new URL(src).href)});`;
      return URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    }

    if (scope.XMLHttpRequest) {
      const proto = scope.XMLHttpRequest.prototype;
      const { open, send } = proto;
      const response = Object.getOwnPropertyDescriptor(proto, "response");

      proto.open = function (method, url, ...rest) {
        let target = String(url);
        const isDefaultJoin = /gamejoin\.roblox\.com\/v1\/join-game(?:$|[?#])/i.test(target);
        this.__RoWebRewrite = null;

        if (isDefaultJoin) {
          if (params.followUserId) {
            this.__RoWebRewrite = "follow";
            target = "https://gamejoin.roblox.com/v1/play-with-user";
          } else if (params.gameInstanceId) {
            this.__RoWebRewrite = "instance";
            target = "https://gamejoin.roblox.com/v1/join-game-instance";
          } else if (params.accessCode || params.linkCode) {
            this.__RoWebRewrite = "private";
            target = "https://gamejoin.roblox.com/v1/join-private-game";
          }
        }

        this.__RoWebIsJoin = target.includes("gamejoin.roblox.com/v1/");
        return open.call(this, method, target, ...rest);
      };

      proto.send = function (body) {
        if (this.__RoWebRewrite && body) {
          try {
            const text = typeof body === "string" ? body : new TextDecoder().decode(body);
            const parsed = JSON.parse(text);
            let updated = parsed;

            if (this.__RoWebRewrite === "follow") {
              updated = { ...parsed, userIdToFollow: Number(params.followUserId) };
            } else if (this.__RoWebRewrite === "instance") {
              updated = { ...parsed, gameId: String(params.gameInstanceId) };
            } else if (this.__RoWebRewrite === "private") {
              updated = {
                ...parsed,
                ...(params.accessCode ? { accessCode: String(params.accessCode) } : {}),
                ...(params.linkCode ? { linkCode: String(params.linkCode) } : {}),
              };
            }

            const json = JSON.stringify(updated);
            body = typeof body === "string" ? json : new TextEncoder().encode(json);
          } catch {
            // Keep original body if payload is not JSON
          }
        }
        return send.call(this, body);
      };

      Object.defineProperty(proto, "response", {
        ...response,
        get() {
          const raw = response.get.call(this);
          const isDone = this.readyState === 4 && this.status === 200;
          if (!this.__RoWebIsJoin || !isDone || !(raw instanceof ArrayBuffer)) return raw;
          if (this.__RoWebRaw !== raw) {
            this.__RoWebRaw = raw;
            try {
              this.__RoWebPatched = patchJoin(raw);
            } catch {
              this.__RoWebPatched = raw;
            }
          }
          return this.__RoWebPatched;
        },
      });
    }

    if (scope.Worker) {
      const NativeWorker = scope.Worker;
      scope.Worker = class extends NativeWorker {
        constructor(url, options) {
          super(wrapWorkerUrl(url), options);
        }
      };
    }

    if (typeof scope.document !== "undefined") {
      scope.close = function () {
        try {
          scope.location.replace("https://www.roblox.com/#roweb-return");
        } catch {
          // ignore
        }
      };

      // Prefer high-performance discrete GPU adapter for WebGPU
      if (scope.navigator?.gpu?.requestAdapter) {
        const gpu = scope.navigator.gpu;
        const nativeRequestAdapter = gpu.requestAdapter.bind(gpu);
        gpu.requestAdapter = function (options) {
          return nativeRequestAdapter({ powerPreference: "high-performance", ...(options || {}) });
        };
      }

      // Request raw mouse input (unadjustedMovement) for lower latency camera control
      const nativeRequestPointerLock = scope.Element?.prototype?.requestPointerLock;
      if (typeof nativeRequestPointerLock === "function") {
        scope.Element.prototype.requestPointerLock = function (options) {
          if (options && typeof options === "object" && "unadjustedMovement" in options) {
            return nativeRequestPointerLock.call(this, options);
          }
          const nextOpts = {
            ...(options && typeof options === "object" ? options : {}),
            unadjustedMovement: true,
          };
          try {
            const res = nativeRequestPointerLock.call(this, nextOpts);
            if (res && typeof res.catch === "function") {
              return res.catch(() => nativeRequestPointerLock.call(this, options));
            }
            return res;
          } catch {
            return nativeRequestPointerLock.call(this, options);
          }
        };
      }

      // Opt-in zero-overhead FPS & frame-time HUD (Shift+F5)
      if (typeof scope.addEventListener === "function" && typeof scope.requestAnimationFrame === "function") {
        let hudEl = null;
        let rafId = 0;
        let frames = 0;
        let lastSample = 0;

        const stopHud = () => {
          if (rafId) {
            scope.cancelAnimationFrame?.(rafId);
            rafId = 0;
          }
          if (hudEl) {
            hudEl.remove();
            hudEl = null;
          }
        };

        const tickHud = (now) => {
          if (!hudEl) return;
          frames += 1;
          const elapsed = now - lastSample;
          if (elapsed >= 250) {
            const fps = Math.round((frames * 1000) / elapsed);
            const ms = (elapsed / frames).toFixed(1);
            hudEl.textContent = `${fps} FPS | ${ms} ms`;
            frames = 0;
            lastSample = now;
          }
          rafId = scope.requestAnimationFrame(tickHud);
        };

        scope.addEventListener(
          "keydown",
          (e) => {
            if (!e.shiftKey || e.key !== "F5") return;
            e.preventDefault();
            if (hudEl) {
              stopHud();
              return;
            }
            const doc = scope.document;
            if (!doc?.createElement || !(doc.body || doc.documentElement)) return;
            hudEl = doc.createElement("div");
            hudEl.id = "roweb-fps-hud";
            Object.assign(hudEl.style, {
              position: "fixed",
              top: "8px",
              left: "8px",
              zIndex: "2147483647",
              padding: "4px 8px",
              borderRadius: "6px",
              background: "rgba(17, 18, 22, 0.78)",
              border: "1px solid rgba(255, 255, 255, 0.14)",
              color: "#7ee7b8",
              fontFamily: "Consolas, monospace",
              fontSize: "12px",
              fontWeight: "600",
              pointerEvents: "none",
            });
            hudEl.textContent = "-- FPS | -- ms";
            (doc.body || doc.documentElement).appendChild(hudEl);
            frames = 0;
            lastSample = scope.performance?.now?.() ?? Date.now();
            rafId = scope.requestAnimationFrame(tickHud);
          },
          true,
        );
      }
    }
  }

  const hashParams = new URLSearchParams(globalThis.location?.hash?.slice(1) || "");
  install(globalThis, {
    followUserId: Number(hashParams.get("followUserId")) || 0,
    gameInstanceId: hashParams.get("gameInstanceId") || "",
    accessCode: hashParams.get("accessCode") || "",
    linkCode: hashParams.get("linkCode") || "",
  });
})();
