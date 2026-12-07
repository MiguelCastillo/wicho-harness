import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { findChrome, INSPECT_TOOLS } from "../../tools/inspect.ts";
import type { ToolContext } from "../../tools/toolkit.ts";
import { useRealBrowser } from "../support/noRealPrograms.ts";

// Opens a real page in the Chrome installed here. The unit tests
// (../inspect.test.ts) check the rest with a fake browser.
useRealBrowser();

const ctx = () => ({ approved: null }) as unknown as ToolContext;
const tool = INSPECT_TOOLS[0];

const chrome = findChrome();
describe.skipIf(!chrome)("inspect_page in a real browser", () => {
  it("reads a local page's title, structure and script result", async () => {
    const server = http.createServer((_req, res) => {
      res.setHeader("content-type", "text/html");
      res.end(
        `<title>Tiny</title><h1>Hello</h1><button id=b style="width:120px;height:30px">Go</button>` +
          `<label>Name <input type=text value=Ann></label><a href="/x">More</a><p style="display:none">secret</p>`,
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      const out = await tool.run(ctx(), { url, script: "document.querySelector('#b').getBoundingClientRect().width" });
      expect(out).toContain("Title: Tiny");
      expect(out).toContain("[h1] Hello");
      expect(out).toContain("[button] Go");
      expect(out).toContain('[text] Name = "Ann"');
      expect(out).toContain("[link] More -> /x");
      expect(out).not.toContain("secret");
      expect(out).toContain("Script result:\n120");
      const bad = await tool.run(ctx(), { url, script: "nope.x" });
      expect(bad).toContain("the script failed");
    } finally {
      server.close();
    }
  });
});
if (!chrome) console.warn("inspect_page browser test skipped: no Chrome found (install Chrome or set LLAMA_MUI_CHROME)");
