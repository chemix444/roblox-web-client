import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const DIST_DIR = path.join(ROOT_DIR, "dist");

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
const packagerMod = await import("@electron/packager");
const packager = packagerMod.packager || packagerMod.default;

const appName = "Roblox Web Client";
const packedDir = path.join(DIST_DIR, `${appName}-win32-x64`);
const finalDir = path.join(DIST_DIR, appName);
const zipPath = path.join(DIST_DIR, `Roblox-Web-Client-v${pkg.version}-win64-portable.zip`);

fs.rmSync(packedDir, { recursive: true, force: true });
fs.rmSync(finalDir, { recursive: true, force: true });
fs.rmSync(zipPath, { force: true });
fs.mkdirSync(DIST_DIR, { recursive: true });

console.log("[build:portable] Packaging Electron app...");
const appPaths = await packager({
  dir: ROOT_DIR,
  out: DIST_DIR,
  name: appName,
  platform: "win32",
  arch: "x64",
  asar: false,
  overwrite: true,
  icon: path.join(ROOT_DIR, "assets", "icon.ico"),
  appVersion: pkg.version,
  win32metadata: {
    ProductName: appName,
    FileDescription: "Roblox Web Client (RoWeb)",
    OriginalFilename: `${appName}.exe`,
  },
  ignore: [
    /^\/\.git($|\/)/,
    /^\/dist($|\/)/,
    /^\/tests($|\/)/,
    /^\/scripts($|\/)/,
    /^\/node_modules($|\/)/,
    /^\/launch\.bat$/,
    /^\/\.gitignore$/,
    /^\/package-lock\.json$/,
  ],
});

const producedDir = appPaths[0] || packedDir;
fs.renameSync(producedDir, finalDir);

const howToRun = `Roblox Web Client v${pkg.version} (Portable Windows x64)
======================================================

How to run (no admin or installation required):
1. Extract this entire "Roblox Web Client" folder anywhere (e.g. Desktop or Downloads).
2. Double-click "Roblox Web Client.exe".

Shortcuts:
- F11 or Alt+Enter   : Toggle fullscreen
- Shift+F5            : Toggle live FPS / frame-time HUD while in-game
- Alt+Left / Alt+Right: Navigate Back / Forward on the Roblox website (also Mouse Back/Forward)
- Ctrl+Shift+H        : Return to Roblox Home
- Ctrl+Shift+V        : Toggle Uncapped FPS / VSync mode (saves setting and restarts)
- Ctrl+Shift+I        : Toggle DevTools
- F5 / Ctrl+R         : Reload website (Ctrl+Shift+R to force-reload while in-game)
`;

fs.writeFileSync(path.join(finalDir, "HOW TO RUN.txt"), howToRun, "utf8");

console.log("[build:portable] Creating zip archive...");
const psCmd = `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory(${JSON.stringify(finalDir)}, ${JSON.stringify(zipPath)}, [System.IO.Compression.CompressionLevel]::Optimal, $true)`;
execFileSync("powershell.exe", ["-NoProfile", "-Command", psCmd], { stdio: "inherit" });

const sizeMb = (fs.statSync(zipPath).size / (1024 * 1024)).toFixed(2);
console.log(`[build:portable] Built ${zipPath} (${sizeMb} MB)`);
