const { app } = require("electron");
const { readFile } = require("node:fs/promises");
const { createHash } = require("node:crypto");
const http = require("node:http");
const root = process.env.LAB_PROFILE;
app.setPath("userData", root);
app.whenReady().then(() => {
  const allowed = new URL("file://" + root + "/source.txt");
  const service = http.createServer(async (req, res) => {
    if (
      req.method !== "POST" ||
      req.url !== "/read" ||
      req.headers.authorization !== process.env.LAB_KEY
    ) {
      res.writeHead(403).end();
      return;
    }
    const bytes = await readFile(allowed);
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (hash !== req.headers["if-match"]) {
      res.writeHead(412).end();
      return;
    }
    res.writeHead(200);
    res.end(bytes);
  });
  service.listen(0, "127.0.0.1", () => process.send(service.address().port));
  process.once("message", () => service.close(() => app.quit()));
});
