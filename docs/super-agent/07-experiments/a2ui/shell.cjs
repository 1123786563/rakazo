const { app, BrowserWindow } = require("electron");
app.setPath("userData", process.env.LAB_PROFILE);
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 620,
    height: 620,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  await win.loadURL("about:blank");
});
app.on("window-all-closed", () => app.quit());
