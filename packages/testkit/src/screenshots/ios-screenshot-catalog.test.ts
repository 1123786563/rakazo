import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isolatedFlows, loadIosScreenshotCatalog } from "./ios-screenshot-catalog.js";

const mobileDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../apps/mobile",
);
const catalogDir = path.join(mobileDir, "e2e", "ios-screenshots");

/** Screens the catalog cannot reach yet, and why. Capture one and remove it here. */
const UNCOVERED: Record<string, string> = {
  "calendar/index": "behind the calendar Labs toggle; the catalog fixtures do not enable it",
  "collections/index": "behind the collections Labs toggle; the catalog fixtures do not enable it",
  "feedback/index": "opens only on billing deployments; the catalog fixtures run without billing",
  "integration-setup": "redirects to Integrations",
  "mail/index": "behind the mail Labs toggle; the catalog fixtures do not enable it",
  "meeting-calendar": "the catalog fixtures do not enable a meeting calendar",
  "meeting-transcript": "the catalog fixtures produce no meeting transcripts",
  meetings: "the catalog fixtures do not enable a meeting provider",
  "model-settings": "opens only for a model the catalog cannot describe; the fixtures connect none",
  "new-section":
    "opens on Android or when the account has multiple spaces; single-space iOS uses the native prompt",
  pair: "requires a desktop This computer pairing code; the catalog fixtures run without a desktop host",
  share: "Android only: iOS has no share extension yet",
  "bot-templates/share":
    "opens from a bot's own menu with its id; the catalog flow does not open one yet",
  "this-phone": "Android only: iOS has no app usage action yet",
};

/** Route names under app/, without route groups, layouts, or Expo Router hooks. */
async function appRoutes(dir: string, prefix = ""): Promise<string[]> {
  const routes: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const group = /^\(.*\)$/.test(entry.name);
      routes.push(
        ...(await appRoutes(
          path.join(dir, entry.name),
          group ? prefix : `${prefix}${entry.name}/`,
        )),
      );
    } else if (/\.tsx$/.test(entry.name) && !/^[_+]/.test(entry.name)) {
      routes.push(`${prefix}${entry.name.replace(/\.tsx$/, "")}`);
    }
  }
  return routes;
}

describe("iOS screenshot catalog", () => {
  it("isolates nested flows and deep links, and refuses an unexpected app before launch", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "rakazo-catalog-"));
    try {
      const catalog = path.join(root, "flows");
      const filename = path.join("subflows", "links.yaml");
      const source = path.join(catalog, filename);
      await mkdir(path.dirname(source), { recursive: true });
      const flow =
        "appId: com.rakazo.app\n---\n- openLink: rakazo:///\n- openLink: rakazo:///account\n";
      await writeFile(source, flow);
      const dest = await isolatedFlows(catalog, root);
      const copy = await readFile(path.join(dest, filename), "utf8");
      expect(copy).toContain("appId: com.rakazo.app.catalog\n");
      expect(copy).toContain("rakazocatalog:///account");
      expect(copy).not.toContain("rakazo://");
      expect(await readFile(source, "utf8")).toBe(flow);
      await writeFile(source, "appId: other.app\n---\n- launchApp\n");
      await expect(isolatedFlows(catalog, root)).rejects.toThrow("Unexpected app");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("lists named sections whose flow files exist", async () => {
    const sections = await loadIosScreenshotCatalog(catalogDir);
    for (const section of sections) {
      await access(path.join(catalogDir, section.flow));
    }
  });

  it("captures every app screen or says why not", async () => {
    const routes = (await appRoutes(path.join(mobileDir, "app"))).sort();
    const captured = new Set(
      (await loadIosScreenshotCatalog(catalogDir)).flatMap((section) => section.screens),
    );
    expect(routes.filter((route) => !captured.has(route) && !UNCOVERED[route])).toEqual([]);
    expect(
      [...captured, ...Object.keys(UNCOVERED)].filter((route) => !routes.includes(route)),
    ).toEqual([]);
    expect(Object.keys(UNCOVERED).filter((route) => captured.has(route))).toEqual([]);
  });
});
