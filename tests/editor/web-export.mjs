import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { unzipSync } from "fflate";

export async function testWebExport(browser, url) {
  const page = await browser.newPage({ viewport: {width: 1280, height: 840} });
  const dir = await mkdtemp("build/web/published-");
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const download = async button => {
    const [file] = await Promise.all([page.waitForEvent("download"), button.click()]);
    return readFile(await file.path());
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    const dialog = page.locator("#publish");
    const customization = dialog.locator("summary", {hasText:"Customization"});
    await page.locator('[aria-controls="tools-menu-items"]').click();
    await page.locator("#menu-export-web").click();
    await customization.waitFor();
    const target = dialog.getByLabel("Export for");
    assert.equal(await target.inputValue(), "hosting");
    assert.match(await dialog.locator("#publish-hint").innerText(), /web server/);
    assert.ok(await dialog.getByText("Allowed branches").isHidden());
    assert.ok(await dialog.getByLabel("Default branch").isHidden());
    assert.ok(await dialog.locator("#custom-files").isHidden());
    if (process.env.PAMATCAD_SCREENSHOT) await page.screenshot({path:process.env.PAMATCAD_SCREENSHOT + "-single.png"});
    await page.locator("#cancel-publish").click();
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    const js = page.locator("#js");
    await js.fill(`
      await scene.parameters.add({name:"height", unit:"mm", formula:10});
      await scene.parameters.add({name:"factor", unit:"scalar", formula:1});
      await scene.parameters.add({name:"length", unit:"mm", formula:"height * factor"});
      const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle",{from:[0,0],to:[10,10]});
      await s.complete();
      const f = await core.solid.extrude(await s.regions.only(),{length1:"length"});
      await scene.timeline.branches.create({after:f.id,name:"Pair"});
      const t = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await t.primitives.add("rectangle",{from:[20,0],to:[30,10]});
      await t.complete();
      await core.solid.extrude(await t.regions.only(),{length1:5,mode:"newBody"});
      await scene.timeline.branches.activate("main");
      return "Web fixture ready";
    `);
    await js.press("Enter");
    await page.locator("#console-output").getByText("Web fixture ready").waitFor();
    await page.locator('[aria-controls="tools-menu-items"]').click();
    await page.locator("#menu-export-web").click();
    await dialog.locator('[name="title"]').fill("Plate");
    await dialog.locator("textarea").fill("Test <model>");
    const rows = dialog.locator(".feature-row");
    assert.equal(await rows.count(), 2);
    const height = rows.filter({hasText: "height"});
    const factor = rows.filter({hasText: "factor"});
    await height.getByRole("checkbox").check();
    await height.getByLabel("Default").fill("12");
    await factor.getByRole("checkbox").check();
    await factor.locator("select").selectOption("list");
    await factor.locator(".choices input").fill("1, 2");
    await dialog.locator("#allowed label").filter({hasText: "Pair"}).getByRole("checkbox").check();
    assert.ok(await dialog.getByLabel("Default branch").isVisible());
    await dialog.locator('[name="document"]').check();
    await customization.click();
    const htmlRow = dialog.getByRole("group", {name:"HTML template"});
    const cssRow = dialog.getByRole("group", {name:"Stylesheet"});
    const mode = dialog.getByLabel("CSS mode");
    const [templateBytes] = await Promise.all([
      download(htmlRow.getByText("Download default")),
      page.waitForRequest(/\/viewer-[0-9a-f]{16}\.zip$/),
    ]);
    const template = templateBytes.toString();
    const generator = "PamatCAD Web Export v" + (await readFile("VERSION", "utf8")).trim();
    const metadata = `<meta name="generator" content="${generator}">`;
    assert.ok(template.includes(metadata));
    const stylesheet = (await download(cssRow.getByText("Download default"))).toString();
    assert.match(template, /src="\.\/viewer\.js"/);
    assert.match(template, /href="\.\/viewer\.css"/);
    assert.doesNotMatch(template, /<style\b/);
    const html = template.replace("<aside>", '<aside data-brand="Pārbaude">');
    const css = ":root { --primary: #285447; }\r\n#document[hidden] { display: block !important; }\r\n";
    for (const [row, name, mimeType, contents] of [[htmlRow,"page.html","text/html",html], [cssRow,"brand.css","text/css",css]]) {
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), row.getByText("Choose file…").click()]);
      await chooser.setFiles({ name, mimeType, buffer:Buffer.from(contents) });
      await row.getByText(name).waitFor();
    }
    assert.equal(await mode.inputValue(), "append");
    const json = await download(page.locator("#save-config"));
    const config = JSON.parse(json);
    assert.equal(config.html, html);
    assert.equal(config.css, css);
    assert.equal(config.cssMode, "append");
    await htmlRow.getByText("Clear").click();
    await cssRow.getByText("Clear").click();
    assert.ok(await mode.isDisabled());
    assert.equal(config.parameters.length, 2);
    assert.equal(config.branches.allowed.length, 2);
    await dialog.locator('[name="title"]').fill("Changed");
    const [picker] = await Promise.all([page.waitForEvent("filechooser"), page.locator("#load-config").click()]);
    await picker.setFiles({ name: "test.json", mimeType: "application/json", buffer: json });
    await page.waitForFunction(() => document.querySelector('#publish [name="title"]').value === "Plate");
    if (process.env.PAMATCAD_SCREENSHOT) await page.screenshot({path:process.env.PAMATCAD_SCREENSHOT + "-dialog.png"});
    const files = unzipSync(await download(dialog.locator("button[type=submit]")));
    assert.deepEqual(JSON.parse(Buffer.from(files["config.json"])), config);
    assert.equal(Buffer.from(files["index.html"]).toString(), html);
    assert.equal(Buffer.from(files["viewer.css"]).toString(), stylesheet + "\n" + css);
    const hashes = JSON.parse(Buffer.from(files["runtime.json"])).sha256;
    assert.ok(!files["assets/standalone.html"] && !hashes["assets/standalone.html"]);
    for (const name of ["index.html", "viewer.css", "viewer.js", "wasm/pamatcad.mjs", "wasm/pamatcad.wasm"]) {
      assert.equal(hashes[name], createHash("sha256").update(files[name]).digest("hex"));
    }
    const openDialog = async () => {
      await page.locator('[aria-controls="tools-menu-items"]').click();
      await page.locator("#menu-export-web").click();
      assert.equal(await dialog.locator('[name="title"]').inputValue(), "Plate");
      assert.equal(await height.getByLabel("Default").inputValue(), "12");
      assert.equal(await factor.locator(".choices input").inputValue(), "1, 2");
      assert.ok(await dialog.locator("#custom-files").isHidden());
      await customization.click();
      assert.ok(await htmlRow.getByText("Clear").isEnabled());
      assert.ok(await cssRow.getByText("Clear").isEnabled());
      assert.equal(await mode.inputValue(), "append");
    };
    await openDialog();
    await dialog.locator('[name="title"]').fill("Cancelled edit");
    await cssRow.getByText("Clear").click();
    await page.locator("#cancel-publish").click();
    await openDialog();
    await target.selectOption("standalone");
    assert.match(await dialog.locator("#publish-hint").innerText(), /offline/);
    assert.deepEqual(JSON.parse(await download(page.locator("#save-config"))), config);
    await writeFile(join(dir, "editor.html"), await download(dialog.locator("button[type=submit]")));
    await openDialog();
    assert.equal(await target.inputValue(), "standalone");
    await page.locator("#cancel-publish").click();
    const model = join(dir, "part.pamatcad"), settings = join(dir, "config.json");
    const original = JSON.parse(Buffer.from(unzipSync(files["model.pamatcad"])["document.json"]));
    const parameter = (doc, name) => Object.values(doc.parameters).find(p => p.name === name);
    assert.equal(parameter(original,"height").computed.value, 10);
    await writeFile(model, files["model.pamatcad"]);
    await writeFile(settings, json);
    const tabs = await page.locator('#document-tabs [role="tab"]').count();
    await page.locator('[aria-controls="file-menu-items"]').click();
    const [chooser] = await Promise.all([page.waitForEvent("filechooser", {timeout:8000}), page.locator("#menu-upload").click()]);
    await chooser.setFiles(model);
    await page.waitForFunction(count => document.querySelectorAll('#document-tabs [role="tab"]').length > count &&
      !document.querySelector("#menu-export-web").disabled, tabs);
    await openDialog();
    assert.equal(await target.inputValue(), "hosting");
    await mode.selectOption("replace");
    await htmlRow.getByText("Clear").click();
    await dialog.locator('[name="document"]').uncheck();
    await customization.click();
    const replaced = unzipSync(await download(dialog.locator("button[type=submit]")));
    assert.equal(JSON.parse(Buffer.from(replaced["config.json"])).downloads.document, false);
    assert.equal(Buffer.from(replaced["index.html"]).toString(), template);
    assert.equal(Buffer.from(replaced["viewer.css"]).toString(), css);
    const cli = process.platform === "win32" ? "target/debug/pamatcad.exe" : "target/debug/pamatcad";
    const publish = (path, ...args) => execFileSync(cli, ["export-web", model, "--config", settings, "--output", join(dir, path), ...args], {stdio:"pipe"});
    publish("site");
    publish("site.zip");
    publish("cli.html", "--single-file");
    assert.throws(() => publish("cli.html", "--single-file"));
    const fromCli = unzipSync(await readFile(join(dir, "site.zip")));
    for (const [file, bytes] of Object.entries(files)) {
      assert.ok((await readFile(join(dir, "site", file))).equals(fromCli[file]), file);
      if (file !== "preview.bin") assert.ok(Buffer.from(bytes).equals(fromCli[file]), file);
    }
    const previewHeights = data => {
      const bytes = Buffer.from(data);
      const size = bytes.readUInt32LE(bytes.length - 4);
      const {bodies} = JSON.parse(bytes.subarray(-4-size, -4));
      let offset = 0;
      return bodies.map(({lengths}) => {
        const points = new Float32Array(bytes.buffer, bytes.byteOffset + offset, lengths[0]);
        offset += lengths.reduce((a,b) => a+b) * 4;
        return Math.max(...points.filter((_,i) => i%3 === 2));
      }).sort((a,b) => a-b);
    };
    for (const archive of [files, fromCli]) assert.deepEqual(previewHeights(archive["preview.bin"]), [12]);
    assert.throws(() => publish("site"));
    const override = "<!doctype html>\r\n<title>Custom ✓</title>";
    await writeFile(join(dir,"page.html"), override);
    await writeFile(join(dir,"theme.css"), "body{}");
    // The .html suffix alone still produces a directory.
    publish("override.html", "--html", join(dir,"page.html"), "--css", join(dir,"theme.css"), "--css-mode", "replace");
    assert.equal(await readFile(join(dir,"override.html/index.html"),"utf8"), override);
    assert.equal(await readFile(join(dir,"override.html/viewer.css"),"utf8"), "body{}");
    const overrides = JSON.parse(await readFile(join(dir,"override.html/config.json")));
    assert.deepEqual(overrides, {...config, html:override, css:"body{}", cssMode:"replace"});
    assert.throws(() => publish("invalid", "--css-mode", "invalid"), /invalid value/);
    for (const invalid of [{cssMode:"bad"}, {css:undefined}, {html:123}, {css:null}]) {
      await writeFile(settings, JSON.stringify({...config, ...invalid}));
      assert.throws(() => publish("invalid"));
    }
    const range = config.parameters.find(p => p.min !== undefined);
    for (const invalid of [{...range, id:"missing"}, {...range, id:parameter(original,"length").id},
      {...range, default:range.max + 1}, {...range, values:[12]}]) {
      await writeFile(settings, JSON.stringify({...config, parameters:[invalid]}));
      assert.throws(() => publish("invalid"), /parameter/i);
    }
    const site = url + "/" + basename(dir) + "/site/index.html";
    const unsupported = await browser.newPage();
    try {
      await unsupported.addInitScript(() => Object.defineProperty(window, "Worker", {value: undefined}));
      for (const address of [site, pathToFileURL(join(dir,"editor.html")).href]) {
        await unsupported.goto(address);
        const alert = unsupported.locator("#browser-unsupported");
        assert.ok(await alert.isVisible());
        assert.match(await alert.innerText(), /Web Workers/);
        assert.ok(await alert.getByRole("button", {name:"Try again"}).isVisible());
        assert.equal(await unsupported.locator("#model-canvas").count(), 0);
        assert.equal(await unsupported.evaluate(() => !!window.pamatcadAssets), false);
      }
    } finally {
      await unsupported.close();
    }
    const ready = () => page.waitForFunction(() => document.querySelector("#controls")?.disabled === false);
    const cached = () => page.evaluate(() => new Promise((resolve,reject) => {
      const db = indexedDB.open("pamatcad-viewer");
      db.onsuccess = () => {
        const key = location.protocol === "file:" ? location.pathname : new URL(".",location.href).pathname;
        const read = db.result.transaction("publications").objectStore("publications").get(key);
        read.onsuccess = async () => {
          db.result.close();
          const item = read.result;
          resolve(item ? {...item,preview:Array.from(new Uint8Array(await item.preview.arrayBuffer()))} : null);
        };
        read.onerror = () => reject(read.error);
      };
    }));
    const bodies = page.locator(".body-row");
    const input = page.locator("#inputs input");
    const external = [];
    const track = r => {
      if (!r.isNavigationRequest() && /^(https?|file):/.test(r.url())) external.push(r.url());
    };
    await page.context().setOffline(true);
    page.on("request", track);
    for (const file of ["editor.html", "cli.html"]) {
      assert.ok((await readFile(join(dir, file), "utf8")).includes(metadata));
      await page.goto(pathToFileURL(join(dir, file)).href);
      await ready();
      assert.equal(await page.locator('meta[name="generator"]').getAttribute("content"), generator);
      assert.equal(await page.locator("#viewer-credit").innerText(), "Created with " + generator);
      assert.equal(await page.getByRole("link", {name:"PamatCAD", exact:true}).getAttribute("href"), "https://pamatcad.com/");
      assert.ok(await page.locator("#branch, #inputs select").evaluateAll(fields => fields.length === 2 &&
        fields.every(field => getComputedStyle(field).backgroundImage !== "none")), "Offline viewer dropdowns include their chevrons");
      assert.equal(await input.inputValue(), "12");
      assert.equal(await cached(), null);
      assert.equal(await page.locator("aside").getAttribute("data-brand"), "Pārbaude");
      assert.equal(await page.locator("#configuration .primary").evaluate(b => getComputedStyle(b).backgroundColor), "rgb(40, 84, 71)");
      await input.fill("15");
      await page.locator("#inputs select").selectOption("2");
      await page.locator("#branch").selectOption({label:"Pair"});
      await page.getByText("Update", {exact:true}).click();
      await ready();
      assert.equal(await bodies.count(), 2);
      assert.deepEqual(previewHeights((await cached()).preview), [5,30]);
      await bodies.first().getByRole("button",{name:"Export Solid…"}).click();
      assert.match((await download(page.locator("#apply"))).toString(), /ISO-10303-21/);
      const doc = unzipSync(await download(page.locator("#document")));
      assert.equal(parameter(JSON.parse(Buffer.from(doc["document.json"])), "length").computed.value, 30);
    }
    await page.reload();
    await ready();
    assert.equal(await input.inputValue(), "15");
    await page.locator("#reset").click();
    await ready();
    assert.equal(await input.inputValue(), "12");
    assert.equal(await cached(), null);
    page.off("request", track);
    assert.deepEqual(external, []);
    await page.context().setOffline(false);
    let previewRequests = 0;
    page.on("request", r => { if (r.url().includes("/preview.bin")) previewRequests++; });
    async function beforeWasm(check) {
      const gate = Promise.withResolvers();
      const worker = "**/wasm/pamatcad.mjs";
      await page.route(worker, async route => { await gate.promise; await route.continue(); });
      try {
        await page.goto(site);
        await page.locator(".body-row").first().waitFor({timeout:8000});
        assert.ok(await page.locator("#controls").evaluate(control => control.disabled));
        await check();
      } finally {
        gate.resolve();
        await page.unrouteAll({behavior:"wait"});
      }
      await ready();
    }
    await beforeWasm(async () => {
      assert.equal(await page.locator("#inputs input").inputValue(), "12");
      assert.equal(previewRequests, 1);
      const home = page.getByRole("button",{name:"Fit isometric view"});
      assert.ok(await home.isVisible());
      if (process.env.PAMATCAD_SCREENSHOT) await page.screenshot({path:process.env.PAMATCAD_SCREENSHOT + "-early.png"});
    });
    assert.equal(await page.locator("#description").textContent(), "Test <model>");
    assert.equal(await page.locator("aside").getAttribute("data-brand"), "Pārbaude");
    assert.equal(await page.locator("#configuration .primary").evaluate(b => getComputedStyle(b).backgroundColor), "rgb(40, 84, 71)");
    assert.equal(await bodies.count(), 1);
    assert.equal(await input.inputValue(), "12");
    await input.fill("15");
    await page.locator("#inputs select").selectOption("2");
    await page.locator("#branch").selectOption({label:"Pair"});
    await page.getByText("Update", {exact:true}).click();
    await ready();
    assert.equal(await bodies.count(), 2);
    if (process.env.PAMATCAD_SCREENSHOT) await page.screenshot({path:process.env.PAMATCAD_SCREENSHOT});
    const heights = [];
    for (const body of await bodies.all()) {
      await body.getByRole("button",{name:"Export Mesh…"}).click();
      await page.locator("#export-format").selectOption("obj");
      const obj = (await download(page.locator("#apply"))).toString();
      assert.equal([...obj.matchAll(/^o /gm)].length, 1);
      heights.push(Math.max(...Array.from(obj.matchAll(/^v \S+ \S+ (\S+)/gm), m => Number(m[1]))));
    }
    assert.deepEqual(heights.sort((a,b) => a-b), [5,30]);
    await bodies.last().getByRole("button",{name:/^Hide /}).click();
    await page.locator("#all").getByRole("button",{name:"Export Mesh…"}).click();
    await page.locator("#export-scope").selectOption("visible");
    assert.equal([...(await download(page.locator("#apply"))).toString().matchAll(/^o /gm)].length, 1);
    await page.locator("#all").getByRole("button",{name:"Export Solid…"}).click();
    const schema = await page.locator("#export-step").boundingBox();
    const actions = await page.locator("#tool-panel .actions").boundingBox();
    assert.ok(actions.y - schema.y - schema.height >= 12);
    if (process.env.PAMATCAD_SCREENSHOT) await page.screenshot({path:process.env.PAMATCAD_SCREENSHOT + "-export.png"});
    assert.match((await download(page.locator("#apply"))).toString(), /ISO-10303-21/);
    const saved = unzipSync(await download(page.locator("#document")));
    const configured = JSON.parse(Buffer.from(saved["document.json"]));
    assert.equal(parameter(configured,"height").computed.value, 15);
    assert.equal(parameter(configured,"length").computed.value, 30);
    assert.equal(configured.branches[configured.activeBranch].name, "Pair");
    await input.fill("0");
    await page.getByText("Update",{exact:true}).click();
    await ready();
    assert.match(await page.locator("#status").textContent(), /last valid model/);
    assert.equal(await bodies.count(), 2);
    const state = await cached();
    assert.deepEqual(state.parameters, [15,2]);
    assert.equal(state.hidden.length, 1);
    assert.deepEqual(previewHeights(state.preview), [5,30]);
    const canvas = await page.locator("#model-canvas").boundingBox();
    await page.mouse.click(canvas.x + canvas.width - 60, canvas.y + 40);
    // Let the debounced camera save complete after clicking the cube's top face.
    for (let i = 0; i < 40; i++) {
      if ((await cached()).camera.position[2] !== state.camera.position[2]) break;
      await page.waitForTimeout(50);
    }
    const rotated = await cached();
    assert.notDeepEqual(rotated.camera.position, state.camera.position);
    await beforeWasm(async () => {
      assert.equal(previewRequests, 1, "Local preview avoids fetching the default");
      assert.equal(await input.inputValue(),"15");
      assert.equal(await page.locator("#branch").inputValue(),state.branch);
      assert.equal(await bodies.count(),2);
      assert.equal(await bodies.locator(".visibility[aria-pressed=false]").count(),1);
    });
    await bodies.last().getByRole("button",{name:/^Show /}).click();
    const restored = await cached();
    assert.ok(restored.camera.position.every((x,i) => Math.abs(x - rotated.camera.position[i]) < 1e-5));
    await page.locator("#home").click();
    await page.locator("#reset").click();
    await ready();
    assert.equal(await bodies.count(), 1);
    assert.equal(await input.inputValue(), "12");
    assert.equal(await cached(),null);
    await beforeWasm(async () => assert.equal(previewRequests, 2));
    await input.fill("14");
    await page.getByText("Update", {exact:true}).click();
    await ready();
    assert.ok(await cached());
    await writeFile(join(dir,"site/config.json"), JSON.stringify({...config, title:"Revised", downloads:{document:false}}));
    await beforeWasm(async () => {
      assert.equal(await input.inputValue(),"12");
      assert.equal(await cached(),null);
      assert.equal(await page.locator("#document").count(), 0);
    });
    assert.equal(await page.locator("#document").count(), 0);
    assert.ok(await bodies.first().getByRole("button",{name:"Export Mesh…"}).isEnabled());
    await writeFile(settings, JSON.stringify({...config, html:undefined, css:undefined, cssMode:undefined, branches:undefined, downloads:{document:false}}));
    publish("fixed");
    assert.equal(await readFile(join(dir,"fixed/index.html"),"utf8"), template);
    assert.equal(await readFile(join(dir,"fixed/viewer.css"),"utf8"), stylesheet);
    await page.addInitScript(() => Object.defineProperty(window,"indexedDB",{get(){throw new Error("disabled");}}));
    await page.setViewportSize({width:390,height:820});
    await page.goto(url + "/" + basename(dir) + "/fixed/index.html");
    await ready();
    assert.equal(await page.locator('meta[name="generator"]').getAttribute("content"), generator);
    assert.ok(await page.locator("#viewer-credit").isVisible());
    assert.equal(await page.locator("#viewer-credit").innerText(), "Created with " + generator);
    assert.equal(await page.getByRole("link", {name:"PamatCAD", exact:true}).getAttribute("href"), "https://pamatcad.com/");
    assert.equal(await page.locator("#storage-warning").isVisible(), true);
    assert.equal(await page.locator("#branch").isVisible(), false);
    assert.equal(await page.locator("#document").count(), 0);
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
    assert.equal(await bodies.count(), 1);
    assert.deepEqual(errors, []);
    // Test installed CLIs against this same browser-generated document and viewer.
    const fixture = process.env.PAMATCAD_RELEASE_FIXTURE_DIR;
    if (fixture) {
      await mkdir(fixture, {recursive:true});
      for (const name of ["model.pamatcad", "config.json", "runtime.json"]) {
        await writeFile(join(fixture, name), files[name]);
      }
    }
    console.log("Web export dialog, CLI, ZIP, branches, parameters, geometry, reset and document download passed");
  } catch (error) {
    console.error(errors, await page.locator('#publish [role=status], #status, #console-output > :last-child').allTextContents());
    throw error;
  } finally {
    await page.close();
    await rm(dir, {recursive:true, force:true});
  }
}
