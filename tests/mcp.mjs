import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";

async function connect(t, headless, desktopEnv = {}) {
  const command = process.env.PAMATCAD_TEST_CLI ?? resolve("target/debug/pamatcad");
  const env = headless ? process.env : { ...process.env, PAMATCAD_EDITOR_TEST: "mcp", ...desktopEnv };
  const detached = process.platform !== "win32";
  const child = spawn(command, headless ? ["mcp", "--headless"] : ["mcp"], { env, detached });
  const closed = once(child, "close").then(([code]) => code);
  let diagnostics = "";
  child.stderr.setEncoding("utf8").on("data", data => { diagnostics += data; });
  child.stdin.on("error", () => {});
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(() => {
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      try { process.kill(detached ? -child.pid : child.pid); }
      catch (error) { if (error.code !== "ESRCH") throw error; }
    }
  });
  let serial = 0;
  const send = request => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...request }) + "\n");
  const request = async (method, params) => {
    const id = ++serial;
    send({ id, method, params });
    const { value, done } = await lines.next();
    assert.ok(!done, `Server closed during ${method}\n${diagnostics}`);
    const response = JSON.parse(value);
    assert.equal(response.jsonrpc, "2.0");
    assert.equal(response.id, id);
    assert.ok(!response.error, JSON.stringify(response.error));
    return response.result;
  };
  const init = await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "pamatcad-test", version: "1.0" },
  });
  assert.equal(init.protocolVersion, "2025-11-25");
  assert.equal(init.serverInfo.name, "pamatcad");
  assert.ok(init.capabilities.tools);
  send({ method: "notifications/initialized" });
  assert.deepEqual(await request("ping"), {});
  const { tools } = await request("tools/list");
  assert.deepEqual(tools.filter(tool => tool.name.startsWith("editor.")).map(tool => tool.name),
    headless ? [] : ["editor.get_selection", "editor.set_activity", "editor.get_messages", "editor.wait_for_input"]);
  assert.ok(tools.some(tool => tool.name === "extrude" && tool.inputSchema.required.includes("length")));

  return {
    invoke: (name, args) => request("tools/call", { name, arguments: args }),
    async tool(name, args) {
      const result = await this.invoke(name, args);
      assert.ok(!result.isError, `${name}: ${JSON.stringify(result.structuredContent)}`);
      assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
      return result.structuredContent;
    },
    async expectExit() {
      assert.equal(await closed, 0, diagnostics);
      return diagnostics;
    },
    async expectFailure() {
      assert.equal(await closed, 1, diagnostics);
    },
    async disconnect() {
      child.stdin.end();
      await this.expectExit();
    },
  };
}

async function extrudeBox(client, review = false) {
  const scene = await client.tool("create_scene", { name: "MCP geometry" });
  if (review) {
    await client.tool("editor.set_activity", {text:"Start review"});
    assert.equal((await client.tool("editor.wait_for_input")).messages[0].text, "Ready");
  }
  const created = await client.tool("create_sketch", { plane: scene.construction.builtin.planes.xy });
  const sketch = { sceneId: scene.id, id: created.id };
  await client.tool("add_rectangle", { sketch, from: [0, 0], to: [10, 8] });
  await client.tool("finish_sketch", { sketch });
  const { items: [profile] } = await client.tool("list_regions", { sketch });
  assert.ok(profile);
  const invalid = await client.invoke("extrude", { profile });
  assert.equal(invalid.isError, true);
  assert.match(invalid.structuredContent.message, /length/);
  const { newSolids: [body] } = await client.tool("extrude", { profile, length: 5 });
  return { sceneId: scene.id, body };
}

