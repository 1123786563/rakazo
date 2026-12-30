import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import type { Dirent } from "node:fs";
import { createWriteStream, existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import {
  BillingEmulator,
  ComposioConnector,
  EmailEmulator,
  FakeComposioClient,
  listPiCatalog,
  MessagingTeamChatEmulator,
  ThirdPartyConnectorEmulator,
} from "@rakazo/adapters";
import type { Me } from "@rakazo/contracts";
import { EXPERIMENTS } from "@rakazo/contracts";
import { MODEL_REQUIRED_SEND_ERROR } from "@rakazo/core";
import { createDb } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { disposableDatabaseEnv, startPostgres } from "../cli/postgres.js";
import { runProcess } from "../cli/process.js";
import { createModelConnectionFixtureFetch } from "../model-connection-fixture.js";
import { PluginMarketplaceFixture } from "../plugin-marketplace-fixture.js";
import { asSystem } from "../system-db.js";
import { isolatedFlows } from "./ios-screenshot-catalog.js";
import { ensurePlan } from "./ios-screenshot-seed.js";
import type { OnboardingGallerySection } from "./render-onboarding-gallery.js";
import { renderOnboardingGallery } from "./render-onboarding-gallery.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const CATALOG_DIR = path.join(ROOT, "apps", "mobile", "e2e", "ios-screenshots");
const APP_ID = "com.rakazo.app";
const API_PORT = 3112;
const WEB_PORT = 5182;
const DEFAULT_METRO_PORT = 8081;
const DATABASE = "rakazo_onboarding_gallery";
const PASSWORD = "onboarding-capture-password-1234";

type Surface = "mobile" | "web";

const running = new Set<() => void>();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const stop of running) stop();
    process.exit(130);
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.isolatedRelease) return capture(args);
  if (args.out || process.env.CI_POSTGRES_URL) {
    throw new Error("The isolated gallery creates both its database and its output directory");
  }
  if (
    args.surfaces.includes("mobile") &&
    !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(process.env.SIM_UDID ?? "")
  ) {
    throw new Error("Set SIM_UDID to the simulator with the catalog build");
  }
  await mkdir(path.join(ROOT, ".tmp"), { recursive: true });
  const out = await mkdtemp(path.join(ROOT, ".tmp", "onboarding-qa."));
  console.log(`Results in ${out}`);
  const db = await startPostgres();
  try {
    await capture({ ...args, out }, db.getConnectionUri());
  } finally {
    await db.stop();
  }
}

