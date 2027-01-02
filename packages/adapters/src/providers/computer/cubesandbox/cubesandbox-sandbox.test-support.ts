import { deferred } from "@rakazo/core/test-async";
import { parse } from "shell-quote";
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from "undici";
import { onTestFinished } from "vitest";
import { remoteDesktopShell } from "../../../computers/sandbox/remote-desktop-sandbox.test-support.js";
import { desktopCommandResponder } from "../../../computers/screens/linux-desktop.test-support.js";
import { CubeSandboxProvider } from "./cubesandbox-sandbox.js";

export const cubeOptions = {
  apiUrl: "https://api.example.test",
  apiKey: "test-cube-key",
  domain: "computers.example.test",
};

function frame(payload: object, flags = 0) {
  const data = Buffer.from(JSON.stringify(payload));
  const prefix = Buffer.alloc(5);
  prefix[0] = flags;
  prefix.writeUInt32BE(data.length, 1);
  return Buffer.concat([prefix, data]);
}

function commandReply(exitCode: number, stdout = "", stderr = "") {
  return {
    statusCode: 200,
    responseOptions: { headers: { "content-type": "application/connect+json" } },
    data: Buffer.concat([
      frame({ event: { start: { pid: 12 } } }),
      frame({ event: { data: { stdout: Buffer.from(stdout).toString("base64") } } }),
      frame({ event: { data: { stderr: Buffer.from(stderr).toString("base64") } } }),
      frame({ event: { end: { exitCode, exited: true } } }),
      frame({}, 2),
    ]),
  };
}

interface ProcessConfig {
  args: string[];
  envs: Record<string, string>;
  cwd?: string;
}

// Exercise the published SDK, including Connect framing and the credentials on each request.
// A missing mock cannot fall through to the network.
export function emulatedCube(dataDir?: string) {
  const previous = getGlobalDispatcher();
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  const started = deferred();
  const stopped = deferred();
  onTestFinished(async () => {
    stopped.resolve();
    setGlobalDispatcher(previous);
    await agent.close();
  });
  const id = "cube-1";
  const cloud = {
    state: "gone",
    token: "test-traffic",
    domain: cubeOptions.domain,
    createStatus: 201,
    connectStatus: 200,
    omitReconnectToken: false,
    killStatus: 200,
    requests: [] as string[],
    payloads: [] as unknown[],
    commands: [] as ProcessConfig[],
    started: started.promise,
    files: new Map<string, { content: Uint8Array; mode: number }>(),
    respond: desktopCommandResponder(),
  };
  const api = agent.get(cubeOptions.apiUrl);
  api
    .intercept({ path: /.*/, method: /.*/ })
    .reply<object>(async ({ path, method, headers, body }) => {
      const request = `${method} ${path}`;
      cloud.requests.push(request);
      const auth = new Headers(headers as HeadersInit);
      if (auth.get("authorization") !== `Bearer ${cubeOptions.apiKey}`) return { statusCode: 401 };
      if (body) cloud.payloads.push(await new Response(body as BodyInit).json());
      const reply = {
        sandboxID: id,
        domain: cloud.domain,
        trafficAccessToken: cloud.token,
        envdAccessToken: "test-envd",
      };
      if (request === "POST /sandboxes") {
        if (cloud.createStatus === 201) cloud.state = "running";
        return { statusCode: cloud.createStatus, data: reply };
      }
      if (cloud.state === "gone" || !path.startsWith(`/sandboxes/${id}`))
        return { statusCode: 404, data: { message: "sandbox not found" } };
      if (request === `POST /sandboxes/${id}/connect`) {
        if (cloud.connectStatus === 200) cloud.state = "running";
        return {
          statusCode: cloud.connectStatus,
          data: cloud.omitReconnectToken ? { ...reply, trafficAccessToken: undefined } : reply,
        };
      }
      if (request === `GET /sandboxes/${id}`)
        return { statusCode: 200, data: { state: cloud.state } };
      if (request === `POST /sandboxes/${id}/pause`) cloud.state = "paused";
      else if (request === `DELETE /sandboxes/${id}`) cloud.state = "gone";
      else if (request !== `POST /sandboxes/${id}/timeout`) return { statusCode: 400 };
      return { statusCode: 204 };
    })
    .persist();

  const proxy = agent.get(`https://49983-${id}.${cubeOptions.domain}`);
  proxy
    .intercept({ path: /.*/, method: /.*/ })
    .reply<object>(async ({ path, method, headers, body }) => {
      const url = new URL(path, cubeOptions.apiUrl);
      const auth = new Headers(headers as HeadersInit);
      cloud.requests.push(`${method} ${url.pathname}`);
      if (
        cloud.state !== "running" ||
        auth.get("e2b-traffic-access-token") !== cloud.token ||
        auth.get("x-access-token") !== "test-envd"
      )
        return { statusCode: 403 };
      if (url.pathname === "/files") {
        const target = url.searchParams.get("path")!;
        if (url.searchParams.get("username") !== "user" || auth.has("authorization"))
          return { statusCode: 403 };
        if (method === "POST") {
          const content = await new Response(body as BodyInit).bytes();
          cloud.files.set(target, { content, mode: 0o600 });
          return { statusCode: 200 };
        }
        const file = cloud.files.get(target);
        return file ? { statusCode: 200, data: Buffer.from(file.content) } : { statusCode: 404 };
      }
      if (path !== "/process.Process/Start") return { statusCode: 400 };
      if (auth.get("authorization") !== `Basic ${Buffer.from("user:").toString("base64")}`)
        return { statusCode: 403 };
      const envelope = Buffer.from(await new Response(body as BodyInit).bytes());
      const { process }: { process: ProcessConfig } = JSON.parse(envelope.subarray(5).toString());
      const script = process.args.at(-1)!;
      if (script.startsWith("pid=")) {
        const target = cloud.commands.at(-1)?.args.at(-1)?.split(" ")[2];
        if (!target || !script.includes(`^${target} `) || !script.includes('kill -KILL -- "-$pid"'))
          return commandReply(1);
        if (cloud.killStatus !== 200) return { statusCode: cloud.killStatus };
        stopped.resolve();
        return commandReply(0);
      }
      cloud.commands.push(process);
      const command = parse(script).at(-1);
      if (typeof command !== "string") return commandReply(1);
      if (command.includes("hold-for-cancel")) {
        started.resolve();
        await stopped.promise;
        return commandReply(137);
      }
      const result = remoteDesktopShell(cloud, command, process.envs);
      return commandReply(result.exitCode, result.stdout, result.stderr);
    })
    .persist();
  return { cloud, provider: new CubeSandboxProvider({ ...cubeOptions, dataDir }) };
}
