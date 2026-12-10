import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const contentJs = fs.readFileSync(path.join(ROOT, "extensions", "roweb", "content.js"), "utf8");
const joinButtonJs = fs.readFileSync(path.join(ROOT, "extensions", "roweb", "join-button.js"), "utf8");
const wwwGuardJs = fs.readFileSync(path.join(ROOT, "src", "preload", "www-guard.js"), "utf8");

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

function createContentSandbox(hash = "") {
  const openedRequests = [];
  const createdWorkerScripts = [];

  class MockXMLHttpRequest {
    constructor() {
      this.readyState = 0;
      this.status = 0;
      this._raw = null;
    }
    open(method, url) {
      this._method = method;
      this._url = url;
    }
    send(body) {
      openedRequests.push({
        method: this._method,
        url: this._url,
        body: body ? (typeof body === "string" ? body : new TextDecoder().decode(body)) : null,
        xhr: this,
      });
    }
    get response() {
      return this._raw;
    }
  }

  class MockWorker {
    constructor(url) {
      this.url = url;
    }
  }

  const sandbox = {
    ArrayBuffer,
    Uint8Array,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Blob: class MockBlob {
      constructor(parts) {
        this.text = parts.join("");
      }
    },
    atob: (b64) => Buffer.from(b64, "base64").toString("binary"),
    XMLHttpRequest: MockXMLHttpRequest,
    Worker: MockWorker,
    location: {
      href: `https://play.roblox.com/games/start?placeId=1818${hash}`,
      hash,
    },
  };
  sandbox.URL.createObjectURL = (blob) => {
    createdWorkerScripts.push(blob.text);
    return `blob:mock/${createdWorkerScripts.length}`;
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  return { sandbox, openedRequests, createdWorkerScripts };
}

async function testContentJs() {
  // 1. Normal join-game patching
  {
    const { sandbox, openedRequests } = createContentSandbox("");
    vm.runInNewContext(contentJs, sandbox);

    const xhr = new sandbox.XMLHttpRequest();
    xhr.open("POST", "https://gamejoin.roblox.com/v1/join-game");
    xhr.send(JSON.stringify({ placeId: 1818 }));

    assert.equal(openedRequests.length, 1);
    assert.equal(openedRequests[0].url, "https://gamejoin.roblox.com/v1/join-game");

    const samplePayload = {
      jobId: "abc",
      joinScript: {
        NetStackTokenValue: Buffer.from("0123456789abcdef").toString("base64"),
        TokenValue: Buffer.from("fedcba9876543210").toString("base64"),
        MachineAddress: "10.20.30.40",
        NetStackPort: 443,
        UdmuxEndpoints: [{ Address: "192.168.1.10" }],
      },
    };
    xhr._raw = new TextEncoder().encode(JSON.stringify(samplePayload)).buffer;
    xhr.readyState = 4;
    xhr.status = 200;

    const patched = JSON.parse(new TextDecoder().decode(xhr.response));
    assert.match(patched.joinScript.NetStackTokenValue, /^[0-9a-f]{32}$/);
    assert.match(patched.joinScript.TokenValue, /^[0-9a-f]{32}$/);
    assert.equal(patched.joinScript.UdmuxEndpoints[0].Address, "192.168.1.11");
    assert.equal(
      patched.joinScript.gameFqdn,
      `${patched.joinScript.NetStackTokenValue}-0a141e28-01bb.c0a8010b.qdmux.roblox.com`,
    );
  }

  // 2. #followUserId rewrite + one-shot reset
  {
    const { sandbox, openedRequests } = createContentSandbox("#followUserId=12345");
    vm.runInNewContext(contentJs, sandbox);

    const xhr = new sandbox.XMLHttpRequest();
    xhr.open("POST", "https://gamejoin.roblox.com/v1/join-game");
    xhr.send(JSON.stringify({ placeId: 1818 }));

    assert.equal(openedRequests[0].url, "https://gamejoin.roblox.com/v1/play-with-user");
    assert.equal(JSON.parse(openedRequests[0].body).userIdToFollow, 12345);

    xhr._raw = new TextEncoder().encode(JSON.stringify({ joinScript: { NetStackTokenValue: "a".repeat(32), TokenValue: "b".repeat(32), gameFqdn: "x" } })).buffer;
    xhr.readyState = 4;
    xhr.status = 200;
    void xhr.response; // Triggers resetOneShotParams()

    const xhr2 = new sandbox.XMLHttpRequest();
    xhr2.open("POST", "https://gamejoin.roblox.com/v1/join-game");
    xhr2.send(JSON.stringify({ placeId: 1818 }));
    assert.equal(openedRequests[1].url, "https://gamejoin.roblox.com/v1/join-game");
  }

  // 3. #gameInstanceId rewrite
  {
    const { sandbox, openedRequests } = createContentSandbox("#gameInstanceId=abc-123");
    vm.runInNewContext(contentJs, sandbox);

    const xhr = new sandbox.XMLHttpRequest();
    xhr.open("POST", "https://gamejoin.roblox.com/v1/join-game");
    xhr.send(JSON.stringify({ placeId: 1818 }));
    assert.equal(openedRequests[0].url, "https://gamejoin.roblox.com/v1/join-game-instance");
    assert.equal(JSON.parse(openedRequests[0].body).gameId, "abc-123");
  }

  // 4. #accessCode & #linkCode rewrite
  {
    const { sandbox, openedRequests } = createContentSandbox("#accessCode=priv1&linkCode=link2");
    vm.runInNewContext(contentJs, sandbox);

    const xhr = new sandbox.XMLHttpRequest();
    xhr.open("POST", "https://gamejoin.roblox.com/v1/join-game");
    xhr.send(JSON.stringify({ placeId: 1818 }));
    assert.equal(openedRequests[0].url, "https://gamejoin.roblox.com/v1/join-private-game");
    const sent = JSON.parse(openedRequests[0].body);
    assert.equal(sent.accessCode, "priv1");
    assert.equal(sent.linkCode, "link2");
  }

  // 5. Double-install guard prevents double-wrapping Worker
  {
    const { sandbox } = createContentSandbox("");
    vm.runInNewContext(contentJs, sandbox);
    const workerAfterFirst = sandbox.Worker;
    vm.runInNewContext(contentJs, sandbox);
    assert.equal(sandbox.Worker, workerAfterFirst);
  }

  // 6. Window close() on play.roblox.com redirects to #roweb-return instead of closing app
  {
    const { sandbox } = createContentSandbox("");
    let nativeCloseCalled = false;
    let replacedUrl = null;
    sandbox.document = {};
    sandbox.close = () => {
      nativeCloseCalled = true;
    };
    sandbox.location.replace = (url) => {
      replacedUrl = url;
    };

    vm.runInNewContext(contentJs, sandbox);
    sandbox.close();
    assert.equal(nativeCloseCalled, false);
    assert.equal(replacedUrl, "https://www.roblox.com/#roweb-return");
  }

  // 7. WebGPU requestAdapter defaults to high-performance while preserving explicit options
  {
    const { sandbox } = createContentSandbox("");
    const gpuCalls = [];
    sandbox.document = {};
    sandbox.navigator = {
      gpu: {
        requestAdapter: async (opts) => {
          gpuCalls.push(opts);
          return { mockAdapter: true };
        },
      },
    };

    vm.runInNewContext(contentJs, sandbox);
    await sandbox.navigator.gpu.requestAdapter();
    await sandbox.navigator.gpu.requestAdapter({ powerPreference: "low-power", xrCompatible: true });

    assert.equal(gpuCalls[0].powerPreference, "high-performance");
    assert.equal(gpuCalls[1].powerPreference, "low-power");
    assert.equal(gpuCalls[1].xrCompatible, true);
  }

  // 8. Element.prototype.requestPointerLock requests unadjustedMovement and falls back on rejection
  {
    const { sandbox } = createContentSandbox("");
    const lockCalls = [];
    sandbox.document = {};
    class MockElement {}
    MockElement.prototype.requestPointerLock = function (opts) {
      lockCalls.push(opts);
      if (opts && opts.unadjustedMovement) {
        return Promise.reject(new Error("NotSupportedError"));
      }
      return Promise.resolve("ok");
    };
    sandbox.Element = MockElement;

    vm.runInNewContext(contentJs, sandbox);
    const el = new sandbox.Element();
    const res = await el.requestPointerLock();
    assert.equal(res, "ok");
    assert.equal(lockCalls.length, 2);
    assert.equal(lockCalls[0].unadjustedMovement, true);
    assert.equal(lockCalls[1], undefined);
  }
}

async function testWwwGuard() {
  const openedUrls = [];
  const docListeners = {};

  const sandbox = {
    ArrayBuffer,
    Uint8Array,
    URL,
    URLSearchParams,
    TextEncoder,
    crypto: webcrypto,
    fetch: async (url) => {
      if (String(url).includes("presence.roblox.com")) {
        return {
          ok: true,
          json: async () => ({ userPresences: [{ placeId: 7777 }] }),
        };
      }
      return { ok: false };
    },
    document: {
      readyState: "complete",
      querySelector: (sel) =>
        sel.includes("user-data") ? { dataset: { userid: "424242" } } : null,
      getElementById: () => null,
      createElement: () => ({ id: "", textContent: "" }),
      head: { appendChild: () => {} },
      addEventListener: (type, fn) => {
        docListeners[type] = fn;
      },
    },
    open: (url, target) => {
      openedUrls.push({ url, target });
      return null;
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;

  vm.runInNewContext(wwwGuardJs, sandbox);

  // 1. parseRobloxProtocolUrl
  const parsed = sandbox.__RoWebParseProtocolUrl(
    "roblox-player:1+launchmode:play+gameinfo:xyz+placelauncherurl:https%3A%2F%2Fassetgame.roblox.com%2Fgame%2FPlaceLauncher.ashx%3Frequest%3DRequestGame%26placeId%3D1818%26gameId%3Djob-999%26userId%3D42%26accessCode%3Dacc1%26linkCode%3Dlnk2",
  );
  assert.equal(parsed.placeId, "1818");
  assert.equal(parsed.gameInstanceId, "job-999");
  assert.equal(parsed.userId, "42");
  assert.equal(parsed.accessCode, "acc1");
  assert.equal(parsed.linkCode, "lnk2");
  assert.equal(parsed.blockedStudio, false);

  const studioParsed = sandbox.__RoWebParseProtocolUrl("roblox-studio:1+launchmode:edit+placeId:1818");
  assert.equal(studioParsed.blockedStudio, true);

  // 2. Hook window.Roblox.GameLauncher methods
  let nativeCalls = 0;
  sandbox.Roblox = {
    GameLauncher: {
      joinMultiplayerGame: () => { nativeCalls++; },
      followPlayerIntoGame: () => { nativeCalls++; },
      joinGameInstance: () => { nativeCalls++; },
      joinPrivateGame: () => { nativeCalls++; },
    },
  };

  sandbox.Roblox.GameLauncher.joinMultiplayerGame(1818);
  await flushMicrotasks();
  sandbox.Roblox.GameLauncher.followPlayerIntoGame(999);
  await flushMicrotasks();
  sandbox.Roblox.GameLauncher.joinGameInstance(1818, "srv-1");
  await flushMicrotasks();
  sandbox.Roblox.GameLauncher.joinPrivateGame(1818, "acc", "lnk");
  await flushMicrotasks();

  assert.equal(nativeCalls, 0);
  assert.equal(openedUrls.length, 4);
  assert.match(openedUrls[0].url, /^https:\/\/play\.roblox\.com\/games\/start\?placeId=1818&wasmJoinId=3f/);
  assert.match(openedUrls[1].url, /placeId=7777.*#followUserId=999$/);
  assert.match(openedUrls[2].url, /placeId=1818.*#gameInstanceId=srv-1$/);
  assert.match(openedUrls[3].url, /placeId=1818.*accessCode=acc&linkCode=lnk$/);

  // 3. window.open('roblox-player:...') is blocked & rerouted
  const countBefore = openedUrls.length;
  const openRes = sandbox.open(
    "roblox-player:1+launchmode:play+placelauncherurl:https%3A%2F%2Fassetgame.roblox.com%2Fgame%2FPlaceLauncher.ashx%3FplaceId%3D555",
  );
  assert.equal(openRes, null);
  await flushMicrotasks();
  assert.equal(openedUrls.length, countBefore + 1);
  assert.match(openedUrls[countBefore].url, /^https:\/\/play\.roblox\.com\/games\/start\?placeId=555/);

  // 4. Studio protocol blocked completely without launching Web Play
  const countStudio = openedUrls.length;
  sandbox.open("roblox-studio:1+launchmode:edit");
  await flushMicrotasks();
  assert.equal(openedUrls.length, countStudio);
}

function createMiniDom(pathname, setupFn) {
  class MiniStyle {
    constructor() {
      this._props = {};
    }
    setProperty(k, v) {
      this._props[k] = v;
      this[k] = v;
    }
  }

  class MiniElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.id = "";
      this.className = "";
      this.children = [];
      this.parentElement = null;
      this.dataset = {};
      this.attributes = {};
      this.style = new MiniStyle();
      this.textContent = "";
      this.offsetHeight = 48;
      this.disabled = false;
      this.tabIndex = 0;
      this.listeners = {};
      this.classList = {
        contains: (cls) => this.className.split(/\s+/).includes(cls),
      };
    }
    set href(v) {
      this.attributes.href = v;
    }
    get href() {
      return this.attributes.href || "";
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    }
    getAttribute(k) {
      return this.attributes[k] ?? null;
    }
    removeAttribute(k) {
      delete this.attributes[k];
    }
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    }
    append(...nodes) {
      for (const n of nodes) {
        n.parentElement = this;
        this.children.push(n);
      }
    }
    appendChild(n) {
      n.parentElement = this;
      this.children.push(n);
      return n;
    }
    after(n) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      n.parentElement = this.parentElement;
      this.parentElement.children.splice(idx + 1, 0, n);
    }
    get nextElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return this.parentElement.children[idx + 1] || null;
    }
    closest() {
      return null;
    }
    matches(sel) {
      if (sel.includes(":not([data-roweb-btn])") && this.dataset.rowebBtn === "1") return false;
      if (sel.startsWith("#")) {
        const [idPart, rest] = sel.slice(1).split(" ");
        return !rest && this.id === idPart;
      }
      if (sel.startsWith(".")) {
        return this.classList.contains(sel.slice(1));
      }
      const tag = sel.split(":")[0].toLowerCase();
      return this.tagName.toLowerCase() === tag;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const selectors = sel.split(",").map((s) => s.trim());
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          for (const s of selectors) {
            if (s.startsWith(":scope > ")) {
              if (node === this && child.matches(s.slice(9))) out.push(child);
            } else if (s.includes(" ")) {
              const [parentSel, childSel] = s.split(/\s+/, 2);
              if (node.matches(parentSel) && child.matches(childSel)) out.push(child);
            } else if (child.matches(s)) {
              out.push(child);
            }
          }
          walk(child);
        }
      };
      walk(this);
      return out;
    }
  }

  const root = new MiniElement("html");
  const head = new MiniElement("head");
  const body = new MiniElement("body");
  root.append(head, body);

  setupFn(body, MiniElement);

  const document = {
    documentElement: root,
    head,
    body,
    createElement: (tag) => new MiniElement(tag),
    getElementById: (id) => {
      const walk = (n) => {
        if (n.id === id) return n;
        for (const c of n.children) {
          const found = walk(c);
          if (found) return found;
        }
        return null;
      };
      return walk(root);
    },
    querySelector: (sel) => {
      if (sel.includes("user-data")) return { dataset: { userid: "424242" } };
      return root.querySelector(sel);
    },
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener: () => {},
  };

  const sandbox = {
    ArrayBuffer,
    Uint8Array,
    URL,
    URLSearchParams,
    TextEncoder,
    crypto: webcrypto,
    chrome: { runtime: { getURL: (p) => `chrome-extension://id/${p}` } },
    location: { pathname, href: `https://www.roblox.com${pathname}` },
    document,
    MutationObserver: class {
      observe() {}
    },
    fetch: async () => ({
      ok: true,
      json: async () => ({ userPresences: [{ placeId: 8888 }] }),
    }),
    addEventListener: () => {},
    setInterval: () => 0,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;

  return { sandbox, body };
}

