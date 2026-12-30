import assert from "node:assert/strict";

// This fixture lets only one client send at a time. Observe the actual API result
// before cutting the downstream socket, without replacing the handler or its reply.
export function lostReceipt() {
  let active;
  const route = "/rpc/threads/send";
  const checked = new Map();
  return {
    arm(name, marker, before) {
      assert.ok(!active && !checked.has(name));
      assert.ok(marker && !before.users.includes(marker));
      active = { name, marker, before, attempts: [], unexpected: 0 };
    },
    request(name, req, res) {
      if (!active || req.url.split("?")[0] !== route) return;
      if (active.name !== name || active.pending) {
        active.unexpected++;
        return;
      }
      const incoming = { res, chunks: [] };
      active.pending = incoming;
      req.on("data", (chunk) => incoming.chunks.push(chunk));
    },
    async response(path, response) {
      if (path !== route || !active?.pending) return;
      const { pending, attempts } = active;
      const { res, chunks } = pending;
      const { clientNonce } = JSON.parse(Buffer.concat(chunks).toString()).json;
      const { runId } = (await response.clone().json()).json ?? {};
      const drop = attempts.length === 0 && response.status === 200 && !!runId;
      const attempt = { clientNonce, runId, status: response.status, dropped: false };
      attempts.push(attempt);
      if (drop && !res.headersSent && !res.destroyed) {
        res.destroy();
        attempt.dropped = true;
      } else {
        res.once("finish", () => {
          attempt.delivered = res.statusCode === 200;
        });
      }
      active.pending = undefined;
    },
    status() {
      return {
        checked: [...checked.keys()],
        active: active?.name,
        attempts: active?.attempts.length,
        dropped: active?.attempts[0]?.dropped,
        delivered: active?.attempts[1]?.delivered,
      };
    },
    async check(sql, current) {
      assert.ok(active && !active.pending, "Arm a client and wait for its response");
      const { name, marker, before, attempts, unexpected } = active;
      assert.equal(unexpected, 0, "A second sender was active");
      assert.equal(attempts.length, 2, "Expected one lost reply and one retry");
      const { clientNonce, runId } = attempts[0];
      assert.ok(clientNonce && runId);
      assert.deepEqual(attempts, [
        { clientNonce, runId, status: 200, dropped: true },
        { clientNonce, runId, status: 200, dropped: false, delivered: true },
      ]);
      assert.equal(current.threadId, before.threadId);
      assert.deepEqual(current.users, [...before.users, marker]);
      const prefix = current.ids.slice(0, -2);
      // The first focus can finish after the initial empty snapshot. Accept only
      // the server's single introductory choice, never an extra reply or send.
      if (name === "web" && before.ids.length === 0 && prefix.length === 1) {
        const intro = await sql.message.findUniqueOrThrow({
          where: { id: prefix[0] },
          select: { role: true, runId: true, blocks: true, threadId: true },
        });
        assert.equal(intro.threadId, current.threadId);
        assert.equal(intro.role, "bot");
        assert.equal(intro.runId, null);
        assert.deepEqual(
          intro.blocks.map((block) => block.kind),
          ["choice"],
        );
      } else {
        assert.deepEqual(
          prefix,
          before.ids,
          "An earlier message changed or an extra message arrived",
        );
      }
      assert.ok(current.lastReply.includes(marker), "Missing reply to the original submission");
      const [messageId, replyId] = current.ids.slice(-2);
      const where = { threadId: current.threadId };
      const stored = await sql.message.findMany({
        where: { ...where, OR: [{ clientNonce }, { runId }] },
        select: { id: true, role: true, runId: true, clientNonce: true },
        orderBy: { seq: "asc" },
      });
      assert.deepEqual(stored, [
        { id: messageId, role: "user", runId, clientNonce },
        { id: replyId, role: "bot", runId, clientNonce: null },
      ]);
      const runs = await sql.run.findMany({
        where: { ...where, sourceMessageId: messageId },
        select: { id: true, status: true },
      });
      assert.deepEqual(runs, [{ id: runId, status: "completed" }]);
      const proof = { name, marker, before, attempts, current, stored, runs };
      checked.set(name, proof);
      active = undefined;
      return proof;
    },
    complete(clients, restored) {
      assert.ok(!active);
      assert.deepEqual([...checked.keys()].sort(), [...clients].sort());
      const proofs = [...checked.values()];
      assert.equal(new Set(proofs.map((proof) => proof.attempts[0].runId)).size, clients.length);
      assert.equal(
        new Set(proofs.map((proof) => proof.attempts[0].clientNonce)).size,
        clients.length,
      );
      assert.deepEqual(restored, proofs.at(-1).current);
      return proofs;
    },
  };
}
