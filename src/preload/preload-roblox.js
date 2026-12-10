//
//  preload-roblox.js
//  Runs at document_start in every Roblox WebContentsView (contextIsolation: true).
//  Injects MAIN-world scripts cleanly via webFrame.executeJavaScript without exposing
//  any Node.js APIs to Roblox pages.
//

const fs = require("node:fs");
const path = require("node:path");
const { webFrame } = require("electron");

const ROOT_DIR = path.resolve(__dirname, "..", "..");
const PLAY_CONTENT_PATH = path.join(ROOT_DIR, "extensions", "roweb", "content.js");
const WWW_GUARD_PATH = path.join(__dirname, "www-guard.js");

function readScript(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

try {
  const host = (window.location?.hostname || "").toLowerCase();
  if (host === "play.roblox.com") {
    const code = readScript(PLAY_CONTENT_PATH);
    if (code) {
      webFrame.executeJavaScript(code, true).catch(() => {});
    }
  } else if (host === "roblox.com" || host.endsWith(".roblox.com")) {
    const code = readScript(WWW_GUARD_PATH);
    if (code) {
      webFrame.executeJavaScript(code, true).catch(() => {});
    }
  }
} catch {
  // Ignore non-HTTP documents such as about:blank or data: URLs
}
