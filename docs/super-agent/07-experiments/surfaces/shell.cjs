const { app, BrowserWindow, nativeTheme } = require("electron");

const origin = new URL(process.env.LAB_ORIGIN);
if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1") throw Error("loopback only");
app.setPath("userData", process.env.LAB_PROFILE);
app.whenReady().then(async () => {
  nativeTheme.themeSource = "dark";
  const view = new BrowserWindow({
    show: false,
    width: 1280,
    height: 840,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  view.webContents.on("will-navigate", (event) => event.preventDefault());
  await view.loadURL(origin.href);
});
