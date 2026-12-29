import { describe, it, expect, afterEach } from "vitest";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import { startServer } from "./stdio-client.js";

const spawnNode = (script: string) =>
  startServer(process.execPath, ["-e", script], { cwd: os.tmpdir(), env: process.env });

const rejection = async (promise: Promise<unknown>): Promise<Error> => {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(Error);
    return err as Error;
  }
  throw new Error("expected the request to reject");
};

describe("stdio test client", () => {
  let child: ChildProcessWithoutNullStreams | undefined;
  afterEach(() => child?.kill());

  it("rejects promptly with exit code 3 and captured stderr when the child exits", async () => {
    const server = spawnNode("process.stderr.write('boom'); process.exit(3)");
    child = server.child;
    const started = Date.now();
    const err = await rejection(server.request(1, "ping", {}));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(err.message).toMatch(/3/);
    expect(err.message).toContain("boom");
  }, 3000);

  it("rejects every pending request when the child exits", async () => {
    const server = spawnNode(
      "process.stdin.resume(); process.stdin.on('data', () => { process.stderr.write('boom'); process.exit(3); });",
    );
    child = server.child;
    const started = Date.now();
    const first = rejection(server.request(1, "ping", {}));
    const second = rejection(server.request(2, "ping", {}));
    const [a, b] = await Promise.all([first, second]);
    expect(Date.now() - started).toBeLessThan(2000);
    for (const err of [a, b]) {
      expect(err.message).toMatch(/3/);
      expect(err.message).toContain("boom");
    }
  }, 3000);

  it("rejects a request issued after the child has already exited", async () => {
    const server = spawnNode("process.stderr.write('boom'); process.exit(3)");
    child = server.child;
    await rejection(server.request(1, "ping", {}));
    const started = Date.now();
    const err = await rejection(server.request(2, "ping", {}));
    expect(Date.now() - started).toBeLessThan(500);
    expect(err.message).toMatch(/3/);
    expect(err.message).toContain("boom");
  }, 3000);

  it("rejects promptly when the child is killed by a signal", async () => {
    const server = spawnNode("setInterval(() => {}, 1000)");
    child = server.child;
    const pending = rejection(server.request(1, "ping", {}));
    server.child.kill("SIGTERM");
    const started = Date.now();
    const err = await pending;
    expect(Date.now() - started).toBeLessThan(2000);
    expect(err.message).toMatch(/SIGTERM/);
  }, 3000);

  it("still resolves a request that receives a response", async () => {
    const server = spawnNode(
      "let buf=''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (chunk) => { buf += chunk; const i = buf.indexOf('\\n'); if (i < 0) return; const msg = JSON.parse(buf.slice(0, i)); process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) + '\\n'); });",
    );
    child = server.child;
    const res = await server.request(1, "ping", {});
    expect(res.error).toBeUndefined();
    expect(res.result).toEqual({ ok: true });
  });
});
