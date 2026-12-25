import { fromWorkspace } from "../workspace.mjs";

const {
  browserLauncherPath,
  DEFAULT_DESKTOP_ENV,
  desktopControlCommand,
  managedDesktopCommand,
  releaseDesktopCommand,
  screenPorts,
} = await fromWorkspace("@rakazo/core/node/desktop-runtime");

const env = {
  ...DEFAULT_DESKTOP_ENV,
  displayStart: 20,
  portStart: 6100,
  preservePrimaryDisplay: false,
};
const identity = ["fixture", "run:1", env];
const { displayNumber, viewPort, controlPort, debugPort } = screenPorts(0, env);
console.log(
  JSON.stringify({
    viewPort,
    controlPort,
    debugPort,
    open: managedDesktopCommand(...identity, "view"),
    launch:
      "nohup " +
      browserLauncherPath(displayNumber) +
      " http://127.0.0.1:8090/demo </dev/null >/tmp/open.log 2>&1 &",
    take: desktopControlCommand(...identity, true, "first"),
    revoke: desktopControlCommand(...identity, false),
    retake: desktopControlCommand(...identity, true, "second"),
    release: releaseDesktopCommand(...identity),
  }),
);
