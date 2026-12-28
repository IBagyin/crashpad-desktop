const path = require("node:path");
const { app, BrowserWindow, ipcMain, session } = require("electron");

// CRASHPAD_URL points a development build at a local copy of the site.
const APP_URL = process.env.CRASHPAD_URL || "https://crash-pad.netlify.app";
const APP_ORIGIN = new URL(APP_URL).origin;
// Whether an address is CRASHPAD itself: the exact origin, so a lookalike such
// as crash-pad.netlify.app.example.com doesn't pass.
const isApp = (url) => {
  try {
    return new URL(url).origin === APP_ORIGIN;
  } catch {
    return false;
  }
};
const isMac = process.platform === "darwin";

// The site draws its own header, so the native title bar is hidden and the
// header doubles as the drag handle. The window controls float over one
// corner of it (traffic lights on the left on macOS, min/max/close on the
// right on Windows); the header's centered content only needs extra gutter
// once the window is narrow enough to reach them.
const CONTROLS_SIDE = isMac ? "left" : "right";
const CONTROLS_WIDTH = isMac ? "84px" : "150px";
const CSS = `
  header.glass-panel { -webkit-app-region: drag; }
  header.glass-panel :is(button, a, input, [role="tab"]) { -webkit-app-region: no-drag; }
  header.glass-panel > div {
    padding-${CONTROLS_SIDE}: max(1.5rem, calc(${CONTROLS_WIDTH} - max(0px, (100vw - 80rem) / 2))) !important;
  }
`;

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 480,
    backgroundColor: "#000000",
    ...(isMac
      ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 26 } }
      : {
          titleBarStyle: "hidden",
          titleBarOverlay: { color: "#000000", symbolColor: "#ffffff", height: 40 },
          autoHideMenuBar: true,
        }),
    webPreferences: { backgroundThrottling: false, preload: path.join(__dirname, "preload.js") },
  });
  win.loadURL(APP_URL);
  win.webContents.on("did-finish-load", () => win.webContents.insertCSS(CSS));
  // The site itself never opens new windows, so any popup is an ad (usually
  // from the embedded player) — drop it instead of opening it anywhere.
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  // Same for ad redirects that try to navigate the whole window away.
  win.webContents.on("will-navigate", (event, url) => {
    if (!isApp(url)) event.preventDefault();
  });
  // Esc leaves full screen, as in a browser. Electron has no such key of its
  // own, and a page can't hear Esc pressed while the film's frame has the
  // focus, so the player would stay full screen with no way out. Leaving the
  // window's full screen also ends the page's (the film's and the player's).
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.key === "Escape" && win.isFullScreen()) {
      event.preventDefault();
      win.setFullScreen(false);
    }
  });
  // The page hears when the window goes full screen or leaves it, however
  // that happened (its own button, Esc, the green button, the film's frame).
  win.on("enter-full-screen", () => win.webContents.send("crashpad:fullscreen", true));
  win.on("leave-full-screen", () => win.webContents.send("crashpad:fullscreen", false));
}

// ---- Full screen for the player ----
// The site asks the app to take the whole window full screen, rather than
// one element of the page: leaving that is always one call away, where the
// page's own full screen (an element's, inside the window's) could get stuck
// when the film's frame went full screen on top of it and came back.
ipcMain.handle("crashpad:window", (event, command, value) => {
  if (!event.senderFrame || !isApp(event.senderFrame.url)) return null;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return null;
  if (command === "fullscreen") win.setFullScreen(!!value);
  else if (command !== "isFullscreen") return null;
  return command === "fullscreen" ? !!value : win.isFullScreen();
});


// ---- The player bridge ----
// The film plays in a frame of another site, nested inside another one, so
// the page can't touch it; the app can. This runs in the frame that holds
// the <video>: it reports where the video is and what you did to it (play,
// pause, seek, as events), and plays, pauses or seeks it on request. What it
// was asked to do itself isn't reported back as something you did.
const PLAYER_COMMANDS = new Set(["state", "play", "pause", "seek"]);

function playerScript(command, value) {
  return `(() => {
    const find = (root) => {
      const found = root.querySelector("video");
      if (found) return found;
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) {
          const inner = find(el.shadowRoot);
          if (inner) return inner;
        }
      }
      return null;
    };
    const video = find(document);
    if (!video) return null;
    let cp = window.__crashpad;
    if (!cp || cp.video !== video) {
      cp = window.__crashpad = { video, events: [], ignore: { play: 0, pause: 0, seeked: 0 } };
      for (const type of ["play", "pause", "seeked"]) {
        video.addEventListener(type, () => {
          if (cp.ignore[type] > Date.now()) {
            cp.ignore[type] = 0;
            return;
          }
          cp.events.push({ type, time: video.currentTime, at: Date.now() });
          if (cp.events.length > 30) cp.events.shift();
        });
      }
    }
    const command = ${JSON.stringify(command)};
    const value = ${JSON.stringify(value)};
    if (command === "play" && video.paused) {
      cp.ignore.play = Date.now() + 3000;
      video.play().catch(() => {});
    } else if (command === "pause" && !video.paused) {
      cp.ignore.pause = Date.now() + 3000;
      video.pause();
    } else if (command === "seek" && Number.isFinite(value) && value >= 0) {
      cp.ignore.seeked = Date.now() + 8000;
      video.currentTime = value;
    }
    return {
      time: video.currentTime,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      paused: video.paused,
      events: cp.events.splice(0),
    };
  })()`;
}

ipcMain.handle("crashpad:player", async (event, command, value) => {
  if (!PLAYER_COMMANDS.has(command)) return null;
  // Only CRASHPAD itself may drive the player.
  if (!event.senderFrame || !isApp(event.senderFrame.url)) return null;
  const top = event.sender.mainFrame;
  const script = playerScript(command, command === "seek" ? Number(value) : null);
  for (const frame of top.framesInSubtree) {
    if (frame === top) continue;
    try {
      const result = await frame.executeJavaScript(script);
      if (result) return result;
    } catch {
      // A frame mid-navigation or gone: try the next one.
    }
  }
  return null;
});

// What pages may use. Any page (the player included) may go full screen;
// CRASHPAD itself may also copy to the clipboard (invite links). Nothing gets
// the camera, microphone, location, notifications or anything else, so the
// embedded players and their ads can't ask for them either.
function allowed(permission, url) {
  if (permission === "fullscreen") return true;
  return permission === "clipboard-sanitized-write" && isApp(url);
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, details) =>
    cb(allowed(permission, details.requestingUrl)),
  );
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => allowed(permission, origin));
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (!isMac) app.quit();
});