async function capture(args: ReturnType<typeof parseArgs>, isolatedUrl?: string) {
  const serverUrl =
    isolatedUrl ||
    process.env.DATABASE_URL?.trim() ||
    "postgres://rakazo:rakazo@127.0.0.1:54318/postgres";
  const outDir = path.resolve(args.out || path.join(ROOT, "test-report", "onboarding-gallery"));
  await mkdir(outDir, { recursive: true });
  const existingManifestPath = path.join(outDir, "manifest.json");
  const priorSections: OnboardingGallerySection[] = await readFile(existingManifestPath, "utf8")
    .then((raw) => JSON.parse(raw) as OnboardingGallerySection[])
    .catch(() => []);

  process.env.BETTER_AUTH_SECRET = "onboarding-gallery-auth-secret-32";
  process.env.ENCRYPTION_KEY = "onboarding-gallery-enc-key-32-chr";
  process.env.SCREEN_PROXY_SECRET = "onboarding-gallery-screen-sec-32";

  const backend = await startOnboardingBackend({
    root: ROOT,
    serverUrl,
    port: args.isolatedRelease && args.surfaces.includes("mobile") ? 3110 : API_PORT,
    webOrigin: `http://127.0.0.1:${WEB_PORT}`,
    dataDir: args.isolatedRelease
      ? path.join(outDir, "data")
      : path.join(ROOT, ".tmp", "onboarding-gallery-data"),
  });

  const sections: OnboardingGallerySection[] = [];
  try {
    if (args.surfaces.includes("web")) {
      const webServer = await startWebServer(backend.apiUrl, outDir);
      try {
        for (const walkthroughVariant of EXPERIMENTS["onboarding-walkthrough"]) {
          sections.push(
            await captureWebWalkthroughVariant({
              ...backend,
              walkthroughVariant,
              headed: args.isolatedRelease,
              webUrl: `http://127.0.0.1:${WEB_PORT}`,
              outDir,
            }),
          );
        }
      } finally {
        webServer.stop();
      }
    }

    if (args.surfaces.includes("mobile") && args.isolatedRelease) {
      sections.push(
        await captureIosOnboarding({
          ...backend,
          udid: process.env.SIM_UDID!,
          outDir,
          flowDir: await isolatedFlows(CATALOG_DIR, outDir),
        }),
      );
    } else if (args.surfaces.includes("mobile")) {
      const udid = await simulatorUdid();
      const metroPort = await freeMetroPort();
      const metro = await startMetro(backend.apiUrl, outDir, metroPort);
      const restoreSync = () => {
        try {
          execFileSync("xcrun", [
            "simctl",
            "spawn",
            udid,
            "defaults",
            "delete",
            APP_ID,
            "RCT_jsLocation",
          ]);
        } catch {
          // Already absent.
        }
      };
      running.add(restoreSync);
      try {
        await pointAppAtMetro(udid, metroPort);
        sections.push(
          await captureIosOnboarding({
            ...backend,
            udid,
            outDir,
          }),
        );
      } finally {
        running.delete(restoreSync);
        metro.stop();
        await restoreAppMetro(udid);
      }
    }
  } finally {
    await backend.stop();
  }

  const replacedIds = new Set(sections.map((s) => s.id));
  const mergedSections = [...priorSections.filter((s) => !replacedIds.has(s.id)), ...sections];
  const indexPath = path.join(outDir, "index.html");
  await writeFile(indexPath, renderOnboardingGallery(mergedSections));
  await writeFile(existingManifestPath, `${JSON.stringify(mergedSections, null, 2)}\n`);

  for (const section of sections) {
    console.log(
      `${section.id}\t${section.error ? "partial" : "ok"}\t${section.shots.length} shots${section.video ? `\tvideo=${section.video}` : ""}`,
    );
    if (section.error) console.log(`  ${section.error.replaceAll("\n", "\n  ")}`);
  }
  console.log(`Gallery: ${indexPath}`);
  if (sections.some((section) => section.error)) process.exitCode = 1;
}

/**
 * Isolated production-like API: billing enabled, `AGENT_RUNTIME=pi` so `needsModel` is true
 * until the user connects a model, and `EXPERIMENTS=onboarding-walkthrough` enabled.
 */
