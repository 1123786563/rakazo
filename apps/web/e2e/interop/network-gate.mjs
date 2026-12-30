import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

// The public origin is shared by both renderers. Expo has two loopback origins so
// neither the platform nor a particular device's address needs to be guessed.
export async function networkGate(web, receipt) {
  const channels = new Map(
    ["web", "desktop", "ios", "android"].map((name) => [
      name,
      {
        name,
        streams: new Set(),
        offline: false,
        reads: 0,
        opens: 0,
        rejected: 0,
        sends: 0,
        documents: 0,
      },
    ]),
  );
  const servers = [];
  const roleReads = [];
  const sockets = new Map();
  function observe(channel, request, response) {
    const route = request.url.split("?")[0];
    const requested = Date.now();
    if (route === "/rpc/notifications/subscribe") {
      channel.streams.add(response);
      response.once("close", () => channel.streams.delete(response));
      channel.opens++;
    }
    response.once("finish", () => {
      // Preserve the order of access checks without recording headers, IDs or payloads.
      if (
        [
          "/rpc/me",
          "/rpc/spaces/list",
          "/rpc/organizations/list",
          "/rpc/organizations/integrations",
          "/rpc/audit/events",
          "/rpc/artifacts/getById",
        ].includes(route)
      ) {
        const scope = request.headers["x-rakazo-space-id"] ? "scoped" : "default";
        console.log("Access", Date.now(), channel.name, route, scope, response.statusCode);
      }
      if (response.statusCode !== 200) return;
      if (route === "/rpc/audit/events" || route === "/rpc/organizations/integrations")
        roleReads.push({ client: channel.name, route, requested });
      if (request.headers["sec-fetch-dest"] === "document") channel.documents++;
      if (route === "/rpc/threads/get" || route === "/rpc/threads/head") channel.reads++;
      if (route === "/rpc/threads/send") channel.sends++;
    });
  }
  const snapshots = () =>
    Object.fromEntries(
      Array.from(channels, ([name, value]) => {
        const { streams, ...counters } = value;
        const live = [...streams].filter(
          (r) => r.headersSent && !r.destroyed && r.statusCode === 200,
        ).length;
        return [name, { ...counters, live }];
      }),
    );
  async function close() {
    for (const server of servers) {
      server.close();
      server.closeAllConnections();
    }
    for (const socket of sockets.keys()) socket.destroy();
  }
  try {
    for (const [port, mobile] of [
      [5195, null],
      [3196, "ios"],
      [3197, "android"],
    ]) {
      function accept(req) {
        const name = mobile ?? (/Electron\//.test(req.headers["user-agent"]) ? "desktop" : "web");
        const channel = channels.get(name);
        const socket = req.socket;
        if (channel.offline) {
          channel.rejected++;
          socket.destroy();
          return;
        }
        if (!sockets.has(socket)) socket.once("close", () => sockets.delete(socket));
        sockets.set(socket, channel);
        return channel;
      }
      const server = createServer((req, res) => {
        const channel = accept(req);
        if (!channel) return;
        observe(channel, req, res);
        receipt?.request(channel.name, req, res);
        web.emit("request", req, res);
      });
      server.on("upgrade", (req, socket, head) => {
        if (accept(req)) web.emit("upgrade", req, socket, head);
      });
      servers.push(server);
      server.listen(port, "127.0.0.1");
      await once(server, "listening");
    }
    return {
      snapshots,
      roleReads,
      close,
      async cut(name) {
        const before = snapshots()[name];
        assert.ok(
          before.live > 0 && !before.offline,
          "A live subscription is required before disconnect",
        );
        const channel = channels.get(name);
        channel.offline = true;
        await Promise.all(
          [...sockets].map(async ([socket, owner]) => {
            if (owner !== channel) return;
            const closed = new Promise((resolve) => socket.once("close", resolve));
            socket.destroy();
            await closed;
          }),
        );
        assert.equal(snapshots()[name].live, 0);
      },
      resume(name) {
        const channel = channels.get(name);
        assert.ok(channel.offline);
        channel.offline = false;
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
