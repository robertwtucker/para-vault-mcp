import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryTransport, LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import type { JSONRPCMessage } from "@modelcontextprotocol/server";
import { buildServer } from "../../src/server.js";
import { EDIT_SECTION_OUTPUT_SCHEMA } from "../../src/tools/receipt.js";
import { DEFAULT_CONFIG } from "../../src/vault/config.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";

interface JsonRpcResult {
  id: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

async function connectClient(vaultPath: string) {
  const { mcp } = buildServer(vaultPath, DEFAULT_CONFIG);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const pending = new Map<number, (m: JsonRpcResult) => void>();
  clientTransport.onmessage = (m) => {
    const msg = m as unknown as JsonRpcResult;
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)!(msg);
      pending.delete(msg.id);
    }
  };
  await mcp.connect(serverTransport);
  await clientTransport.start();
  let nextId = 0;
  const request = (method: string, params?: unknown) =>
    new Promise<JsonRpcResult>((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      void clientTransport.send({ jsonrpc: "2.0", id, method, params } as JSONRPCMessage);
    });
  await request("initialize", {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "edit-section-test", version: "0.0.0" },
  });
  await clientTransport.send({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  } as JSONRPCMessage);
  return { request, close: () => clientTransport.close() };
}

function versionOf(bytes: Buffer | string): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function receiptOf(res: JsonRpcResult) {
  const receipt = res.result?.structuredContent;
  expect(receipt).toEqual(JSON.parse((res.result?.content as { text: string }[])[0]!.text));
  return EDIT_SECTION_OUTPUT_SCHEMA.parse(receipt);
}

const MIDDLE = [
  "---",
  "title: Sample",
  "---",
  "",
  "## Tasks",
  "- a",
  "",
  "## Log",
  "- old",
  "### Nested",
  "- nest",
  "",
  "## Next",
  "- n",
  "",
].join("\n");