async function startOnboardingBackend(input: {
  root: string;
  serverUrl: string;
  port: number;
  webOrigin: string;
  dataDir: string;
}) {
  const databaseUrl = await recreateDatabase(input.serverUrl);
  await rm(input.dataDir, { recursive: true, force: true });
  const apiUrl = `http://127.0.0.1:${input.port}`;
  Object.assign(process.env, {
    NODE_ENV: "test",
    ...disposableDatabaseEnv(databaseUrl),
    WAKEUP_DRIVER: "memory",
    SANDBOX_PROVIDER: "fake",
    AGENT_RUNTIME: "pi",
    CLOUD_AGENT_PROVIDER: "emulator",
    RAKAZO_LIVE_MODEL_CATALOG: "off",
    COMPOSIO_API_KEY: "",
    POSTHOG_API_KEY: "",
    POSTHOG_HOST: "",
    SENTRY_DSN: "",
    INTEGRATIONS_CATALOG_URL: "",
    BETTER_AUTH_URL: apiUrl,
    WEB_ORIGIN: input.webOrigin,
    API_HOST: "127.0.0.1",
    API_PORT: String(input.port),
    API_URL: apiUrl,
    DATA_DIR: input.dataDir,
    SIGNUPS_ENABLED: "true",
    SIGNUP_ALLOWLIST: "",
    EXPERIMENTS: "onboarding-walkthrough",
    PAYMENT_WALLET_PROVIDER: "emulator",
    LOG_LEVEL: "warn",
    CI: "1",
  });

  execFileSync("pnpm", ["db:migrate"], { cwd: input.root, env: process.env, stdio: "inherit" });

  const { createApp } = await import("@rakazo/api/app");
  const thirdParties = new ThirdPartyConnectorEmulator();
  const marketplace = new PluginMarketplaceFixture(thirdParties.fetch);
  const billing = new BillingEmulator({ modelCredits: true });
  const handles = await createApp({
    databaseUrl,
    dataDir: input.dataDir,
    apiHost: "127.0.0.1",
    apiUrl,
    composio: new ComposioConnector({ client: new FakeComposioClient() }),
    email: new EmailEmulator(),
    billing,
    messaging: new MessagingTeamChatEmulator({ provider: "slack" }),
    modelConnectionFetch: createModelConnectionFixtureFetch(listPiCatalog()),
    remoteConnectors: { fetch: marketplace.fetch, resolveHostname: thirdParties.resolveHostname },
    pluginRepoFetcher: marketplace.repo,
    pluginMarketplaceRead: marketplace.index,
    integrationsCatalogUrl: "https://catalog.example.test/",
  });
  const sends: { status: number; modelRequired: boolean }[] = [];
  const server = serve({
    async fetch(request, env) {
      const response = await handles.app.fetch(request, env);
      if (request.method === "POST" && new URL(request.url).pathname === "/rpc/threads/send") {
        const status = response.status;
        sends.push({
          status,
          modelRequired:
            status === 400 && (await response.clone().text()).includes(MODEL_REQUIRED_SEND_ERROR),
        });
      }
      return response;
    },
    hostname: "127.0.0.1",
    port: input.port,
  }) as Server;
  await waitForHealth(`${apiUrl}/health`);
  return {
    apiUrl,
    databaseUrl,
    completeCheckout: (customerId: string) => {
      billing.completeByokCheckout(customerId);
    },
    async verifySurvey(user: Awaited<ReturnType<typeof createOnboardingUser>>, directory: string) {
      const me = await rpc<Me>(apiUrl, user.headers, "me");
      assert.equal(me.needsSignupSurvey, false);
      const survey = await asSystem(
        handles.prisma,
        "onboarding gallery survey",
      ).signupSurvey.findUniqueOrThrow({
        where: { userId: user.userId },
        select: { use: true, teamSize: true },
      });
      assert.deepEqual(
        survey,
        user.variant === "classic"
          ? { use: null, teamSize: null }
          : { use: "work", teamSize: "2-10" },
      );
      await writeFile(path.join(directory, "survey.json"), JSON.stringify(survey));
    },
    async verifyMissingModel(userId: string, directory: string) {
      const prisma = asSystem(handles.prisma, "onboarding gallery refused send");
      const thread = await prisma.thread.findFirstOrThrow({
        where: { bot: { userId, name: "Chief" } },
        select: { _count: { select: { messages: { where: { role: "user" } } } } },
      });
      const persisted = thread._count.messages;
      await writeFile(
        path.join(directory, "send.json"),
        `${JSON.stringify({ sends, persisted }, null, 2)}\n`,
      );
      assert.deepEqual(sends, [{ status: 400, modelRequired: true }]);
      assert.equal(persisted, 0);
    },
    async stop() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      await handles.stop().catch(() => undefined);
    },
  };
}

type OnboardingBackend = Awaited<ReturnType<typeof startOnboardingBackend>>;

