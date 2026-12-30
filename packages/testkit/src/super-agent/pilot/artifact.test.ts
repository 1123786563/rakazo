import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyBytes } from "./artifact.js";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const fixture = {
  bytes: [97, 98, 99],
  sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
};

function attachmentResponse(bytes: Uint8Array): Response {
  const body = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(body).set(bytes);
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": 'attachment; filename="comparison.md"',
    },
  });
}

async function readDownload(response: Response): Promise<Uint8Array> {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/octet-stream");
  return new Uint8Array(await response.arrayBuffer());
}

describe("verifyBytes", () => {
  it("matches another device's downloaded attachment with the server receipt", async () => {
    const bytes = await readDownload(attachmentResponse(Uint8Array.from(fixture.bytes)));
    expect(sha256(bytes)).toBe(fixture.sha256);
    expect(verifyBytes(bytes, fixture.sha256)).toBe(true);
  });

  it("fails when one byte of the downloaded attachment changes", async () => {
    const changed = Uint8Array.from(fixture.bytes);
    changed[2] = 100;
    const bytes = await readDownload(attachmentResponse(changed));
    expect(sha256(bytes)).not.toBe(fixture.sha256);
    expect(verifyBytes(bytes, fixture.sha256)).toBe(false);
  });

  it("fails for an empty response", async () => {
    const bytes = await readDownload(attachmentResponse(new Uint8Array(0)));
    expect(bytes).toHaveLength(0);
    expect(verifyBytes(bytes, fixture.sha256)).toBe(false);
    expect(verifyBytes(bytes, sha256(bytes))).toBe(false);
  });

  it("fails when the download returns a login HTML page", async () => {
    const response = new Response("<!doctype html><html><body><form>Sign in</form></body></html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
    expect(response.headers.get("content-type")).toContain("text/html");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(sha256(bytes)).not.toBe(fixture.sha256);
    expect(verifyBytes(bytes, fixture.sha256)).toBe(false);
  });
});
