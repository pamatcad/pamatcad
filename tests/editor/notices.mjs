import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

export async function testNotices(browser) {
  const keys = ml_dsa65.keygen();
  // Substitute a disposable key only in the test server's copy of the bundled public key.
  const pem = readFileSync("apps/editor/src/notice-public.pem", "utf8");
  const der = Buffer.from(pem.split("-----")[2], "base64");
  der.set(keys.publicKey, der.length - keys.publicKey.length);
  const testPem = pem.replace(/KEY-----[\s\S]*?-----END/, "KEY-----\n" + der.toString("base64") + "\n-----END");
  const server = await createServer({
    root: "apps/editor", mode: "web", logLevel: "error",
    server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
    plugins: [{
      name: "test-notice-key", enforce: "pre",
      load(id) { if (id.endsWith("/notice-public.pem?raw")) return "export default " + JSON.stringify(testPem); },
    }],
  });
  const context = await browser.newContext({locale: "lv-LV"});
  try {
    await server.listen();
    const origin = "http://127.0.0.1:" + server.httpServer.address().port;
    const base = {id:"test", severity:"info", min:"*", max:"*", platforms:"*",
      translations:{"en-GB":{title:"Test notice",message:"English fallback"}}};
    const messages = [base, {...base, id:"warning",severity:"warning",platforms:["wasm-standalone"]},
      {...base,id:"critical",severity:"critical",platforms:["web"],translations:{...base.translations,
        lv:{title:"Paziņojums",message:"Latviešu valodā"}}}];
    let revision = 2, valid = true, attempts = 0;
    await context.route(origin + "/test", route => route.fulfill({contentType:"text/html",
      body:'<meta name="pamatcad-notices" content="off"><body></body>'}));
    await context.route("https://notices.pamatcad.com/**", route => {
      const feed = Buffer.from(JSON.stringify({schema:1,revision,messages}));
      const signature = route.request().url().endsWith(".sig");
      if (!signature) attempts++;
      const body = signature ? Buffer.from(ml_dsa65.sign(feed,keys.secretKey)) : feed;
      if (!valid && signature) body[0] ^= 1;
      return route.fulfill({body,headers:{"access-control-allow-origin":"*"}});
    });
    const pages = await Promise.all([context.newPage(), context.newPage()]);
    const [page] = pages;
    const launch = async (tab, days = 0) => tab.evaluate(async days => {
      const { checkNotices } = await import("/src/notices.ts");
      Date.now = () => 1800000000000 + days * 86400000;
      await checkNotices(Promise.resolve());
    }, days);
    await Promise.all(pages.map(tab => tab.goto(origin + "/test")));
    await launch(page);
    assert.equal(attempts,0);
    const matches = await page.evaluate(async base => {
      const {noticePlatforms,selectNotices} = await import("/src/notices.ts");
      const linux = noticePlatforms(["linux","aarch64","deb"]);
      const selected = (min,max,build) => selectNotices([{...base,min,max}],linux,[],build).length;
      return {
        linux:[...linux], unknown:[...noticePlatforms(["linux","x86_64",null])],
        windows:[...noticePlatforms(["windows","aarch64",null])],
        mac:[...noticePlatforms(["macos","x86_64",null])],
        web:[...noticePlatforms(undefined,"https://editor.pamatcad.com")],
        versions:["0.0.14","0.0.15-rc.1","0.0.15","0.0.16"].map(v=>selected("0.0.15","0.0.15",v)),
        range:selected("0.0.9","0.0.15-beta.11","0.0.15-beta.2"),
        excluded:selectNotices([{...base,platforms:["linux-rpm"]},{...base,expires:"2000-01-01T00:00:00Z"}],linux,[]).length,
      };
    },base);
    assert.deepEqual(matches,{
      linux:["desktop","linux","linux-arm64","linux-deb","linux-arm64-deb"],
      unknown:["desktop","linux","linux-x64"], windows:["desktop","windows","windows-arm64"],
      mac:["desktop","macos","macos-x64"], web:["web","wasm"], versions:[0,0,1,0], range:1, excluded:0,
    });
    await Promise.all(pages.map(tab => tab.evaluate(() => document.querySelector("meta").content="on")));
    await Promise.all(pages.map(tab => launch(tab)));
    assert.equal(attempts,1);
    const shown = (await page.locator("dialog").count()) ? page : pages[1];
    const dialog = shown.locator("dialog");
    assert.deepEqual(await dialog.locator("p").allTextContents(),["Latviešu valodā","English fallback","English fallback"]);
    await dialog.getByRole("checkbox").check();
    await dialog.getByRole("button").click();
    await dialog.waitFor({state:"detached"});
    await launch(page,0.99);
    assert.equal(attempts,1);
    await launch(page,1);
    assert.deepEqual(await page.locator("dialog p").allTextContents(),["Latviešu valodā"]);
    await page.keyboard.press("Escape");
    await page.locator("dialog").waitFor({state:"detached"});
    valid = false;
    await launch(page,2);
    assert.equal(await page.locator("dialog").count(),0);
    valid = true;
    await launch(page,2);
    assert.equal(attempts,3);
    revision = 1;
    await launch(page,3);
    assert.equal(attempts,4);
    assert.equal(await page.locator("dialog").count(),0);
    console.log("Notice targeting, opt-out, verification, localization, dismissal and daily checks passed");
  } finally {
    await context.close();
    await server.close();
  }
}