async function captureWebWalkthroughVariant(
  input: OnboardingBackend & {
    walkthroughVariant: "classic" | "walkthrough";
    headed: boolean;
    webUrl: string;
    outDir: string;
  },
): Promise<OnboardingGallerySection> {
  const id = `web-${input.walkthroughVariant}`;
  const title =
    input.walkthroughVariant === "classic"
      ? "Web — classic (control)"
      : "Web — walkthrough (treatment)";
  const sectionDir = path.join(input.outDir, id);
  const rawVideoDir = path.join(input.outDir, ".videos", id);
  await rm(sectionDir, { recursive: true, force: true });
  await mkdir(sectionDir, { recursive: true });
  await mkdir(rawVideoDir, { recursive: true });

  const user = await createOnboardingUser(
    input.apiUrl,
    input.databaseUrl,
    input.walkthroughVariant,
    "web",
  );

  const webRequire = createRequire(path.join(ROOT, "apps", "web", "package.json"));
  const { chromium } = webRequire("@playwright/test") as typeof import("@playwright/test");
  const browser = await chromium.launch(input.headed ? { channel: "chrome", headless: false } : {});
  const shots: { name: string; src: string }[] = [];
  let errorMessage: string | undefined;

  const snap = async (page: import("@playwright/test").Page, name: string) => {
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const filename = `${name}.png`;
    await page.screenshot({ path: path.join(sectionDir, filename) });
    shots.push({ name: filename, src: `${id}/${filename}` });
  };

  let videoPath: string | undefined;
  try {
    const context = await browser.newContext({
      locale: "en-US",
      viewport: { width: 1280, height: 800 },
      recordVideo: { dir: rawVideoDir, size: { width: 1280, height: 800 } },
    });
    const page = await context.newPage();
    try {
      await page.goto(`${input.webUrl}/sign-up`);
      await page.getByRole("heading", { name: "Create your account" }).waitFor();
      await snap(page, "01-sign-up");

      await page.goto(`${input.webUrl}/sign-in`);
      const emailToggle = page.getByRole("button", { name: "Continue with email" });
      const email = page.getByLabel("Email", { exact: true });
      await email.or(emailToggle).first().waitFor();
      if (!(await email.isVisible())) await emailToggle.click();
      await email.fill(user.email);
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await page.getByRole("button", { name: /^Sign in$/i }).click();

      await page.getByTestId("billing-paywall").waitFor({ timeout: 20_000 });
      await snap(page, "02-paywall");

      await completeUserPlan(
        input.apiUrl,
        input.databaseUrl,
        user,
        input.completeCheckout,
        sectionDir,
      );
      await page.goto(`${input.webUrl}/app`);

      if (input.walkthroughVariant === "walkthrough") {
        await page.getByRole("heading", { name: "Meet your AI team" }).waitFor({ timeout: 20_000 });
        await snap(page, "03-intro-team");
        await page.getByRole("button", { name: "Next", exact: true }).click();

        await page
          .getByRole("heading", { name: "Set routines, stay in flow" })
          .waitFor({ timeout: 10_000 });
        await snap(page, "04-intro-routines");
        await page.getByRole("button", { name: "Next", exact: true }).click();

        await page
          .getByRole("heading", { name: "Use your own AI or ours" })
          .waitFor({ timeout: 10_000 });
        await snap(page, "05-intro-models");
        await page.getByRole("button", { name: "Get started", exact: true }).click();

        await page
          .getByRole("heading", { name: "How will you use Rakazo?" })
          .waitFor({ timeout: 10_000 });
        await snap(page, "06-survey-use");
        await page.getByRole("button", { name: "Work", exact: true }).click();

        await page
          .getByRole("heading", { name: "How big is your team?" })
          .waitFor({ timeout: 10_000 });
        await snap(page, "07-survey-team-size");
        await page.getByRole("button", { name: "2–10", exact: true }).click();

        await page.getByLabel("How did you hear about us?").waitFor({ timeout: 10_000 });
        await snap(page, "08-survey-source");
        await page.getByRole("button", { name: "Continue", exact: true }).click();

        await page
          .getByLabel("What do you most want Rakazo to help with?")
          .waitFor({ timeout: 10_000 });
        await snap(page, "09-survey-reason");
        await page.getByRole("button", { name: "Continue", exact: true }).click();
      } else {
        await page
          .getByRole("heading", { name: /Welcome to Rakazo/i })
          .waitFor({ timeout: 20_000 });
        await snap(page, "03-classic-survey");
        await page.getByRole("button", { name: "Continue", exact: true }).click();
      }

      await page.getByRole("heading", { name: /Connect a model/i }).waitFor({ timeout: 20_000 });
      await snap(page, "10-connect-model");
      await input.verifySurvey(user, sectionDir);
    } catch (error) {
      errorMessage = galleryFailure(error, user.email);
      await snap(page, "99-failure-state").catch(() => undefined);
    } finally {
      const video = page.video();
      await context.close();
      if (video) {
        const raw = await video.path();
        videoPath = await finalizeVideo(raw, path.join(sectionDir, "flow.mp4"), id);
      }
    }
  } finally {
    await browser.close();
  }

  return {
    id,
    title,
    subtitle: `Experiment onboarding-walkthrough=${input.walkthroughVariant} (billing enabled, needsModel=true)`,
    video: videoPath,
    shots,
    error: errorMessage,
  };
}

