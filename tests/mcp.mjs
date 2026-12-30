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
    headless ? [] : ["editor.get_selection", "editor.set_activity"]);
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

async function extrudeBox(client, square = false) {
  const scene = await client.tool("create_scene", { name: "MCP geometry" });
  const created = await client.tool("create_sketch", { plane: scene.construction.builtin.planes.xy });
  const sketch = { sceneId: scene.id, id: created.id };
  await client.tool("add_rectangle", { sketch, from: square ? [-20,-20] : [0, 0], to: square ? [20,20] : [10, 8] });
  const {reviewedSketch} = await client.tool("finish_sketch", { sketch });
  const { items: [profile] } = await client.tool("list_regions", { sketch });
  assert.ok(profile);
  const invalid = await client.invoke("extrude", { profile });
  assert.equal(invalid.isError, true);
  assert.match(invalid.structuredContent.message, /length/);
  const { newSolids: [body], reviewedInputs } = await client.tool("extrude", { profile, length: square ? 10 : 5 });
  return { sceneId: scene.id, body, reviewedInputs, reviewedSketch };
}

async function topFace(client, body) {
  const faces = (await client.tool("list_faces", {body})).items;
  let top;
  for (const face of faces) {
    if ((await client.tool("face.properties", face)).frame.normal[2] === 1) top = face;
  }
  assert.ok(top);
  return top;
}

async function checkBox(client) {
  const {sceneId, body, reviewedInputs} = await extrudeBox(client, true);
  assert.equal(reviewedInputs, undefined);
  const top = await topFace(client, body);
  const shell = await client.tool("solid.shell", {body,faces:[top],thickness:2,internalFillet:2});
  assert.equal(shell.reviewedInputs, undefined);
  const {volume} = await client.tool("get_body_properties", {body});
  assert.ok(Math.abs(volume.value - 5777.722755835206) < 1e-6);
  assert.equal((await client.tool("list_faces", {body})).items.length, 23);
  assert.deepEqual((await client.tool("list_timeline", {sceneId})).items.map(item => item.type), ["sketch", "extrude", "shell"]);
}

test("headless MCP drives and restores an assembly without altering its solids", async t => {
  const client = await connect(t, true);
  const {sceneId, body} = await extrudeBox(client);
  const part = await client.tool("scene.parts.apply", {sceneId,
    action:{type:"create", name:"Slide", parent:null, objects:[body.id]}});
  const geometry={type:"datum",datum:"frame"};
  const joint=await client.tool("assembly.joint", {sceneId,type:"slider",a:{path:[part.id],geometry},b:{geometry}});
  await client.tool("assembly.drive",{sceneId,joint:joint.id,axis:"z",distance:7});
  const directory=await mkdtemp(join(tmpdir(),"pamatcad-mcp-slide-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const path=join(directory,"slider.pamatcad");
  await client.tool("save_document",{sceneId,path});
  const opened=await client.tool("open_document",{path});
  const current=await client.tool("assembly.inspect",{sceneId:opened.scene.id});
  assert.equal(current.freedoms,1);
  assert.equal(current.coordinates[joint.id].z,7);
  const properties=await client.tool("get_body_properties",{body:{...body,sceneId:opened.scene.id}});
  assert.ok(Math.abs(properties.volume.value-400)<1e-8);
  await client.disconnect();
});

test("headless MCP builds the rounded box", async t => {
  await checkBox(await connect(t, true));
});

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
  timeout: 90000,
  skip: process.env.PAMATCAD_TEST_MCP_EDITOR !== "1",
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), "pamatcad-mcp-"));
  const report = join(directory, "report.json");
  t.after(async () => {
    const detail = await readFile(report, "utf8").catch(() => "");
    if (detail.startsWith("MCP")) t.diagnostic(detail);
    await rm(directory, { recursive: true, force: true });
  });
  const client = await connect(t, false, {
    PAMATCAD_MCP_DIR: directory,
    PAMATCAD_EDITOR_TEST_REPORT: report,
  });
  assert.deepEqual(await readdir(directory), []);
  assert.ok((await client.tool("list_scenes")).items.some(scene => scene.name === "Untitled 1"));
  for (const mode of ["Interactive", "Autonomous", "Step by step"]) {
    await client.tool("editor.set_activity", {text:mode});
    await t.waitFor(async () => assert.equal((await client.tool("editor.get_selection")).selection[0]?.kind, "plane", mode), {timeout: 15000});
    await checkBox(client);
  }
  await client.tool("editor.set_activity", {text:"Start review"});
  await t.waitFor(async () => assert.equal((await client.tool("editor.get_selection")).selection[0]?.kind, "plane"));
  const {sceneId, body, reviewedInputs, reviewedSketch} = await extrudeBox(client, true);
  assert.ok(reviewedSketch.entities.length > 0);
  assert.equal(parseFloat(reviewedInputs.parameters.length1), 15);
  assert.ok(Math.abs((await client.tool("get_body_properties", {body})).volume.value - 24000) < 1e-8);
  const top = await topFace(client, body);
  const shell = await client.invoke("solid.shell", {body,faces:[top],thickness:2,internalFillet:2});
  assert.equal(shell.isError, true);
  assert.match(shell.structuredContent.message, /rejected this step/);
  assert.ok(Math.abs((await client.tool("get_body_properties", {body})).volume.value - 24000) < 1e-8);
  const plane = (await client.tool("scene.construction.list",{sceneId})).builtin.planes.xy;
  const sketch = {sceneId, id:(await client.tool("create_sketch", {plane})).id};
  await client.tool("add_circle", {sketch, center:[0,0], diameter:4});
  assert.match((await client.invoke("finish_sketch",{sketch})).structuredContent.message, /rejected this step/);
  assert.equal((await client.tool("scene.history.status", {sceneId})).activeSketch, null);
  assert.equal((await client.tool("list_timeline",{sceneId})).items.length,2);
  await client.tool("editor.set_activity", {text:"Pick a face"});
  await t.waitFor(async () => {
    const picked = await client.tool("editor.get_selection");
    assert.equal(picked.sceneId, sceneId);
    assert.equal(picked.selection[0]?.kind, "face");
    assert.ok(picked.selection[0].ref.faceKey);
  });
  await client.tool("undo", {sceneId});
  await client.tool("redo", {sceneId});
  await client.tool("editor.set_activity", {text:"Resume review"});
  await t.waitFor(async () => assert.equal((await client.tool("editor.get_selection")).selection[0]?.kind, "plane"));
  const rejected = await client.invoke("undo", {sceneId});
  assert.equal(rejected.isError, true);
  assert.match(rejected.structuredContent.message, /rejected this step/);
  assert.ok(Math.abs((await client.tool("get_body_properties", {body})).volume.value - 24000) < 1e-8);
  const next = await client.tool("create_scene", {name:"After rejection"});
  assert.notEqual(next.id, sceneId);
  assert.match((await client.invoke("solid.shell", {body,faces:[top],thickness:2})).structuredContent.message,/stopped/);
  assert.match((await client.invoke("undo", {sceneId})).structuredContent.message,/stopped/);
  assert.equal((await client.tool("list_timeline",{sceneId})).items.length,2);
  await client.disconnect();
  for (let i=0;i<100 && !(await readdir(directory)).includes("report.json");i++) await new Promise(resolve => setTimeout(resolve,50));
  assert.deepEqual(JSON.parse(await readFile(report, "utf8")), { mcpEditor: true, entries: 2 });
});
