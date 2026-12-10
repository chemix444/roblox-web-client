//
//  join-button.js
//  RoWeb (adapted so Web Play is the ONLY Play/Join button)
//
//  Original RoWeb by bzzimmy / Overcast Studios (03/11/2026)
//

(() => {
  "use strict";

  if (globalThis.__RoWebJoinButtonInstalled) return;
  globalThis.__RoWebJoinButtonInstalled = true;

  const globeUrl =
    typeof chrome !== "undefined" && chrome.runtime?.getURL
      ? chrome.runtime.getURL("icons/globe.svg")
      : "";
  const globeMask = globeUrl ? `url(${globeUrl})` : "";

  const presenceCache = new Map();
  const PRESENCE_TTL_MS = 15000;
  let lastUserId = null;
  let cachedJoinId = null;
  let joinIdPromise = null;
  let scheduled = false;

  function buildWebPlayUrl(placeId, opts = {}) {
    const base = `https://play.roblox.com/games/start?placeId=${encodeURIComponent(placeId)}`;
    const joinPart = cachedJoinId ? `&wasmJoinId=${encodeURIComponent(cachedJoinId)}` : "";
    const hash = new URLSearchParams();
    if (opts.followUserId) hash.set("followUserId", String(opts.followUserId));
    if (opts.gameInstanceId) hash.set("gameInstanceId", String(opts.gameInstanceId));
    if (opts.accessCode) hash.set("accessCode", String(opts.accessCode));
    if (opts.linkCode) hash.set("linkCode", String(opts.linkCode));
    const hashStr = hash.toString();
    return base + joinPart + (hashStr ? `#${hashStr}` : "");
  }

  async function getJoinId() {
    if (cachedJoinId) return cachedJoinId;
    if (joinIdPromise) return joinIdPromise;

    joinIdPromise = (async () => {
      const userId =
        document.querySelector('meta[name="user-data"]')?.dataset?.userid ||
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

  function injectStyles() {
    if (document.getElementById("roweb-only-styles")) return;
    const style = document.createElement("style");
    style.id = "roweb-only-styles";
    style.textContent = `
      [data-roweb-hidden="1"] {
        display: none !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }
      a[data-roweb-btn="1"] {
        text-decoration: none !important;
        display: inline-flex !important;
        align-items: center !important;
        justify-content: center !important;
        gap: 8px !important;
        cursor: pointer !important;
        box-sizing: border-box !important;
      }
      #RoWeb-web-join {
        width: 100% !important;
        margin: 0 !important;
      }
      #protocolhandler-starting-roblox-modal,
      #protocolhandler-are-you-sure-modal,
      .protocolhandler-modal,
      #installation-instructions-modal {
        display: none !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function hideNativeButton(btn) {
    if (!btn || btn.dataset.rowebHidden === "1") return;
    btn.dataset.rowebHidden = "1";
    btn.setAttribute("aria-hidden", "true");
    btn.tabIndex = -1;
    btn.style.setProperty("display", "none", "important");
    btn.style.setProperty("visibility", "hidden", "important");
    btn.style.setProperty("pointer-events", "none", "important");
  }

  function isBuyOrUnavailableButton(btn) {
    if (!btn) return true;
    if (btn.disabled || btn.classList.contains("disabled") || btn.getAttribute("aria-disabled") === "true") {
      return true;
    }
    if (btn.querySelector(".icon-robux-16x16, .icon-robux-white, .icon-robux")) {
      return true;
    }
    const text = (btn.textContent || "").trim();
    if (/\b(buy|robux|purchase)\b/i.test(text) || /^\s*get\s*$/i.test(text)) {
      return true;
    }
    return false;
  }

  function createIconSpan(size) {
    const icon = document.createElement("span");
    icon.setAttribute("aria-hidden", "true");
    Object.assign(icon.style, {
      width: `${size}px`,
      height: `${size}px`,
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      flexShrink: "0",
    });

    if (globeMask) {
      Object.assign(icon.style, {
        backgroundColor: "currentColor",
        mask: `${globeMask} center / contain no-repeat`,
        webkitMask: `${globeMask} center / contain no-repeat`,
      });
    } else {
      icon.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`;
    }
    return icon;
  }

  function createPlayTriangle(size) {
    const wrap = document.createElement("span");
    wrap.setAttribute("aria-hidden", "true");
    Object.assign(wrap.style, {
      width: `${size}px`,
      height: `${size}px`,
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      flexShrink: "0",
    });
    wrap.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`;
    return wrap;
  }

  function createSingleWebButton(nativeBtn, { id, kind, label, showPlayIcon, placeId, userId }) {
    const existing =
      id && nativeBtn.parentElement
        ? nativeBtn.parentElement.querySelector(`:scope > #${id}`)
        : nativeBtn.nextElementSibling?.dataset?.rowebBtn === "1"
          ? nativeBtn.nextElementSibling
          : null;

    if (existing) {
      return existing;
    }

    const webBtn = document.createElement("a");
    if (id) webBtn.id = id;
    webBtn.dataset.rowebBtn = "1";
    webBtn.dataset.rowebKind = kind;
    webBtn.className = nativeBtn.className;
    webBtn.title = userId ? "Join in Web Play" : "Play in Web Play";
    webBtn.setAttribute("aria-label", webBtn.title);

    const height = nativeBtn.offsetHeight;
    if (height > 0) {
      webBtn.style.minHeight = `${height}px`;
    }

    const iconSize = height > 0 && height < 44 ? 18 : 22;
    if (showPlayIcon) {
      webBtn.append(createPlayTriangle(iconSize));
    }
    webBtn.append(createIconSpan(showPlayIcon ? Math.max(14, iconSize - 5) : iconSize));

    if (label) {
      const span = document.createElement("span");
      span.textContent = label;
      span.style.fontWeight = "600";
      webBtn.append(span);
    }

    webBtn.addEventListener("click", async (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const targetUserId = webBtn.dataset.rowebUserId || "";
      let targetPlaceId = webBtn.dataset.rowebPlaceId || placeId || "";

      if (!cachedJoinId || (!targetPlaceId && targetUserId)) {
        e.preventDefault();
        await getJoinId().catch(() => null);
        if (!targetPlaceId && targetUserId) {
          targetPlaceId = (await getPlaceId(targetUserId).catch(() => null)) || "";
          if (targetPlaceId) webBtn.dataset.rowebPlaceId = String(targetPlaceId);
        }
        if (targetPlaceId) {
          const url = buildWebPlayUrl(targetPlaceId, targetUserId ? { followUserId: targetUserId } : {});
          webBtn.href = url;
          window.location.assign(url);
        }
      }
    });

    nativeBtn.after(webBtn);
    return webBtn;
  }

  function handleGameDetailsPage(gameId) {
    const container = document.querySelector("#game-details-play-button-container");
    if (!container) return;

    const nativeBtn = container.querySelector("button:not([data-roweb-btn])");
    if (!nativeBtn || isBuyOrUnavailableButton(nativeBtn)) return;

    hideNativeButton(nativeBtn);
    const webBtn = createSingleWebButton(nativeBtn, {
      id: "RoWeb-web-join",
      kind: "game-play",
      label: "Play",
      showPlayIcon: true,
      placeId: gameId,
    });

    webBtn.dataset.rowebPlaceId = gameId;
    webBtn.href = buildWebPlayUrl(gameId);
  }

  function findVisibleNativeJoinButtons() {
    return [
      ...document.querySelectorAll("button:not([data-roweb-btn]), a:not([data-roweb-btn])"),
    ].filter(
      (el) =>
        el.dataset.rowebHidden !== "1" &&
        /^join$/i.test(el.textContent?.trim() ?? "") &&
        el.offsetHeight > 0,
    );
  }

  function bindJoinButton(nativeBtn, { kind, userId, placeId }) {
    hideNativeButton(nativeBtn);
    const webBtn = createSingleWebButton(nativeBtn, {
      kind,
      label: "Join",
      showPlayIcon: false,
      placeId,
      userId,
    });

    if (userId && webBtn.dataset.rowebUserId !== String(userId)) {
      webBtn.dataset.rowebUserId = String(userId);
      if (placeId) {
        webBtn.dataset.rowebPlaceId = String(placeId);
        webBtn.href = buildWebPlayUrl(placeId, { followUserId: userId });
      } else {
        webBtn.removeAttribute("href");
      }

      getPlaceId(userId).then((resolvedPlaceId) => {
        if (webBtn.dataset.rowebUserId === String(userId) && resolvedPlaceId) {
          webBtn.dataset.rowebPlaceId = String(resolvedPlaceId);
          webBtn.href = buildWebPlayUrl(resolvedPlaceId, { followUserId: userId });
        }
      });
    } else if (webBtn.dataset.rowebPlaceId) {
      webBtn.href = buildWebPlayUrl(webBtn.dataset.rowebPlaceId, userId ? { followUserId: userId } : {});
    }
  }

  function handleProfilePage(profileId) {
    const joins = findVisibleNativeJoinButtons();
    const nativeBtn = joins.find((el) => !el.closest('[class*="group"], [class*="communit"]'));
    if (!nativeBtn) return;

    bindJoinButton(nativeBtn, { kind: "profile-join", userId: profileId, placeId: null });
  }

  function handleFriendJoinButtons() {
    const joins = findVisibleNativeJoinButtons();
    for (const nativeBtn of joins) {
      if (nativeBtn.closest('[class*="group"], [class*="communit"]')) continue;

      let matchedUserId = null;
      let matchedPlaceId = null;

      for (let el = nativeBtn.parentElement, i = 0; i < 8 && el; i++, el = el.parentElement) {
        const text = el.textContent ?? "";
        if (text.length >= 1500) break;

        const userLink = el.querySelector('a[href*="/users/"]');
        const userIdFromDom = userLink?.href?.match(/\/users\/(\d+)/)?.[1];
        const placeIdFromDom = el.querySelector('a[href*="/games/"]')?.href?.match(/\/games\/(\d+)/)?.[1];

        if ((/view profile/i.test(text) && /chat/i.test(text)) || userIdFromDom) {
          matchedUserId = userIdFromDom || lastUserId;
          matchedPlaceId = placeIdFromDom || null;
          if (matchedUserId) break;
        }
      }

      if (matchedUserId) {
        bindJoinButton(nativeBtn, {
          kind: "friend-join",
          userId: matchedUserId,
          placeId: matchedPlaceId,
        });
      }
    }
  }

  function annotateServerJoinButtons() {
    const serverButtons = document.querySelectorAll(
      ".rbx-game-server-join:not([data-roweb-btn]), .rbx-friends-game-server-join:not([data-roweb-btn]), .rbx-private-game-server-join:not([data-roweb-btn])",
    );
    for (const btn of serverButtons) {
      if (!btn.dataset.rowebServerBound) {
        btn.dataset.rowebServerBound = "1";
        btn.title = "Join server via Web Play";
      }
    }
  }

  function placeButtons() {
    injectStyles();

    const path = location.pathname || "";
    const gameId = path.match(/\/games\/(\d+)/)?.[1];
    const profileId = path.match(/\/users\/(\d+)\/profile/)?.[1];
    const isHome = /\/home(?:\/|$)/.test(path);
    const isFriends = /\/users\/(?:\d+\/)?friends(?:\/|$)/.test(path);

    if (gameId) {
      handleGameDetailsPage(gameId);
      annotateServerJoinButtons();
    }
    if (profileId) {
      handleProfilePage(profileId);
    }
    if (isHome || isFriends) {
      handleFriendJoinButtons();
    }
  }

  function schedulePlaceButtons() {
    if (scheduled) return;
    scheduled = true;
    const defer = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
    defer(() => {
      scheduled = false;
      placeButtons();
    });
  }

  document.addEventListener(
    "pointerdown",
    ({ target }) => {
      const link =
        target?.closest?.('a[href*="/users/"]') ??
        target
          ?.closest?.('li, [class*="friend"], [class*="Friend"]')
          ?.querySelector?.('a[href*="/users/"]');
      const uid = link?.href?.match?.(/\/users\/(\d+)/)?.[1];
      if (uid) lastUserId = uid;
    },
    true,
  );

  // Detect Roblox SPA route transitions without touching page globals
  let lastPath = location.href;
  window.addEventListener("popstate", schedulePlaceButtons);
  setInterval(() => {
    if (location.href !== lastPath) {
      lastPath = location.href;
      schedulePlaceButtons();
    }
  }, 500);

  getJoinId()
    .catch(() => null)
    .then(() => {
      new MutationObserver(schedulePlaceButtons).observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
      placeButtons();
    });
})();