async function captureIosOnboarding(
  input: OnboardingBackend & {
    udid: string;
    flowDir?: string;
    outDir: string;
  },
): Promise<OnboardingGallerySection> {
  const id = "ios-mobile";
  const sectionDir = path.join(input.outDir, id);
  const workPre = path.join(input.outDir, ".maestro", "onboarding-pre");
  const workPost = path.join(input.outDir, ".maestro", "onboarding-post");
  await rm(sectionDir, { recursive: true, force: true });
  await rm(workPre, { recursive: true, force: true });
  await rm(workPost, { recursive: true, force: true });
  await mkdir(sectionDir, { recursive: true });
  await mkdir(workPre, { recursive: true });
  await mkdir(workPost, { recursive: true });

  const mobileUser = await createOnboardingUser(
    input.apiUrl,
    input.databaseUrl,
    "walkthrough",
    "mobile",
  );
  const email = mobileUser.email;
  const videoFile = path.join(sectionDir, "flow.mp4");
  const recorder = input.flowDir ? undefined : startSimulatorRecording(input.udid, videoFile);

  let errorMessage: string | undefined;
  try {
    await runProcess(
      "maestro",
      [
        "--udid",
        input.udid,
        "test",
        "--no-ansi",
        "--flatten-debug-output",
        "--debug-output",
        path.join(workPre, "debug"),
        "--test-output-dir",
        path.join(workPre, "out"),
        "-e",
        `RAKAZO_ONBOARDING_EMAIL=${email}`,
        "-e",
        `RAKAZO_ONBOARDING_PASSWORD=${PASSWORD}`,
        path.join(input.flowDir ?? CATALOG_DIR, "flows", "onboarding-pre-checkout.yaml"),
      ],
      process.env,
    );

    await input.verifySurvey(mobileUser, sectionDir);
    await completeUserPlan(
      input.apiUrl,
      input.databaseUrl,
      mobileUser,
      input.completeCheckout,
      sectionDir,
    );

    await runProcess(
      "maestro",
      [
        "--udid",
        input.udid,
        "test",
        "--no-ansi",
        "--flatten-debug-output",
        "--debug-output",
        path.join(workPost, "debug"),
        "--test-output-dir",
        path.join(workPost, "out"),
        path.join(input.flowDir ?? CATALOG_DIR, "flows", "onboarding-post-checkout.yaml"),
      ],
      process.env,
    );
    await input.verifyMissingModel(mobileUser.userId, sectionDir);
  } catch (error) {
    errorMessage = galleryFailure(error, email);
  } finally {
    await recorder?.stop();
  }

  const shots = await collectMaestroShots([workPre, workPost], sectionDir, id);
  return {
    id,
    title: "iOS Mobile — full onboarding",
    subtitle: "Verified account (billing enabled, needsModel=true, offline model catalog)",
    video: existsSync(videoFile) ? `${id}/flow.mp4` : undefined,
    shots,
    error: errorMessage,
  };
}

function galleryFailure(error: unknown, email: string) {
  const message = error instanceof Error ? error.message : String(error);
  return message.replaceAll(PASSWORD, "[redacted]").replaceAll(email, "[redacted]");
}

