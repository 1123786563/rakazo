import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { asSystem, createDb } from "@rakazo/db";
import { CATALOG_API_PORT, withClientApi } from "@rakazo/testkit/client-api";
import { provisionNativeAccount, runApksim } from "./native-flow.mjs";

// APKsim's native driver covers the organization journey when instrumentation is unavailable.
process.umask(0o077);
const apk = await realpath(process.argv[2]);
await mkdir(".tmp", { recursive: true });
const out = await mkdtemp(path.resolve(".tmp/org-qa."));
console.log("Results in", out);
const data = path.join(out, "data");
const api = `http://127.0.0.1:${CATALOG_API_PORT}`;
const origin = `http://127.0.0.1:${CATALOG_API_PORT + 2000}`;
const account = {
  email: `org${randomBytes(6).toString("hex")}@example.test`,
  password: randomBytes(16).toString("hex"),
};
const started = Date.now();
const events = [];
try {
  await withClientApi(data, "scripted", async (start) => {
    const db = createDb(process.env.DATABASE_URL);
    const sql = asSystem(db.prisma, "check the disposable APKsim member and space");
    let userId, workId;
    const members = () => sql.member.count({ where: { userId } });
    try {
      await start(undefined, async (route, response) => {
        if (!userId || !["/rpc/organizations/create", "/rpc/organizations/remove"].includes(route))
          return;
        const body = (await response.clone().json()).json;
        if (route.endsWith("/create")) workId = body.id;
        events.push({
          route,
          status: response.status,
          organizations: await members(),
          work: await sql.organization.count({ where: { id: workId, name: "Work" } }),
          spaces: await sql.space.count({ where: { organizationId: workId } }),
          activeSpaceId: body.activeSpaceId,
        });
      });
      const { me, call } = await provisionNativeAccount({ api, origin, ...account });
      userId = me.userId;
      const before = await call("organizations/list");
      assert.equal(before.organizations.length, 1);
      assert.equal(await members(), 1);
      const { id } = await call("bots/create", {
        name: "Researcher",
        description: "",
        computerMode: "team",
      });
      const bot = await call("bots/get", { botId: id });
      assert.equal(bot.name, "Researcher");
      await runApksim({ out, api, apk, flow: "organizations", account });
      assert.ok(workId && workId !== before.organizations[0].id);
      assert.deepEqual(events, [
        {
          route: "/rpc/organizations/create",
          status: 200,
          organizations: 2,
          work: 1,
          spaces: 1,
          activeSpaceId: undefined,
        },
        {
          route: "/rpc/organizations/remove",
          status: 200,
          organizations: 1,
          work: 0,
          spaces: 0,
          activeSpaceId: me.spaceId,
        },
      ]);
      assert.deepEqual(
        (await call("organizations/list")).organizations.map((o) => o.id),
        [before.organizations[0].id],
      );
      assert.equal((await call("bots/get", { botId: id })).spaceId, bot.spaceId);
      assert.equal(await sql.bot.count({ where: { id, spaceId: bot.spaceId, userId } }), 1);
      await writeFile(
        path.join(out, "result.json"),
        JSON.stringify(
          { elapsedMs: Date.now() - started, events, personalBotPreserved: true },
          null,
          2,
        ) + "\n",
      );
    } finally {
      await writeFile(path.join(out, "events.json"), JSON.stringify(events, null, 2) + "\n");
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });
} finally {
  await rm(data, { recursive: true, force: true });
}