describe("edit_section over tools/call", () => {
  let vault: { path: string; cleanup: () => void } | undefined;
  afterEach(() => vault?.cleanup());

  it("appends, prepends, and replaces only the target section", async () => {
    vault = makeTmpVault();
    const rel = "note.md";
    const file = path.join(vault.path, rel);
    writeFileSync(file, MIDDLE);
    const { request, close } = await connectClient(vault.path);

    const appended = await request("tools/call", {
      name: "edit_section",
      arguments: { path: rel, heading: "## Log", mode: "append", content: "- appended" },
    });
    expect(appended.result?.isError).toBeFalsy();
    const appendReceipt = receiptOf(appended);
    expect(appendReceipt).toMatchObject({
      ok: true,
      path: rel,
      heading: "## Log",
      mode: "append",
    });
    if (!appendReceipt.ok) return;
    expect(appendReceipt.version).toBe(versionOf(readFileSync(file)));
    expect(readFileSync(file, "utf8")).toBe(
      MIDDLE.replace("- nest\n\n## Next", "- nest\n- appended\n\n## Next"),
    );

    writeFileSync(file, MIDDLE);
    const prepended = await request("tools/call", {
      name: "edit_section",
      arguments: { path: rel, heading: "Log", mode: "prepend", content: "- first" },
    });
    expect(receiptOf(prepended)).toMatchObject({ ok: true, heading: "## Log", mode: "prepend" });
    expect(readFileSync(file, "utf8")).toBe(MIDDLE.replace("## Log\n- old", "## Log\n- first\n- old"));

    writeFileSync(file, MIDDLE);
    const replaced = await request("tools/call", {
      name: "edit_section",
      arguments: { path: rel, heading: "## Log", mode: "replace", content: "- only" },
    });
    expect(receiptOf(replaced)).toMatchObject({ ok: true, mode: "replace" });
    expect(readFileSync(file, "utf8")).toBe(
      MIDDLE.replace("- old\n### Nested\n- nest\n\n", "- only\n"),
    );

    const last = ["## Tasks", "- a", "", "## Log", "- last", ""].join("\n");
    writeFileSync(file, last);
    const lastAppend = await request("tools/call", {
      name: "edit_section",
      arguments: { path: rel, heading: "## Log", mode: "append", content: "- end" },
    });
    expect(receiptOf(lastAppend).ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(["## Tasks", "- a", "", "## Log", "- last", "- end", ""].join("\n"));

    writeFileSync(file, last);
    const lastPrepend = await request("tools/call", {
      name: "edit_section",
      arguments: { path: rel, heading: "## Log", mode: "prepend", content: "- first" },
    });
    expect(receiptOf(lastPrepend).ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(["## Tasks", "- a", "", "## Log", "- first", "- last", ""].join("\n"));

    writeFileSync(file, last);
    const lastReplace = await request("tools/call", {
      name: "edit_section",
      arguments: { path: rel, heading: "## Log", mode: "replace", content: "- only" },
    });
    expect(receiptOf(lastReplace).ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(["## Tasks", "- a", "", "## Log", "- only", ""].join("\n"));
    await close();
  });

  it("refuses a missing heading unless create_if_missing adds it at the end", async () => {
    vault = makeTmpVault();
    const rel = "note.md";
    const original = "## Tasks\n- a\n";
    writeFileSync(path.join(vault.path, rel), original);
    const { request, close } = await connectClient(vault.path);

    const refused = await request("tools/call", {
      name: "edit_section",
      arguments: { path: rel, heading: "## Log", mode: "append", content: "- new" },
    });
    expect(refused.result?.isError).toBe(true);
    expect(receiptOf(refused)).toMatchObject({ ok: false, reason: "heading_not_found", path: rel });
    expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(original);

    const created = await request("tools/call", {
      name: "edit_section",
      arguments: {
        path: rel,
        heading: "## Log",
        mode: "append",
        content: "- new",
        create_if_missing: true,
      },
    });
    expect(receiptOf(created).ok).toBe(true);
    expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe("## Tasks\n- a\n## Log\n- new\n");
    await close();
  });

  describe("heading and createdHeading in the receipt", () => {
    const NOTE = "1-Projects/Example Project/_project.md";
    let file: string;
    let client: Awaited<ReturnType<typeof connectClient>>;
    beforeEach(async () => {
      vault = makeTmpVault();
      file = path.join(vault.path, NOTE);
      mkdirSync(path.dirname(file), { recursive: true });
      client = await connectClient(vault.path);
    });
    afterEach(() => client.close());

    const edit = async (args: Record<string, unknown>) =>
      receiptOf(
        await client.request("tools/call", {
          name: "edit_section",
          arguments: { path: NOTE, mode: "append", content: "- x", ...args },
        }),
      );

    it.each([
      { heading: "Log" },
      { heading: "  Log  " },
      { heading: "Log", level: 2 },
      { heading: "## Log" },
      { heading: "##   Log ##  " },
    ])("returns the edited heading for %j", async (args) => {
      writeFileSync(file, "# Log\n\n##  Log ##\n- one\n");
      expect(await edit(args)).toMatchObject({ ok: true, heading: "## Log", createdHeading: false });
      expect(readFileSync(file, "utf8")).toBe("# Log\n\n##  Log ##\n- one\n- x\n");
    });

    it.each(["append", "prepend", "replace"])(
      "reports a heading that %s added, and edits it when the heading is passed back",
      async (mode) => {
        writeFileSync(file, "## Fresh\n- other\n");
        const added = await edit({ heading: "Fresh", level: 3, mode, create_if_missing: true });
        expect(added).toMatchObject({ ok: true, heading: "### Fresh", createdHeading: true });
        expect(readFileSync(file, "utf8")).toBe("## Fresh\n- other\n### Fresh\n- x\n");

        const again = await edit({ heading: added.heading, mode: "replace", content: "- y" });
        expect(again).toMatchObject({ ok: true, heading: "### Fresh", createdHeading: false });
        expect(readFileSync(file, "utf8")).toBe("## Fresh\n- other\n### Fresh\n- y\n");
      },
    );

    it.each(["## Log # #", "Log #"])(
      "returns %j so that it does not name the section without the final #",
      async (heading) => {
        writeFileSync(file, "## Log\n- one\n\n## Log # #\n- two\n");
        const first = await edit({ heading });
        expect(first).toMatchObject({ ok: true, heading: "## Log # #", createdHeading: false });

        expect(await edit({ heading: first.heading, content: "- y" })).toMatchObject({
          ok: true,
          heading: "## Log # #",
        });
        expect(readFileSync(file, "utf8")).toBe("## Log\n- one\n\n## Log # #\n- two\n- x\n- y\n");
      },
    );

    it.each(["## Log ## #", "## Log\t# #", "## C#"])(
      "returns %j as it is in the note, and edits it when passed back",
      async (heading) => {
        writeFileSync(file, `## Log\n- one\n\n${heading}\n- two\n`);
        const first = await edit({ heading });
        expect(first).toMatchObject({ ok: true, heading, createdHeading: false });

        expect(await edit({ heading: first.heading, content: "- y" })).toMatchObject({ ok: true, heading });
        expect(readFileSync(file, "utf8")).toBe(`## Log\n- one\n\n${heading}\n- two\n- x\n- y\n`);
      },
    );

    it("does not report a heading as added when create_if_missing finds it", async () => {
      writeFileSync(file, "## Log\n- one\n");
      expect(await edit({ heading: "Log", create_if_missing: true })).toMatchObject({
        ok: true,
        heading: "## Log",
        createdHeading: false,
      });
    });
  });

  describe("where append puts the content", () => {
    const NOTE = "1-Projects/Example Project/_project.md";
    let file: string;
    let client: Awaited<ReturnType<typeof connectClient>>;
    beforeEach(async () => {
      vault = makeTmpVault();
      file = path.join(vault.path, NOTE);
      mkdirSync(path.dirname(file), { recursive: true });
      client = await connectClient(vault.path);
    });
    afterEach(() => client.close());

    const editLog = async (note: string, content: string, args: Record<string, unknown> = {}) => {
      writeFileSync(file, note);
      const res = await client.request("tools/call", {
        name: "edit_section",
        arguments: { path: NOTE, heading: "Log", mode: "append", content, ...args },
      });
      expect(receiptOf(res).ok).toBe(true);
      return readFileSync(file, "utf8");
    };

    it.each([
      [
        "one blank line before the next heading",
        "## Log\n- one\n\n## Next\n",
        "## Log\n- one\n- two\n\n## Next\n",
      ],
      ["several blank lines", "## Log\n- one\n\n\n\n## Next\n", "## Log\n- one\n- two\n\n\n\n## Next\n"],
      [
        "blank lines that hold spaces or tabs",
        "## Log\n- one\n  \n\t\n## Next\n",
        "## Log\n- one\n- two\n  \n\t\n## Next\n",
      ],
      ["no blank line", "## Log\n- one\n## Next\n", "## Log\n- one\n- two\n## Next\n"],
      [
        "blank lines between entries",
        "## Log\n- zero\n\n- one\n\n## Next\n",
        "## Log\n- zero\n\n- one\n- two\n\n## Next\n",
      ],
      ["no text, one blank line", "## Log\n\n## Next\n", "## Log\n- two\n\n## Next\n"],
      ["no text, no blank line", "## Log\n## Next\n", "## Log\n- two\n## Next\n"],
      [
        "a subheading",
        "## Log\n- one\n\n### Sub\n- sub\n\n## Next\n",
        "## Log\n- one\n\n### Sub\n- sub\n- two\n\n## Next\n",
      ],
      [
        "fenced code at its end",
        "## Log\n```\n## Next\n\n```\n\n## Next\n",
        "## Log\n```\n## Next\n\n```\n- two\n\n## Next\n",
      ],
      [
        "a last line that holds only a no-break space",
        "## Log\n- one\n\u00a0\n\n## Next\n",
        "## Log\n- one\n\u00a0\n- two\n\n## Next\n",
      ],
      ["the last section", "## Log\n- one\n", "## Log\n- one\n- two\n"],
      ["blank lines at the end of the note", "## Log\n- one\n\n\n", "## Log\n- one\n- two\n\n\n"],
      ["no final line break", "## Log\n- one", "## Log\n- one\n- two"],
      ["no text and no final line break", "# Day\n## Log", "# Day\n## Log\n- two"],
    ])("appends after the last non-blank line: %s", async (_name, before, after) => {
      expect(await editLog(before, "- two")).toBe(after);
      expect(await editLog(before.replaceAll("\n", "\r\n"), "- two")).toBe(after.replaceAll("\n", "\r\n"));
    });

    it("joins a paragraph to the one before, unless the content starts with a blank line", async () => {
      const note = "## Log\nFirst paragraph.\n\n## Next\n";
      expect(await editLog(note, "Second paragraph.")).toBe(
        "## Log\nFirst paragraph.\nSecond paragraph.\n\n## Next\n",
      );
      expect(await editLog(note, "\nSecond paragraph.")).toBe(
        "## Log\nFirst paragraph.\n\nSecond paragraph.\n\n## Next\n",
      );
    });

    it("leaves prepend and replace as they were", async () => {
      const note = "## Log\n\n- one\n\n\n## Next\n";
      expect(await editLog(note, "- two", { mode: "prepend" })).toBe("## Log\n- two\n\n- one\n\n\n## Next\n");
      expect(await editLog(note, "- two", { mode: "replace" })).toBe("## Log\n- two\n## Next\n");
    });
  });

  describe("how heading is read", () => {
    const NOTE = "1-Projects/Example Project/Notes.md";
    let file: string;
    let client: Awaited<ReturnType<typeof connectClient>>;
    beforeEach(async () => {
      vault = makeTmpVault();
      file = path.join(vault.path, NOTE);
      mkdirSync(path.dirname(file), { recursive: true });
      client = await connectClient(vault.path);
    });
    afterEach(() => client.close());

    const edit = async (note: string, args: Record<string, unknown>) => {
      writeFileSync(file, note);
      const res = await client.request("tools/call", {
        name: "edit_section",
        arguments: { path: NOTE, mode: "append", content: "- new", ...args },
      });
      const receipt = receiptOf(res);
      expect(res.result?.isError === true).toBe(!receipt.ok);
      return { receipt, note: readFileSync(file, "utf8") };
    };

    describe("whitespace before the # marks", () => {
      it.each([" ", "  ", "   ", "    ", "\t", " \t  ", "\u00a0"])("edits the existing heading after %j", async (indent) => {
        for (const args of [{}, { create_if_missing: true }, { level: 2 }, { level: 2, create_if_missing: true }]) {
          const edited = await edit("## Log\n- one\n", { heading: `${indent}## Log`, ...args });
          expect(edited.receipt).toMatchObject({ ok: true, heading: "## Log", createdHeading: false });
          expect(edited.note).toBe("## Log\n- one\n- new\n");
        }
      });

      it("refuses a level that differs from the marks", async () => {
        for (const args of [{}, { create_if_missing: true }]) {
          const refused = await edit("## Log\n- one\n", { heading: " ## Log", level: 3, ...args });
          expect(refused.receipt).toMatchObject({ ok: false, reason: "invalid_input" });
          expect(refused.note).toBe("## Log\n- one\n");
        }
      });

      it("adds a missing heading at the level of the marks", async () => {
        const added = await edit("## Log\n- one\n", { heading: " ### Fresh", create_if_missing: true });
        expect(added.receipt).toMatchObject({ ok: true, heading: "### Fresh", createdHeading: true });
        expect(added.note).toBe("## Log\n- one\n### Fresh\n- new\n");
      });

      it("still finds a title that starts with # marks", async () => {
        const edited = await edit("## Log\n- one\n\n## ## Log\n- two\n", { heading: "## ## Log" });
        expect(edited.receipt).toMatchObject({ ok: true, heading: "## ## Log", createdHeading: false });
        expect(edited.note).toBe("## Log\n- one\n\n## ## Log\n- two\n- new\n");
      });

      it.each(["    ", "\t"])("does not match a line in the note that starts with %j", async (indent) => {
        const note = `${indent}## Log\n- one\n`;
        for (const heading of ["## Log", `${indent}## Log`]) {
          const refused = await edit(note, { heading });
          expect(refused.receipt).toMatchObject({ ok: false, reason: "heading_not_found" });
          expect(refused.note).toBe(note);
        }
      });
    });

    describe("a missing title that ends in #", () => {
      it.each(["append", "prepend", "replace"])("%s adds it, and later calls edit it", async (mode) => {
        const added = await edit("## Log\n- one\n", { heading: "Log #", mode, create_if_missing: true });
        expect(added.receipt).toMatchObject({ ok: true, heading: "## Log # #", createdHeading: true });
        expect(added.note).toBe("## Log\n- one\n## Log # #\n- new\n");

        for (const heading of ["Log #", "## Log # #"]) {
          const again = await edit(added.note, { heading, content: "- two", create_if_missing: true });
          expect(again.receipt).toMatchObject({ ok: true, heading: "## Log # #", createdHeading: false });
          expect(again.note).toBe("## Log\n- one\n## Log # #\n- new\n- two\n");
        }
      });

      it.each([
        [{ heading: "Log #", level: 3 }, "### Log # #"],
        [{ heading: "Log ##" }, "## Log ## #"],
        [{ heading: "## Log # #" }, "## Log # #"],
        [{ heading: "C#" }, "## C#"],
      ])("adds %j as %j", async (args, line) => {
        const added = await edit("## Log\n- one\n", { ...args, create_if_missing: true });
        expect(added.receipt).toMatchObject({ ok: true, heading: line, createdHeading: true });
        expect(added.note).toBe(`## Log\n- one\n${line}\n- new\n`);
      });

      it("reads one closing mark after # marks as no part of the title", async () => {
        const edited = await edit("## Log\n- one\n", { heading: "## Log #", create_if_missing: true });
        expect(edited.receipt).toMatchObject({ ok: true, heading: "## Log", createdHeading: false });
        expect(edited.note).toBe("## Log\n- one\n- new\n");
      });
    });

    describe("a heading with no title", () => {
      it.each(["#", "##", "#######", "## ", " ## ", " ##", "##\t", "##\u00a0", "####### #", "", "   "])(
        "refuses %j and leaves the note unchanged",
        async (heading) => {
          for (const note of ["## Log\n- one\n", "## Log\n- one\n\n##\n- two\n", "## Log\n- one\n\n## ##\n- two\n"]) {
            for (const mode of ["append", "prepend", "replace"]) {
              for (const args of [{}, { create_if_missing: true }, { level: 3 }, { level: 3, create_if_missing: true }]) {
                const refused = await edit(note, { heading, mode, ...args });
                expect(refused.receipt).toMatchObject({ ok: false, reason: "invalid_input" });
                expect(refused.note).toBe(note);
              }
            }
          }
        },
      );

      it.each(["## ##", " ## ##"])("still edits an existing ## ## heading with %j", async (heading) => {
        for (const args of [{}, { create_if_missing: true }]) {
          const edited = await edit("## Log\n- one\n\n## ##\n- two\n", { heading, ...args });
          expect(edited.receipt).toMatchObject({ ok: true, heading: "## ##", createdHeading: false });
          expect(edited.note).toBe("## Log\n- one\n\n## ##\n- two\n- new\n");
        }
      });

      it("refuses ## ## when the note has it twice", async () => {
        const note = "## ##\n- one\n\n## ##\n- two\n";
        const refused = await edit(note, { heading: "## ##", create_if_missing: true });
        expect(refused.receipt).toMatchObject({ ok: false, reason: "duplicate_heading", matchCount: 2 });
        expect(refused.note).toBe(note);
      });

      it.each(["## ##", "# #", "## ## #", "# # # #"])("never adds %j", async (heading) => {
        const note = "## Log\n- one\n";
        for (const mode of ["append", "prepend", "replace"]) {
          const missing = await edit(note, { heading, mode });
          expect(missing.receipt).toMatchObject({ ok: false, reason: "heading_not_found" });
          expect(missing.note).toBe(note);

          const refused = await edit(note, { heading, mode, create_if_missing: true });
          expect(refused.receipt).toMatchObject({ ok: false, reason: "invalid_input", path: NOTE });
          expect(refused.note).toBe(note);
        }
      });
    });

    describe("# marks without a space or tab after them", () => {
      it.each(["##Log", "##\u00a0Log", "#\u00a0Log", " ##Log", "#######Log", "####### Log"])(
        "refuses %j and leaves the note unchanged",
        async (heading) => {
          const note = "## Log\n- one\n";
          for (const mode of ["append", "prepend", "replace"]) {
            for (const args of [{}, { create_if_missing: true }, { level: 3 }, { level: 3, create_if_missing: true }]) {
              const refused = await edit(note, { heading, mode, ...args });
              expect(refused.receipt).toMatchObject({ ok: false, reason: "invalid_input" });
              if (refused.receipt.ok) throw new Error("expected a refusal");
              expect(refused.receipt.message).toMatch(/# marks need a space or tab after them/);
              expect(refused.note).toBe(note);
            }
          }
        },
      );

      it("still refuses ##Log when the note already has ## ##Log", async () => {
        const note = "## Log\n- one\n\n## ##Log\n- two\n";
        const refused = await edit(note, { heading: "##Log", create_if_missing: true });
        expect(refused.receipt).toMatchObject({ ok: false, reason: "invalid_input" });
        expect(refused.note).toBe(note);

        const edited = await edit(note, { heading: "## ##Log" });
        expect(edited.receipt).toMatchObject({ ok: true, heading: "## ##Log", createdHeading: false });
        expect(edited.note).toBe("## Log\n- one\n\n## ##Log\n- two\n- new\n");
      });
    });

    describe("a line separator in heading", () => {
      it.each(["## Log\u2028", "## Log\u2029", "### Fresh\u2028", "Log\u2028", "Log\u2028more"])(
        "refuses %j and leaves the note unchanged",
        async (heading) => {
          const note = "## Log\n- one\n";
          for (const mode of ["append", "prepend", "replace"]) {
            for (const args of [{}, { create_if_missing: true }, { level: 3 }, { level: 3, create_if_missing: true }]) {
              const refused = await edit(note, { heading, mode, ...args });
              expect(refused.receipt).toMatchObject({ ok: false, reason: "invalid_input" });
              expect(refused.note).toBe(note);
            }
          }
        },
      );
    });

    describe("titles that still name a heading", () => {
      it.each([
        ["#tag", "## #tag"],
        ["#1", "## #1"],
        ["C#", "## C#"],
      ])("reads %j as a plain title", async (heading, line) => {
        const note = "## Log\n- one\n";
        const missing = await edit(note, { heading });
        expect(missing.receipt).toMatchObject({ ok: false, reason: "heading_not_found" });
        expect(missing.note).toBe(note);

        const added = await edit(note, { heading, create_if_missing: true });
        expect(added.receipt).toMatchObject({ ok: true, heading: line, createdHeading: true });
        expect(added.note).toBe(`## Log\n- one\n${line}\n- new\n`);
      });

      it("still edits ## #tag with ## #tag", async () => {
        const edited = await edit("## Log\n- one\n\n## #tag\n- two\n", { heading: "## #tag" });
        expect(edited.receipt).toMatchObject({ ok: true, heading: "## #tag", createdHeading: false });
        expect(edited.note).toBe("## Log\n- one\n\n## #tag\n- two\n- new\n");
      });

      it.each(["## \u00a0Log", "## Log\u00a0"])("still edits ## Log with %j", async (heading) => {
        const edited = await edit("## Log\n- one\n", { heading });
        expect(edited.receipt).toMatchObject({ ok: true, heading: "## Log", createdHeading: false });
        expect(edited.note).toBe("## Log\n- one\n- new\n");
      });
    });
  });

  describe("a heading with no title ends a section", () => {
    const NOTE = "1-Projects/Example Project/Notes.md";
    const EXAMPLE = ["## Log", "- one", "", "##", "- two", "", "## Tasks", "- t", ""].join("\n");
    let file: string;
    let client: Awaited<ReturnType<typeof connectClient>>;
    beforeEach(async () => {
      vault = makeTmpVault();
      file = path.join(vault.path, NOTE);
      mkdirSync(path.dirname(file), { recursive: true });
      client = await connectClient(vault.path);
    });
    afterEach(() => client.close());

    const edit = async (note: string, args: Record<string, unknown>) => {
      writeFileSync(file, note);
      const res = await client.request("tools/call", {
        name: "edit_section",
        arguments: { path: NOTE, content: "- new", ...args },
      });
      const receipt = receiptOf(res);
      expect(res.result?.isError === true).toBe(!receipt.ok);
      return { receipt, note: readFileSync(file, "utf8") };
    };

    it("keeps the bare ## line on replace and appends above it, and leaves prepend unchanged", async () => {
      const replaced = await edit(EXAMPLE, { heading: "## Log", mode: "replace" });
      expect(replaced.receipt).toMatchObject({ ok: true, heading: "## Log", mode: "replace" });
      expect(replaced.note).toBe(["## Log", "- new", "##", "- two", "", "## Tasks", "- t", ""].join("\n"));

      const appended = await edit(EXAMPLE, { heading: "## Log", mode: "append" });
      expect(appended.receipt).toMatchObject({ ok: true, heading: "## Log", mode: "append" });
      expect(appended.note).toBe(["## Log", "- one", "- new", "", "##", "- two", "", "## Tasks", "- t", ""].join("\n"));

      const prepended = await edit(EXAMPLE, { heading: "## Log", mode: "prepend" });
      expect(prepended.receipt).toMatchObject({ ok: true, heading: "## Log", mode: "prepend" });
      expect(prepended.note).toBe(["## Log", "- new", "- one", "", "##", "- two", "", "## Tasks", "- t", ""].join("\n"));
    });

    it.each([
      "## ",
      "##\t",
      " ##",
      "  ##",
      "   ##",
      "#",
      "# ",
    ])("ends ## Log at %j", async (ending) => {
      const note = ["## Log", "- one", "", ending, "- two", "", "## Tasks", "- t", ""].join("\n");
      const replaced = await edit(note, { heading: "## Log", mode: "replace" });
      expect(replaced.receipt.ok).toBe(true);
      expect(replaced.note).toBe(["## Log", "- new", ending, "- two", "", "## Tasks", "- t", ""].join("\n"));

      const appended = await edit(note, { heading: "## Log", mode: "append" });
      expect(appended.receipt.ok).toBe(true);
      expect(appended.note).toBe(["## Log", "- one", "- new", "", ending, "- two", "", "## Tasks", "- t", ""].join("\n"));
    });

    it.each(["## ##", "## #", "# #"])("still ends ## Log at %j", async (ending) => {
      const note = ["## Log", "- one", "", ending, "- two", "", "## Tasks", "- t", ""].join("\n");
      const replaced = await edit(note, { heading: "## Log", mode: "replace" });
      expect(replaced.receipt.ok).toBe(true);
      expect(replaced.note).toBe(["## Log", "- new", ending, "- two", "", "## Tasks", "- t", ""].join("\n"));
    });

    it.each(["###", "### ##"])("keeps %j inside ## Log", async (inside) => {
      const note = ["## Log", "- one", "", inside, "- three", "", "## Tasks", "- t", ""].join("\n");
      const replaced = await edit(note, { heading: "## Log", mode: "replace" });
      expect(replaced.receipt.ok).toBe(true);
      expect(replaced.note).toBe(["## Log", "- new", "## Tasks", "- t", ""].join("\n"));

      const appended = await edit(note, { heading: "## Log", mode: "append" });
      expect(appended.receipt.ok).toBe(true);
      expect(appended.note).toBe(
        ["## Log", "- one", "", inside, "- three", "- new", "", "## Tasks", "- t", ""].join("\n"),
      );
    });

    it.each(["##", "###"])("ends ### Sub at %j", async (ending) => {
      const note = ["## Log", "### Sub", "- sub", "", ending, "- two", ""].join("\n");
      const replaced = await edit(note, { heading: "### Sub", mode: "replace" });
      expect(replaced.receipt).toMatchObject({ ok: true, heading: "### Sub" });
      expect(replaced.note).toBe(["## Log", "### Sub", "- new", ending, "- two", ""].join("\n"));

      const appended = await edit(note, { heading: "### Sub", mode: "append" });
      expect(appended.receipt.ok).toBe(true);
      expect(appended.note).toBe(["## Log", "### Sub", "- sub", "- new", "", ending, "- two", ""].join("\n"));
    });

    it("keeps #### inside ### Sub", async () => {
      const note = ["### Sub", "- sub", "", "####", "- nested", "", "## Next", "- n", ""].join("\n");
      const replaced = await edit(note, { heading: "### Sub", mode: "replace" });
      expect(replaced.receipt.ok).toBe(true);
      expect(replaced.note).toBe(["### Sub", "- new", "## Next", "- n", ""].join("\n"));
    });

    it.each(["\t##", "    ##", "#######"])("does not end ## Log at %j", async (line) => {
      const note = ["## Log", "- one", "", line, "- still", "", "## Tasks", "- t", ""].join("\n");
      const replaced = await edit(note, { heading: "## Log", mode: "replace" });
      expect(replaced.receipt.ok).toBe(true);
      expect(replaced.note).toBe(["## Log", "- new", "## Tasks", "- t", ""].join("\n"));
    });

    it("does not end a section at ## inside a fenced code block", async () => {
      const note = ["## Log", "- one", "```", "##", "```", "- two", "", "## Tasks", "- t", ""].join("\n");
      const replaced = await edit(note, { heading: "## Log", mode: "replace" });
      expect(replaced.receipt.ok).toBe(true);
      expect(replaced.note).toBe(["## Log", "- new", "## Tasks", "- t", ""].join("\n"));
    });

    it("does not end a section at ## in the frontmatter", async () => {
      const note = ["---", "##", "title: x", "---", "## Log", "- one", "", "## Tasks", "- t", ""].join("\n");
      const replaced = await edit(note, { heading: "## Log", mode: "replace" });
      expect(replaced.receipt.ok).toBe(true);
      expect(replaced.note).toBe(["---", "##", "title: x", "---", "## Log", "- new", "## Tasks", "- t", ""].join("\n"));
    });

    it("ends the section at ## in a CRLF note", async () => {
      const note = EXAMPLE.replaceAll("\n", "\r\n");
      const replaced = await edit(note, { heading: "## Log", mode: "replace" });
      expect(replaced.receipt.ok).toBe(true);
      expect(replaced.note).toBe(
        ["## Log", "- new", "##", "- two", "", "## Tasks", "- t", ""].join("\r\n"),
      );

      const appended = await edit(note, { heading: "## Log", mode: "append" });
      expect(appended.receipt.ok).toBe(true);
      expect(appended.note).toBe(
        ["## Log", "- one", "- new", "", "##", "- two", "", "## Tasks", "- t", ""].join("\r\n"),
      );
    });

    it("ends the section when ## is the last line with no line break", async () => {
      const note = ["## Log", "- one", "", "##"].join("\n");
      const replaced = await edit(note, { heading: "## Log", mode: "replace" });
      expect(replaced.receipt.ok).toBe(true);
      expect(replaced.note).toBe(["## Log", "- new", "##"].join("\n"));

      const appended = await edit(note, { heading: "## Log", mode: "append" });
      expect(appended.receipt.ok).toBe(true);
      expect(appended.note).toBe(["## Log", "- one", "- new", "", "##"].join("\n"));
    });

    it.each(["", "   ", "## "])("still refuses heading %j when the note has empty headings", async (heading) => {
      const note = ["## Log", "- one", "", "##", "- two", "", "#", "- three", ""].join("\n");
      for (const mode of ["append", "prepend", "replace"]) {
        const refused = await edit(note, { heading, mode });
        expect(refused.receipt).toMatchObject({ ok: false, reason: "invalid_input" });
        expect(refused.note).toBe(note);
      }
    });

    it("still edits an existing ## ## heading", async () => {
      const note = ["## Log", "- one", "", "## ##", "- two", ""].join("\n");
      const edited = await edit(note, { heading: "## ##", mode: "append" });
      expect(edited.receipt).toMatchObject({ ok: true, heading: "## ##", createdHeading: false });
      expect(edited.note).toBe(["## Log", "- one", "", "## ##", "- two", "- new", ""].join("\n"));
    });
  });

  it("refuses duplicate headings and ignores headings that appear only in fences or frontmatter", async () => {
    vault = makeTmpVault();
    const rel = "note.md";
    const duplicates = "## Log\n- a\n\n## Log\n- b\n";
    writeFileSync(path.join(vault.path, rel), duplicates);
    const { request, close } = await connectClient(vault.path);

    const dup = await request("tools/call", {
      name: "edit_section",
      arguments: {
        path: rel,
        heading: "## Log",
        mode: "append",
        content: "- c",
        create_if_missing: true,
      },
    });
    expect(dup.result?.isError).toBe(true);
    const dupReceipt = receiptOf(dup);
    expect(dupReceipt).toMatchObject({
      ok: false,
      reason: "duplicate_heading",
      matchCount: 2,
    });
    if (dupReceipt.ok) return;
    expect(dupReceipt.message).toMatch(/1/);
    expect(dupReceipt.message).toMatch(/4/);
    expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(duplicates);

    const fenced = "```\n## Log\n```\n";
    writeFileSync(path.join(vault.path, rel), fenced);
    const fenceMiss = await request("tools/call", {
      name: "edit_section",
      arguments: { path: rel, heading: "## Log", mode: "append", content: "- x" },
    });
    expect(receiptOf(fenceMiss)).toMatchObject({ ok: false, reason: "heading_not_found" });
    expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(fenced);

    const tilde = "~~~\n## Log\n~~~\n## Tasks\n- a\n";
    writeFileSync(path.join(vault.path, rel), tilde);
    const tildeMiss = await request("tools/call", {
      name: "edit_section",
      arguments: { path: rel, heading: "## Log", mode: "replace", content: "- x" },
    });
    expect(receiptOf(tildeMiss)).toMatchObject({ ok: false, reason: "heading_not_found" });

    const unclosed = "```\n## Log\n## Tasks\n";
    writeFileSync(path.join(vault.path, rel), unclosed);
    const unclosedMiss = await request("tools/call", {
      name: "edit_section",
      arguments: { path: rel, heading: "## Tasks", mode: "append", content: "- x" },
    });
    expect(receiptOf(unclosedMiss)).toMatchObject({ ok: false, reason: "heading_not_found" });

    const frontmatter = "---\n## Log\ntitle: x\n---\n## Tasks\n- a\n";
    writeFileSync(path.join(vault.path, rel), frontmatter);
    const yamlMiss = await request("tools/call", {
      name: "edit_section",
      arguments: { path: rel, heading: "## Log", mode: "append", content: "- x" },
    });
    expect(receiptOf(yamlMiss)).toMatchObject({ ok: false, reason: "heading_not_found" });
    expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(frontmatter);

    const bom = "\uFEFF## Log\n- started\n";
    writeFileSync(path.join(vault.path, rel), bom);
    const bomEdit = await request("tools/call", {
      name: "edit_section",
      arguments: {
        path: rel,
        heading: "## Log",
        mode: "append",
        content: "- next",
        create_if_missing: true,
      },
    });
    expect(receiptOf(bomEdit).ok).toBe(true);
    expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe("\uFEFF## Log\n- started\n- next\n");
    await close();
  });

  it("refuses a stale expected_version, leaves the file unchanged, and reports the current version", async () => {
    vault = makeTmpVault();
    const rel = "note.md";
    const original = "## Log\n- old\n";
    writeFileSync(path.join(vault.path, rel), original);
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/call", {
      name: "edit_section",
      arguments: {
        path: rel,
        heading: "## Log",
        mode: "append",
        content: "- new",
        expected_version: versionOf("other\n"),
      },
    });
    expect(res.result?.isError).toBe(true);
    expect(receiptOf(res)).toMatchObject({
      ok: false,
      reason: "version_conflict",
      version: versionOf(original),
      path: rel,
    });
    expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(original);
    await close();
  });

  it("leaves no temp file behind when the write fails", async () => {
    vault = makeTmpVault();
    const rel = "note.md";
    const original = "## Log\n- old\n";
    writeFileSync(path.join(vault.path, rel), original);
    chmodSync(vault.path, 0o555);
    const { request, close } = await connectClient(vault.path);
    try {
      const res = await request("tools/call", {
        name: "edit_section",
        arguments: { path: rel, heading: "## Log", mode: "append", content: "- new" },
      });
      expect(res.result?.isError).toBe(true);
      expect(receiptOf(res)).toMatchObject({ ok: false, reason: "write_failed" });
      expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(original);
      expect(readdirSync(vault.path).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    } finally {
      chmodSync(vault.path, 0o755);
      await close();
    }
  });

  it("refuses out-of-scope paths, reserved dirs, and missing notes", async () => {
    vault = makeTmpVault();
    const outside = mkdtempSync(path.join(tmpdir(), "edit-section-out-"));
    writeFileSync(path.join(outside, "secret.md"), "## Log\n");
    symlinkSync(path.join(outside, "secret.md"), path.join(vault.path, "escape.md"));
    mkdirSync(path.join(vault.path, ".obsidian"), { recursive: true });
    writeFileSync(path.join(vault.path, ".obsidian", "app.md"), "## Log\n");
    mkdirSync(path.join(vault.path, ".git"), { recursive: true });
    writeFileSync(path.join(vault.path, ".git", "note.md"), "## Log\n");
    const { request, close } = await connectClient(vault.path);

    const cases: { path: string; reason: string }[] = [
      { path: path.join(outside, "secret.md"), reason: "invalid_path" },
      { path: "../secret.md", reason: "invalid_path" },
      { path: "escape.md", reason: "invalid_path" },
      { path: ".obsidian/app.md", reason: "invalid_path" },
      { path: ".git/note.md", reason: "invalid_path" },
      { path: "missing.md", reason: "not_found" },
    ];
    for (const testCase of cases) {
      const res = await request("tools/call", {
        name: "edit_section",
        arguments: { path: testCase.path, heading: "## Log", mode: "append", content: "- x" },
      });
      expect(res.result?.isError).toBe(true);
      expect(receiptOf(res)).toMatchObject({ ok: false, reason: testCase.reason });
    }
    rmSync(outside, { recursive: true, force: true });
    await close();
  });

  it("refuses invalid heading inputs and a level that disagrees with ATX marks", async () => {
    vault = makeTmpVault();
    const rel = "note.md";
    const original = "## Log\n- old\n";
    writeFileSync(path.join(vault.path, rel), original);
    const { request, close } = await connectClient(vault.path);

    const cases = [
      { heading: "", mode: "append" as const },
      { heading: "Log\nMore", mode: "append" as const },
      { heading: "Log", level: 0, mode: "append" as const },
      { heading: "## Log", level: 1, mode: "append" as const },
    ];
    for (const testCase of cases) {
      const res = await request("tools/call", {
        name: "edit_section",
        arguments: { path: rel, content: "- x", ...testCase },
      });
      expect(res.result?.isError).toBe(true);
      expect(receiptOf(res)).toMatchObject({ ok: false, reason: "invalid_input" });
      expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(original);
    }
    await close();
  });

  it("keeps CRLF bytes outside the inserted lines", async () => {
    vault = makeTmpVault();
    const rel = "crlf.md";
    const original = "---\r\ntitle: Keep\r\n---\r\n## Log\r\n- old\r\n";
    writeFileSync(path.join(vault.path, rel), original);
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/call", {
      name: "edit_section",
      arguments: { path: rel, heading: "## Log", mode: "append", content: "- new" },
    });
    expect(receiptOf(res).ok).toBe(true);
    expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(
      "---\r\ntitle: Keep\r\n---\r\n## Log\r\n- old\r\n- new\r\n",
    );
    await close();
  });

  it("advertises a write tool with destructiveHint and outputSchema", async () => {
    vault = makeTmpVault();
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/list", {});
    const tool = (
      (res.result?.tools as {
        name: string;
        annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
        outputSchema?: unknown;
      }[]) ?? []
    ).find((item) => item.name === "edit_section");
    expect(tool?.annotations?.readOnlyHint).toBe(false);
    expect(tool?.annotations?.destructiveHint).toBe(true);
    expect(tool?.outputSchema).toBeDefined();
    await close();
  });
});
