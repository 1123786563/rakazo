const {app,BrowserWindow} = require("electron");
const {join} = require("node:path");
app.setPath("userData",process.env.LAB_PROFILE);
app.whenReady().then(async () => {
  const view = new BrowserWindow({show:false,width:1280,height:840,
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  await view.loadFile(join(__dirname,"dist/index.html"));
});