function startSimulatorRecording(udid: string, outputPath: string) {
  const child = spawn(
    "xcrun",
    ["simctl", "io", udid, "recordVideo", "--codec=h264", "--force", outputPath],
    {
      stdio: "ignore",
    },
  );
  return {
    async stop() {
      if (child.exitCode !== null) return;
      child.kill("SIGINT");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 10_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

async function finalizeVideo(rawWebm: string, mp4Target: string, sectionId: string) {
  try {
    await promisify(execFile)("ffmpeg", [
      "-y",
      "-i",
      rawWebm,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      mp4Target,
    ]);
    return `${sectionId}/flow.mp4`;
  } catch {
    const webmTarget = mp4Target.replace(/\.mp4$/, ".webm");
    await copyFile(rawWebm, webmTarget);
    return `${sectionId}/flow.webm`;
  }
}

async function createOnboardingUser(
  apiUrl: string,
  databaseUrl: string,
  variant: "classic" | "walkthrough",
  surface: "web" | "mobile",
) {
  const db = createDb(databaseUrl, { applicationName: "onboarding-gallery" });
  try {
    for (let attempt = 1; attempt <= 60; attempt += 1) {
      const email = `onboarding-${surface}-${attempt}-${Date.now()}@example.test`;
      const response = await fetch(`${apiUrl}/api/auth/sign-up/email`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: `http://127.0.0.1:${WEB_PORT}`,
        },
        body: JSON.stringify({ email, password: PASSWORD, name: "Alex" }),
      });
      if (!response.ok)
        throw new Error(`sign-up failed: ${response.status} ${await response.text()}`);
      const cookies = response.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
      const headers = { cookie: cookies };
      const me = await rpc<Me>(apiUrl, headers, "me");
      assert.equal(me.needsSignupSurvey, true, "New billing accounts need a signup survey");
      if (me.onboardingWalkthrough === (variant === "walkthrough")) {
        await asSystem(db.prisma, "onboarding gallery account").user.update({
          where: { id: me.userId },
          data: { signupSurface: surface, emailVerified: true },
        });
        return { email, userId: me.userId, headers, variant };
      }
    }
    throw new Error(`Could not find a new account in the ${variant} group`);
  } finally {
    await db.prisma.$disconnect();
    await db.pool.end();
  }
}

async function completeUserPlan(
  apiUrl: string,
  databaseUrl: string,
  user: { userId: string; headers: Record<string, string> },
  completeCheckout: (customerId: string) => void,
  sectionDir: string,
) {
  const db = createDb(databaseUrl, { applicationName: "onboarding-gallery-plan" });
  try {
    const prisma = asSystem(db.prisma, "onboarding gallery plan");
    const status = () =>
      rpc<{ access: boolean; state: string }>(apiUrl, user.headers, "billing/status");
    const before = await status();
    assert.equal(before.access, false, "A fresh account must still need a plan");
    await ensurePlan({
      apiUrl,
      headers: user.headers,
      prisma,
      complete: completeCheckout,
      userId: user.userId,
      trial: true,
    });
    const after = await status();
    assert.equal(after.access, true);
    const member = await prisma.member.findFirstOrThrow({
      where: { userId: user.userId },
      select: { organizationId: true },
    });
    const plan = await prisma.billingAccount.findUniqueOrThrow({
      where: { organizationId: member.organizationId },
      select: { status: true, subscriptionId: true },
    });
    assert.ok(plan.subscriptionId);
    assert.equal(plan.status, "trialing");
    assert.equal(after.state, plan.status);
    await writeFile(
      path.join(sectionDir, "plan.json"),
      `${JSON.stringify(
        {
          accessBefore: before.access,
          accessAfter: after.access,
          state: after.state,
          stored: plan.status,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    await db.prisma.$disconnect();
    await db.pool.end();
  }
}

async function rpc<T>(
  apiUrl: string,
  headers: Record<string, string>,
  proc: string,
  input?: unknown,
) {
  const response = await fetch(`${apiUrl}/rpc/${proc}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ json: input ?? {} }),
  });
  if (!response.ok)
    throw new Error(`rpc ${proc} failed: ${response.status} ${await response.text()}`);
  const payload = (await response.json()) as { json: T };
  return payload.json;
}

async function collectMaestroShots(workDirs: string[], dest: string, sectionId: string) {
  const found = new Map<string, string>();
  for (const work of workDirs) {
    await walk(work, async (file) => {
      const name = path.basename(file);
      if (!/^\d{2}-[a-z0-9-]+\.png$/i.test(name)) return;
      found.set(name, file);
    });
  }
  const names = [...found.keys()].sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const source = found.get(name);
    if (source) await copyFile(source, path.join(dest, name));
  }
  return names.map((name) => ({ name, src: `${sectionId}/${name}` }));
}

async function walk(dir: string, visit: (file: string) => Promise<void>) {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, visit);
    else if (entry.isFile()) await visit(full);
  }
}

async function recreateDatabase(serverUrl: string) {
  const admin = new URL(serverUrl);
  if (!["127.0.0.1", "localhost", "::1"].includes(admin.hostname)) {
    throw new Error(
      `Refusing to recreate ${DATABASE} on non-local host "${admin.hostname}"; point DATABASE_URL at a local Postgres server.`,
    );
  }
  admin.pathname = "/postgres";
  const db = createDb(admin.toString(), { applicationName: "onboarding-gallery" });
  try {
    await db.pool.query(`drop database if exists ${DATABASE} with (force)`);
    await db.pool.query(`create database ${DATABASE}`);
  } finally {
    await db.prisma.$disconnect();
    await db.pool.end();
  }
  const target = new URL(serverUrl);
  target.pathname = `/${DATABASE}`;
  return target.toString();
}

async function waitForHealth(url: string, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`API did not answer ${url}`);
}

function startWebServer(apiUrl: string, outDir: string) {
  return startServer({
    name: "Web dev server",
    args: ["--filter", "@rakazo/web", "exec", "vite"],
    port: WEB_PORT,
    log: path.join(outDir, "web.log"),
    env: {
      API_PROXY_TARGET: apiUrl,
      WEB_PORT: String(WEB_PORT),
      RAKAZO_DEV_HOST: "127.0.0.1",
      SCREEN_PROXY_SECRET: process.env.SCREEN_PROXY_SECRET ?? "",
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? "",
    },
    ready: () =>
      fetch(`http://127.0.0.1:${WEB_PORT}/`).then(
        (r) => r.ok,
        () => false,
      ),
  });
}

