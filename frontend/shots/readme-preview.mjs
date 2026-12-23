// 波 P33：README GitHub 渲染本地验收——file:// 打开 /markdown API 产物，
// 三段滚动截图（banner+徽章、能力矩阵、画廊折叠）供人眼复验。
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1180, height: 1000 } });
await page.goto("file:///D:/ApexNexus/frontend/shots/out/readme-preview.html", { waitUntil: "networkidle" });
await page.waitForTimeout(1500);

const height = await page.evaluate(() => document.body.scrollHeight);
console.log("页面总高:", height);

const shots = [
  ["readme-p1.png", 0],
  ["readme-p2.png", Math.round(height * 0.33)],
  ["readme-p3.png", Math.round(height * 0.62)],
  ["readme-p4.png", height - 1000 < 0 ? 0 : height - 1000],
];
for (const [name, y] of shots) {
  await page.evaluate((top) => window.scrollTo(0, top), y);
  await page.waitForTimeout(350);
  await page.screenshot({ path: `frontend/shots/out/${name}` });
  console.log("截图:", name, "@", y);
}
await browser.close();