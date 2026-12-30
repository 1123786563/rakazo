import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { BillingEmulator } from "@rakazo/adapters";
import { asSystem, createDb } from "@rakazo/db";
import { withClientApi } from "@rakazo/testkit/client-api";
import { createWebServer } from "../../server/standalone-server.ts";
import { evidence } from "./evidence.mjs";
import { fixtureSession } from "./native-flow.mjs";

process.umask(0o077);
const root = await realpath(process.argv[2]);
assert.equal(path.dirname(root), await realpath(".tmp"));
assert.match(path.basename(root), /^checkout-qa[.][a-zA-Z0-9]+$/);
const privateDir = path.join(root, "private");
await mkdir(privateDir);
const save = (name, data) =>
  writeFile(path.join(root, name), JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
const origin = "http://127.0.0.1:5195";
const api = "http://127.0.0.1:3195";
class CheckoutProvider extends BillingEmulator {
  // Delay only the provider response. The actual refresh assigns the order of reads.
  async listCreditPurchases(customerId) {
    const snapshot = await super.listCreditPurchases(customerId);
    const paused = this.pause;
    if (paused) {
      this.pause = undefined;
      paused.captured.resolve();
      await paused.release.promise;
    }
    return snapshot;
  }
}
const provider = new CheckoutProvider({ modelCredits: true });
const account = {
  email: "qa" + randomBytes(8).toString("hex") + "@example.test",
  password: randomBytes(16).toString("hex"),
};
const offering = {
  id: "local-test",
  connectionId: "test-connection",
  provider: "scripted",
  modelId: "scripted",
};
process.env.MODEL_CREDIT_OFFERINGS = JSON.stringify({
  defaultOfferingId: offering.id,
  offerings: [offering],
});
try {
  await withClientApi(
    path.join(privateDir, "data"),
    "scripted",
    async (start) => {
      let refreshes = 0;
      let purchases = 0;
      await start(
        undefined,
        async (proc, res) => {
          if (proc === "/rpc/billing/refresh" && res.ok) refreshes++;
          if (proc === "/rpc/billing/purchaseCredits" && res.ok) purchases++;
        },
        { billing: provider },
      );
      const web = createWebServer(root, process.env);
      const cli = createInterface({ input: process.stdin });
      const db = createDb(process.env.DATABASE_URL);
      const sql = asSystem(db.prisma, "inspect the offline checkout");
      try {
        web.listen(5195, "127.0.0.1");
        await once(web, "listening");
        const { call, logout } = await fixtureSession({ api, origin, ...account }, "Test customer");
        const me = await call("me");
        if (me.needsSignupSurvey) await call("onboarding/signupSurvey");
        const { organizationId } = await sql.space.findUniqueOrThrow({
          where: { id: me.spaceId },
          select: { organizationId: true },
        });
        await save("private/account.json", account);
        const ledger = async () => {
          const status = await call("billing/status");
          const where = { organizationId };
          const credits = await sql.modelCreditAccount.findUnique({ where });
          const entries = await sql.modelCreditEntry.findMany({
            where,
            select: { amountMicros: true, disputedMicros: true, pending: true },
          });
          return {
            access: status.access,
            funding: status.funding,
            available: status.creditPurchasesEnabled,
            balance: status.balanceUsd,
            micros: Number(credits?.balanceMicros ?? 0),
            pending: credits?.pendingCreditCheckout ?? false,
            entries: entries.map((row) => ({
              amount: Number(row.amountMicros),
              held: Number(row.disputedMicros),
              pending: row.pending,
            })),
          };
        };
        const empty = {
          access: false,
          funding: null,
          available: true,
          balance: 0,
          micros: 0,
          pending: false,
          entries: [],
        };
        const before = await ledger();
        assert.deepEqual(before, empty);
        await save("before.json", before);
        const order = { client: "desktop", amountCents: 2000, monthly: true };
        const anonymous = await fetch(api + "/rpc/billing/purchaseCredits", {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ json: order }),
          signal: AbortSignal.timeout(30_000),
        });
        assert.equal(anonymous.status, 401);
        assert.equal(provider.creditCheckouts.size, 0);
        assert.deepEqual(await ledger(), empty);
        await call("billing/purchaseCredits", order);
        assert.equal(purchases, 1);
        const { customerId } = await sql.billingAccount.findUniqueOrThrow({
          where: { organizationId },
        });
        assert.ok(provider.creditCheckouts.has(customerId));
        await provider.expireOpenCheckouts(customerId);
        await call("billing/refresh");
        const expired = await ledger();
        assert.equal(provider.creditCheckouts.size, 0);
        assert.deepEqual(expired, { ...empty, pending: true });
        await save("expired.json", { anonymous: anonymous.status, expired });
        console.log(
          "Checkout ready. Start the packaged client. Use complete | verify | finish | quit",
        );
        const completed = {
          access: true,
          funding: "credits",
          available: true,
          balance: 20,
          micros: 20_000_000,
          pending: false,
          entries: [{ amount: 20_000_000, held: 0, pending: false }],
        };
        let atHandoff, verified;
        for await (const line of cli) {
          const cmd = line.trim();
          if (cmd === "quit") break;
          if (cmd === "complete") {
            assert.equal(purchases, 2);
            assert.equal(provider.creditCheckouts.size, 1);
            const checkout = provider.creditCheckouts.get(customerId);
            assert.equal(checkout.monthly, true);
            assert.equal(checkout.amountCents, 2000);
            assert.equal(checkout.successUrl, origin + "/integrations/callback?checkout=success");
            assert.equal(checkout.cancelUrl, origin + "/integrations/callback?checkout=cancel");
            const request = (await readFile(path.join(privateDir, "external"), "utf8")).trim();
            assert.equal(request, "https://billing.emulator.invalid/credits/" + customerId);
            const pending = await ledger();
            assert.deepEqual(pending, { ...empty, pending: true });
            await save("pending.json", pending);
            atHandoff = refreshes;
            provider.completeCreditCheckout(customerId);
            await save("callback.json", {
              url: checkout.successUrl,
              amountCents: checkout.amountCents,
            });
            console.log("Provider completed, open the stored callback in the separate browser");
            continue;
          }
          if (cmd === "verify" || cmd === "finish") {
            assert.equal(purchases, 2);
            assert.ok(refreshes > atHandoff, "The app must reconcile the checkout on return");
            const paid = await ledger();
            assert.deepEqual(paid, completed);
            if (cmd === "verify") {
              await save("verify.json", { paid, refreshes, purchases });
              verified = paid;
              console.log("Checkout reconciled once, restart the packaged client");
              continue;
            }
            assert.deepEqual(paid, verified);
            await call("billing/refresh");
            assert.deepEqual(await ledger(), paid);

            const captured = Promise.withResolvers();
            const release = Promise.withResolvers();
            provider.pause = { captured, release };
            const older = call("billing/refresh");
            let disputed;
            try {
              await Promise.race([
                captured.promise,
                older.then(() => assert.fail("No provider read")),
              ]);
              const purchases = provider.creditPurchases.get(customerId);
              assert.equal(purchases.length, 1);
              provider.creditPurchases.set(customerId, [{ ...purchases[0], disputedCents: 2000 }]);
              await call("billing/refresh");
              disputed = await ledger();
              assert.equal(disputed.balance, 0);
              assert.equal(disputed.micros, 0);
              assert.deepEqual(disputed.entries, [{ amount: 0, held: 20_000_000, pending: false }]);
            } finally {
              release.resolve();
              await older;
            }
            assert.deepEqual(await ledger(), disputed);
            const { hashes, json, screenshot } = evidence(root);
            const processes = json("desktop/processes.json");
            assert.equal(processes.length, 2);
            assert.ok(processes.every((p) => p.packaged === true && Number.isInteger(p.pid)));
            assert.notEqual(processes[0].pid, processes[1].pid);
            for (const step of ["returned", "reopened"]) {
              assert.deepEqual(json(`desktop/${step}.json`), {
                status: 200,
                amount: paid.balance,
                access: paid.access,
                funding: paid.funding,
              });
              screenshot(`desktop/${step}.png`);
              screenshot(`desktop/${step}-plan.png`);
            }
            screenshot("desktop/paywall.png");
            screenshot("desktop/pending.png");
            screenshot("web/callback.png");
            assert.equal(json("web/callback.json").href, "rakazo://billing");
            for (const step of ["before", "expired", "pending", "callback", "verify"])
              json(step + ".json");
            await logout();
            await save("finish.json", { paid, disputed, refreshes, purchases, hashes });
            console.log(
              "Restart and replay retained one credit. A late response did not reverse the hold.",
            );
            return;
          }
          throw new Error("Unexpected command");
        }
        throw new Error("Checkout stopped before persistence was verified");
      } finally {
        cli.close();
        web.close();
        web.closeAllConnections();
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    },
    3195,
  );
} finally {
  await rm(privateDir, { recursive: true, force: true });
}
