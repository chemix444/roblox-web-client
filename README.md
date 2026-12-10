# Roblox Web Client (RoWeb + Electron)

A barless, standalone Roblox desktop client built on Electron using the **RoWeb** (`bchkipgnfmgenkbomilamdaiafakbdnd`) extension so games run directly inside the app via **Roblox Web Play** (`play.roblox.com`) and the native Roblox desktop client is never launched.

## Download (Portable Windows `.zip`)

1. Download **`Roblox-Web-Client-v1.0.0-win64-portable.zip`** from the [Releases](https://github.com/chemix444/roblox-web-client/releases) page.
2. Extract the `.zip` anywhere (no admin rights or installer needed).
3. Run **`Roblox Web Client.exe`**.

## Run from Source

Double-click **`launch.bat`** (or the **Roblox Web Client** Desktop shortcut), or run:

```powershell
npm.cmd install
npm.cmd start
```

To build the portable `.zip` yourself:

```powershell
npm.cmd run build:portable
```

## Features

- **Barless Single-Window Experience**: Launches directly into Roblox with no browser top bar. Clicking Play or Join opens the game in the same window, and leaving a game returns straight to the Roblox website.
- **Web Play Only Buttons**: Hides native desktop Play/Join buttons on game details, user profiles, Home, and Friends pages, leaving a single Web Play button on each surface.
- **Zero Native Client Launches**:
  - Intercepts `window.Roblox.GameLauncher`, `Roblox.ProtocolHandlerClientInterface`, `Roblox.GameLaunchAttemptDialog`, `iframe.src`, `setAttribute`, `window.open`, and `<a href>` clicks for `roblox-player:`, `roblox:`, `roblox-studio:`, and `roblox-player-beta:` URLs.
  - Neutralizes `roblox-player:`, `roblox:`, `roblox-studio:`, and `roblox-player-beta:` protocol schemes inside Chromium (`HTTP 204`) so Windows never launches `RobloxPlayerBeta.exe`.
  - Reroutes intercepted game, follow-friend, server-instance, and private-server launches straight to Web Play (`https://play.roblox.com/games/start?...`).
  - Blocks desktop client installers (`RobloxPlayerInstaller`, `RobloxStudioInstaller`, etc.) while allowing Web Play engine assets (`setup.rbxcdn.com/webclient/*`).
- **Native-Like Performance**:
  - Forces high-performance GPU selection (`force_high_performance_gpu` + WebGPU `powerPreference: "high-performance"`).
  - Uncapped FPS by default (`disable-gpu-vsync` + `disable-frame-rate-limit`), toggleable with `Ctrl+Shift+V`.
  - Requests raw mouse input (`unadjustedMovement: true`) on pointer lock to avoid Windows mouse acceleration.
  - Boosts CPU/GPU process priority (`PRIORITY_ABOVE_NORMAL`) and keeps display sleep / background throttling off while in-game, pre-warms Roblox CDN sockets, and provides a 2 GB disk cache.

## Keyboard & Mouse Shortcuts

- `F11` or `Alt+Enter`: Toggle fullscreen
- `Shift+F5`: Toggle live FPS / frame-time HUD while in-game
- `Alt+Left` / `Alt+Right` (or Mouse Back / Forward buttons): Navigate back / forward on the Roblox website
- `Ctrl+Shift+H`: Return to Roblox Home (`https://www.roblox.com/home`)
- `Ctrl+Shift+V`: Toggle Uncapped FPS / VSync mode (saves setting and restarts client)
- `Ctrl+Shift+I`: Toggle DevTools
- `F5` / `Ctrl+R`: Reload browse pages (`Ctrl+Shift+R` to force-reload while in-game)

## Verification

```powershell
npm.cmd test
npm.cmd run verify
```