async function testJoinButtonJs() {
  // 1. Game details page hides native Play button and inserts single #RoWeb-web-join
  {
    const { sandbox, body } = createMiniDom("/games/1818/Classic-Crossroads", (b, El) => {
      const container = new El("div");
      container.id = "game-details-play-button-container";
      const nativeBtn = new El("button");
      nativeBtn.className = "btn-common-play-game-lg";
      nativeBtn.textContent = "Play";
      container.append(nativeBtn);
      b.append(container);
    });

    vm.runInNewContext(joinButtonJs, sandbox);
    await flushMicrotasks();

    const container = body.children[0];
    assert.equal(container.children.length, 2);
    const nativeBtn = container.children[0];
    const webBtn = container.children[1];
    assert.equal(nativeBtn.dataset.rowebHidden, "1");
    assert.equal(nativeBtn.style.display, "none");
    assert.equal(webBtn.id, "RoWeb-web-join");
    assert.notEqual(webBtn.target, "_blank");
    assert.match(webBtn.href, /^https:\/\/play\.roblox\.com\/games\/start\?placeId=1818&wasmJoinId=3f/);
  }

  // 2. Paid access Buy button is NOT replaced
  {
    const { sandbox, body } = createMiniDom("/games/1818/Paid-Game", (b, El) => {
      const container = new El("div");
      container.id = "game-details-play-button-container";
      const buyBtn = new El("button");
      buyBtn.className = "btn-primary-lg";
      buyBtn.textContent = "Buy 250";
      const robuxIcon = new El("span");
      robuxIcon.className = "icon-robux-white";
      buyBtn.append(robuxIcon);
      container.append(buyBtn);
      b.append(container);
    });

    vm.runInNewContext(joinButtonJs, sandbox);
    await flushMicrotasks();

    const container = body.children[0];
    assert.equal(container.children.length, 1);
    assert.equal(container.children[0].dataset.rowebHidden, undefined);
  }

  // 3. Profile page replaces native Join button with single Web Play Join button
  {
    const { sandbox, body } = createMiniDom("/users/999/profile", (b, El) => {
      const wrap = new El("div");
      const joinBtn = new El("button");
      joinBtn.className = "btn-primary-md";
      joinBtn.textContent = "Join";
      wrap.append(joinBtn);
      b.append(wrap);
    });

    vm.runInNewContext(joinButtonJs, sandbox);
    await flushMicrotasks();

    const wrap = body.children[0];
    assert.equal(wrap.children.length, 2);
    assert.equal(wrap.children[0].dataset.rowebHidden, "1");
    assert.equal(wrap.children[1].dataset.rowebBtn, "1");
    assert.match(
      wrap.children[1].href,
      /^https:\/\/play\.roblox\.com\/games\/start\?placeId=8888&wasmJoinId=3f.*#followUserId=999$/,
    );
  }
}

await testContentJs();
await testWwwGuard();
await testJoinButtonJs();
console.log("All unit tests passed!");
