// The one door between the site and the app: the site can ask the app to
// read, play, pause or seek the video inside the embedded player (which a
// browser never lets a page reach). Nothing else is exposed.
const { contextBridge, ipcRenderer } = require("electron");

const call = (command, value) => ipcRenderer.invoke("crashpad:player", command, value);

contextBridge.exposeInMainWorld("crashpadDesktop", {
  bridgeVersion: 1,
  player: {
    /** { time, duration, paused, events: [{ type: "play"|"pause"|"seeked", time, at }] } or null. */
    state: () => call("state"),
    play: () => call("play"),
    pause: () => call("pause"),
    seek: (seconds) => call("seek", Number(seconds)),
  },
});
