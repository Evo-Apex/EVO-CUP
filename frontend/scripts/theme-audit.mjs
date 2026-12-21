import { chromium } from "playwright-core";
const WEB = "http://127.0.0.1:48773";
const OUT = "D:/ApexNexus/.tmp/audit10";
const themes = [
  { skin: "apex", mode: "dark" }, { skin: "apex", mode: "light" },
  { skin: "ember", mode: "dark" }, { skin: "ember", mode: "light" },
  { skin: "evo", mode: "dark" }, { skin: "evo", mode: "light" },
];
const pages = ["/", "/tournaments", "/tournaments/apexnexus-community-cup-s1", "/points", "/teams", "/hall", "/tools", "/feedback"];
const browser = await chromium.launch({ channel: "msedge", headless: true });
const issues = [];
for (const theme of themes) {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.addInitScript((p) => {
      localStorage.setItem("apexnexus.preferences", JSON.stringify({ ...p, language: "zh-CN" }));
      localStorage.setItem("apexnexus.curtain", "false");
    }, theme);
    const page = await context.newPage();
    for (const path of pages) {
      await page.goto(WEB + path, { waitUntil: "domcontentloaded", timeout: 30000 });
      await page.waitForTimeout(900);
      const r = await page.evaluate(() => {
        const root = document.documentElement;
        const clipped = [];
        for (const el of document.querySelectorAll("h1,h2,h3,p,span,div,a,button")) {
          const cs = getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden") continue;
          const rect = el.getBoundingClientRect();
          if (rect.width < 8 || rect.height < 8) continue;
          const text = (el.innerText || "").trim();
          if (!text || text.length > 180) continue;
          const overflowY = el.scrollHeight - el.clientHeight;
          const overflowX = el.scrollWidth - el.clientWidth;
          if ((cs.overflow === "hidden" || cs.overflowY === "hidden") && overflowY > 3) {
            clipped.push({ tag: el.tagName, text: text.slice(0, 60), dy: overflowY });
          }
          if ((cs.overflow === "hidden" || cs.overflowX === "hidden") && overflowX > 3 && cs.textOverflow !== "ellipsis") {
            clipped.push({ tag: el.tagName, text: text.slice(0, 60), dx: overflowX });
          }
        }
        return { overflow: root.scrollWidth - root.clientWidth, clipped: clipped.slice(0, 6) };
      });
      if (r.overflow > 0 || r.clipped.length) {
        issues.push({ theme: `${theme.skin}-${theme.mode}`, width, path, ...r });
      }
    }
    await context.close();
  }
}
console.log(JSON.stringify(issues, null, 2));
await browser.close();