function startMetro(apiUrl: string, outDir: string, port: number) {
  return startServer({
    name: "Metro",
    args: [
      "--filter",
      "@rakazo/mobile",
      "exec",
      "expo",
      "start",
      "--dev-client",
      "--port",
      String(port),
      "--localhost",
    ],
    port,
    log: path.join(outDir, "metro.log"),
    env: {
      EXPO_PUBLIC_API_URL: apiUrl,
      EXPO_PUBLIC_HIDE_LOGBOX: "1",
      EXPO_NO_TELEMETRY: "1",
      CI: "1",
    },
    ready: () =>
      fetch(`http://localhost:${port}/status`).then(
        async (r) => (await r.text()).includes("packager-status:running"),
        () => false,
      ),
  });
}

async function freeMetroPort() {
  for (let port = DEFAULT_METRO_PORT; port < DEFAULT_METRO_PORT + 20; port += 1) {
    const answered = await fetch(`http://localhost:${port}/status`).then(
      () => true,
      () => false,
    );
    if (!answered && (await canListen(port))) return port;
  }
  throw new Error(`No free port for Metro from ${DEFAULT_METRO_PORT}`);
}

function canListen(port: number) {
  return new Promise<boolean>((resolve) => {
    const server = createServer()
      .once("error", () => resolve(false))
      .listen(port, "localhost", () => server.close(() => resolve(true)));
  });
}

async function simulatorUdid() {
  const output = await promisify(execFile)("xcrun", ["simctl", "list", "devices", "booted", "-j"]);
  const booted = Object.values(
    (JSON.parse(output.stdout) as { devices: Record<string, { udid: string; name: string }[]> })
      .devices,
  ).flat();
  const requested = process.env.SIM_UDID?.trim();
  if (requested) return requested;
  if (booted.length === 1 && booted[0]) return booted[0].udid;
  throw new Error(
    booted.length === 0
      ? "Boot an iPhone simulator with Rakazo installed, or set SIM_UDID."
      : `Several simulators are booted; set SIM_UDID to one of: ${booted.map((d) => `${d.name} ${d.udid}`).join(", ")}`,
  );
}

function pointAppAtMetro(udid: string, port: number) {
  return promisify(execFile)("xcrun", [
    "simctl",
    "spawn",
    udid,
    "defaults",
    "write",
    APP_ID,
    "RCT_jsLocation",
    `localhost:${port}`,
  ]);
}

function restoreAppMetro(udid: string) {
  return bestEffort(
    "restore Metro port",
    promisify(execFile)("xcrun", [
      "simctl",
      "spawn",
      udid,
      "defaults",
      "delete",
      APP_ID,
      "RCT_jsLocation",
    ]),
  );
}

async function startServer(input: {
  name: string;
  args: string[];
  port: number;
  log: string;
  env: Record<string, string>;
  ready: () => Promise<boolean>;
}): Promise<{ stop: () => void }> {
  if (await input.ready()) {
    throw new Error(`${input.name} is already running on port ${input.port}. Stop it first.`);
  }
  const log = createWriteStream(input.log);
  const child = spawn("pnpm", input.args, {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: "development", ...input.env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  const stop = () => {
    running.delete(stop);
    try {
      if (child.pid) process.kill(-child.pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  };
  running.add(stop);
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (await input.ready()) return { stop };
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  stop();
  const tail = await readFile(input.log, "utf8").catch(() => "");
  throw new Error(`${input.name} did not start; see ${input.log}\n${tail.slice(-800)}`);
}

function parseArgs(argv: string[]) {
  let isolatedRelease = false;
  const surfaces: Surface[] = [];
  let out: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg || arg === "--") continue;
    if (arg === "--isolated-release") isolatedRelease = true;
    else if (arg === "--mobile") surfaces.push("mobile");
    else if (arg === "--web") surfaces.push("web");
    else if (arg === "--out") {
      out = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--out=")) {
      out = arg.slice("--out=".length);
    } else {
      throw new Error(`Unknown argument ${arg}`);
    }
  }
  if (!surfaces.length) surfaces.push("web", "mobile");
  return { surfaces, out, isolatedRelease };
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
