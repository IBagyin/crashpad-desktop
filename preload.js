// The one door between the site and the app: the site can ask the app to
// read, play, pause or seek the video inside the embedded player (which a
// browser never lets a page reach), and to take the window full screen and
// back. Nothing else is exposed.
const { contextBridge, ipcRenderer } = require("electron");

const call = (command, value) => ipcRenderer.invoke("crashpad:player", command, value);

contextBridge.exposeInMainWorld("crashpadDesktop", {
  bridgeVersion: 2,
  /** The app window's full screen (bridge 2): set it, read it, hear it change. */
  window: {
    setFullScreen: (on) => ipcRenderer.invoke("crashpad:window", "fullscreen", !!on),
    isFullScreen: () => ipcRenderer.invoke("crashpad:window", "isFullscreen"),
    onFullScreen: (listener) => {
      const handler = (_event, on) => listener(!!on);
      ipcRenderer.on("crashpad:fullscreen", handler);
      return () => ipcRenderer.removeListener("crashpad:fullscreen", handler);
    },
  },
  player: {
    /** { time, duration, paused, events: [{ type: "play"|"pause"|"seeked", time, at }] } or null. */
    state: () => call("state"),
    play: () => call("play"),
    pause: () => call("pause"),
    seek: (seconds) => call("seek", Number(seconds)),
  },
});