test("headless MCP creates geometry, preserves history, and round-trips a document", { timeout: 30000 }, async t => {
  const client = await connect(t, true);
  assert.deepEqual(await client.tool("list_scenes"), { items: [] });
  const { sceneId, body } = await extrudeBox(client);
  const properties = await client.tool("get_body_properties", { body });
  assert.ok(Math.abs(properties.volume.value - 400) < 1e-8);
  assert.equal((await client.tool("list_faces", { body })).items.length, 6);
  assert.equal((await client.tool("list_timeline", { sceneId })).items.length, 2);
  await client.tool("undo", { sceneId });
  assert.deepEqual(await client.tool("list_bodies", { sceneId }), { items: [] });
  await client.tool("redo", { sceneId });
  assert.equal((await client.tool("list_bodies", { sceneId })).items.length, 1);

  const directory = await mkdtemp(join(tmpdir(), "pamatcad-mcp-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "box.pamatcad");
  const saved = await client.tool("save_document", { sceneId, path });
  const original = await readFile(path);
  assert.equal(saved.bytes, original.length);
  assert.equal((await client.invoke("save_document", { sceneId, path })).isError, true);
  assert.deepEqual(await readFile(path), original);
  const opened = await client.tool("open_document", { path });
  const { items: [reopenedBody] } = await client.tool("list_bodies", { sceneId: opened.scene.id });
  const reopened = await client.tool("get_body_properties", { body: reopenedBody });
  assert.ok(Math.abs(reopened.volume.value - 400) < 1e-8);
  await client.disconnect();
});

test("desktop MCP discovery and invalid calls do not start the editor", { timeout: 10000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "pamatcad-mcp-lazy-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const client = await connect(t, false, {
    PAMATCAD_MCP_DIR: directory,
    PAMATCAD_EDITOR_BIN: join(directory, "missing-editor"),
  });
  await assert.rejects(client.invoke("unknown_tool", {}), /Unknown tool/);
  const invalidAlias = await client.invoke("extrude", {});
  assert.equal(invalidAlias.isError, true);
  assert.match(invalidAlias.structuredContent.message, /Missing argument/);
  const invalidCommand = await client.invoke("solid.extrude", {});
  assert.equal(invalidCommand.isError, true);
  assert.match(invalidCommand.structuredContent.message, /missing field/);
  assert.deepEqual(await readdir(directory), []);
  await assert.rejects(client.invoke("list_scenes", {}), /Server closed during tools\/call/);
  await client.expectFailure();
});

test("desktop MCP drives the editor's shared document and timeline", {
  timeout: 40000,
  skip: process.env.PAMATCAD_TEST_MCP_EDITOR !== "1",
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), "pamatcad-mcp-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const report = join(directory, "report.json");
  const client = await connect(t, false, {
    PAMATCAD_MCP_DIR: directory,
    PAMATCAD_EDITOR_TEST_REPORT: report,
  });
  assert.deepEqual(await readdir(directory), []);
  assert.ok((await client.tool("list_scenes")).items.some(scene => scene.name === "Untitled 1"));
  const {sceneId, body} = await extrudeBox(client, true);
  assert.ok(Math.abs((await client.tool("get_body_properties", {body})).volume.value - 400) < 1e-8);
  await client.tool("editor.set_activity", {text:"Pick a face"});
  const [message] = (await client.tool("editor.wait_for_input")).messages;
  assert.equal(message.text, "Two M5 attachments, 12 mm deep");
  assert.equal(message.sceneId, sceneId);
  assert.equal(message.selection[0].kind, "face");
  assert.ok(message.selection[0].ref.faceKey);
  assert.deepEqual((await client.tool("editor.get_selection")).selection, message.selection);
  await client.tool("editor.set_activity", {text:"Run automatically"});
  assert.equal((await client.tool("editor.wait_for_input")).messages[0].text, "Go");
  await client.tool("undo", {sceneId});
  await client.tool("redo", {sceneId});
  await client.tool("editor.set_activity", {text:"Resume review"});
  assert.equal((await client.tool("editor.wait_for_input")).messages[0].text, "Review");
  const adjusted = await client.invoke("undo", {sceneId});
  assert.equal(adjusted.isError,true);
  assert.equal(adjusted.structuredContent.messages[0].text,"Keep the extrusion");
  assert.match((await client.invoke("undo", {sceneId})).structuredContent.message,/stopped/);
  assert.match((await client.invoke("undo", {sceneId})).structuredContent.message,/stopped/);
  assert.equal((await client.tool("list_timeline",{sceneId})).items.length,2);
  await client.disconnect();
  for (let i=0;i<100 && !(await readdir(directory)).includes("report.json");i++) await new Promise(resolve => setTimeout(resolve,50));
  assert.deepEqual(JSON.parse(await readFile(report, "utf8")), { mcpEditor: true, entries: 2 });
});
