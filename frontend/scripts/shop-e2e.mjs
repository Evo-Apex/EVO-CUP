#!/usr/bin/env node
/**
 * 只在已运行的本地商城集成测试实例上执行。会真的写入演示订单、库存和 EP 流水。
 * 需要全新 shop_integration_test，VITE_SHOP_PREVIEW=true，环境变量见 docs/EP商城.md。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const web = process.env.SHOP_E2E_WEB;
if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(web || "") || process.env.SHOP_E2E_WRITE !== "shop_integration_test") {
  throw new Error("请明确指定隔离的本机测试库和页面。禁止连接正式站或日常预览。");
}
const scratch = fileURLToPath(new URL("../../.tmp/e2e", import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.PLAYWRIGHT_CORE ||
    require.resolve("playwright-core", { paths: [scratch, fileURLToPath(new URL("..", import.meta.url))] }),
);
const executablePath = [
  process.env.SHOP_BROWSER,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((p) => p && existsSync(p));
const browser = await chromium.launch({ headless: true, executablePath });
const failures = [];
const shots = join(scratch, "shop-flow");
mkdirSync(shots, { recursive: true });
const capture = async (p, name) => {
  if (process.env.SHOP_SCREENSHOTS === "1")
    await p.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
};
const button = (p, name) => p.getByRole("button", { name, exact: true });
const text = (p, value) => p.getByText(value, { exact: true });
const row = (p, term) => p.locator("tbody tr").filter({ hasText: term });
const dialog = (p) => p.getByRole("dialog");
const goto = async (p, path, locator) => {
  await p.goto(web + path, { waitUntil: "domcontentloaded" });
  if (locator) await p.locator(locator).first().waitFor();
};
const actor = async (admin) => {
  const p = await browser.newPage({
    locale: "zh-CN",
    viewport: { width: 1440, height: 980 },
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(13000);
  p.on("pageerror", (error) => failures.push(error.message));
  p.on("response", (r) => {
    if (r.url().startsWith(web + "/api/") && r.status() >= 400)
      failures.push(r.status() + " " + r.url().split("?")[0]);
  });
  await goto(p, "/evo/store", ".stage-copy");
  assert.equal(await p.locator(".store-item").count(), 8, "需要八件演示商品");
  assert.equal(await p.locator(".stage-caption h2").textContent(), "ARC S1");
  await button(p, "本地演示").click();
  await text(p, "仅供本机体验").waitFor();
  await button(p, admin ? "切换到演示管理员" : "切换到演示选手").click();
  await p.locator(".store-ep-link").waitFor({ state: "attached" });
  if (admin) await p.locator('.store-links a[href="/admin/ep"]').waitFor();
  else assert.equal(await p.locator('.store-links a[href^="/admin/"]').count(), 0);
  return p;
};
const wallet = async (p, available, frozen = 0, spent = 0) => {
  const [response] = await Promise.all([
    p.waitForResponse((r) => r.url().startsWith(web + "/api/me/ep?")),
    goto(p, "/store/ep", ".ep-sheet"),
  ]);
  const w = (await response.json()).data;
  assert.deepEqual(
    [w.available, w.frozen, w.spent, w.earned],
    [available, frozen, spent, available + frozen + spent],
  );
  assert(
    w.items.every((e) => !e.actorId),
    "选手不可见后台操作人",
  );
  assert.equal(await p.locator(".ep-data>strong>span").first().textContent(), available.toLocaleString("zh-CN"));
  return w;
};
const checkLayout = async (p) => {
  for (const width of [320, 375, 390, 430, 640, 768, 980, 1024, 1280, 1440]) {
    await p.setViewportSize({ width, height: 930 });
    await p.waitForFunction(() => document.fonts.status === "loaded");
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "页面横向溢出 " + width);
    if (width < 1024) {
      const box = await button(p, "打开菜单").boundingBox();
      assert(box && box.x + box.width <= width, "导航菜单被截断 " + width);
    }
  }
};
const settle = async (a) => {
  await goto(a, "/admin/ep", "tbody tr");
  assert.match(await a.locator("main").innerText(), /周六赛点制训练赛 · EP 演示 · 未结算/);
  const values = await a
    .locator("tbody tr")
    .evaluateAll((rows) => rows.map((r) => [...r.cells].map((c) => c.innerText)));
  assert.equal(values.length, 7);
  assert.deepEqual(
    values
      .filter((r) => r[0] === "#1")
      .map((r) => r[3] + " " + r[6])
      .sort(),
    ["2 / 8 45", "6 / 8 135", "8 / 8 180", "8 / 8 180"],
  );
  await capture(a, "ep-admin");
  await button(a, "确认发放 EP").click();
  await dialog(a)
    .getByText(/ep-preview-match-point/)
    .waitFor();
  await button(dialog(a), "提交结算").click();
  await text(a, "已结算，无可追加的变动。").waitFor();
  assert(await button(a, "确认更正").isDisabled());
  console.log("通过  8 局轮换、冠亚军奖励、首次结算与防重复发放");
};
const correct = async (a, rate) => {
  await a.getByLabel("奖励倍率").fill(rate);
  const reason = a.getByPlaceholder("说明赛果或出场记录的变化");
  await reason.waitFor();
  assert(await button(a, "确认更正").isDisabled());
  await reason.fill("集成测试核对赛点倍率 " + rate);
  await button(a, "确认更正").click();
  await button(dialog(a), "提交结算").click();
  await text(a, "已结算，无可追加的变动。").waitFor();
};
const adjust = async (a, delta) => {
  await a.getByLabel("调整数量").fill(String(delta));
  assert(await button(a, "复核调整").isDisabled());
  await a.getByLabel("调整原因").fill("自动测试核对 " + delta);
  await button(a, "复核调整").click();
  await button(dialog(a), "确认并记录").click();
  await dialog(a).waitFor({ state: "hidden" });
  await text(a, "自动测试核对 " + delta).waitFor();
};
const accounting = async (p, a) => {
  const initial = await wallet(p, 4680);
  assert.equal(initial.total, 1);
  assert.match(initial.items[0].reason, /本地演示/);
  await settle(a);
  await wallet(p, 4860);
  await p.locator(".ep-entry summary").first().click();
  await p.locator(".ep-entry[open] a").click();
  await p
    .getByText(/周六赛点制训练赛/)
    .first()
    .waitFor();
  await correct(a, "1");
  await wallet(p, 4800);
  await correct(a, "1.5");
  await wallet(p, 4860);
  await text(a, "账户与调整").click();
  await a.getByLabel("查找选手").fill("wraith_king");
  await button(a, "查找").click();
  await a.getByRole("button", { name: /@wraith_king/ }).click();
  // 让服务器真实写入，随后只丢弃回执，验证流水核对和操作编号。
  await a.route(
    "**/api/admin/ep/adjust",
    async (route) => {
      assert((await route.fetch()).ok());
      await route.abort("failed");
    },
    { times: 1 },
  );
  await adjust(a, 10);
  assert.equal(
    await a.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("evo:pending:manual:")).length),
    0,
  );
  await adjust(a, -10);
  const w = await wallet(p, 4860);
  assert.deepEqual(
    w.items.map((e) => e.availableDelta),
    [-10, 10, 60, -60, 180, 4680],
  );
  await capture(p, "wallet");
  console.log("通过  关联赛事、按差额更正、权限内增减与永久流水");
};

const product = async (p, id) => goto(p, "/store/products/" + id, ".store-detail");
const orders = async (p) => goto(p, "/store/orders", ".order-row");
const adminItems = async (a) => goto(a, "/admin/shop", "tbody tr");
const adminPending = async (a) => goto(a, "/admin/shop?tab=orders&status=pending", "tbody tr");
const order = (p, productName) => p.locator("article.order-row").filter({ hasText: productName }).first();
const submitAdmin = async (a, label) => {
  await button(dialog(a), label).click();
  await dialog(a).waitFor({ state: "hidden" });
};
const finish = async (p, action, title) => {
  await button(dialog(p), action).click();
  await dialog(p).filter({ hasText: title }).waitFor();
};
const close = async (p) => button(dialog(p), "完成").click();
async function catalog(p) {
  await goto(p, "/store", ".stage-copy");
  await button(p, "下一件推荐商品").click();
  await text(p.locator(".stage-copy h2"), "GLIDE M4").waitFor();
  await button(p, "下一件推荐商品").click();
  await text(p.locator(".stage-copy h2"), "加速器月卡").waitFor();
  for (const width of [320, 390, 691]) {
    await p.setViewportSize({ width, height: 844 });
    const readable = await p.locator(".stage-caption").evaluate((caption) => {
      const price = caption.querySelector(".stage-price").getBoundingClientRect();
      return [...caption.querySelectorAll("h2, p")].every((item) => {
        const box = item.getBoundingClientRect();
        return item.scrollWidth <= item.clientWidth && (box.right <= price.left || box.bottom <= price.top);
      });
    });
    assert(readable, width + "px 的月卡推荐文字应完整，且与价格错开");
  }
  await p.setViewportSize({ width: 1440, height: 980 });
  await p.locator(".stage-brand").click();
  await p.waitForURL("**/store/brands/biubiu");
  await p.locator(".brand-panel img").first().waitFor();
  assert.equal(await p.locator(".store-item").count(), 2);
  for (const period of ["week", "month"]) {
    const src = "biubiu-" + period + ".svg";
    const art = p.locator('.store-item img[src$="' + src + '"]');
    await art.scrollIntoViewIfNeeded();
    await art.evaluate((im) => im.decode());
  }
  await capture(p, "biubiu-brand");
  await goto(p, "/store", ".stage-copy");
  await button(p, "数字权益").click();
  await p.locator(".store-categories button[aria-pressed=true]").filter({ hasText: "数字权益" }).waitFor();
  assert.equal(await p.locator(".store-item").count(), 2);
  await button(p, "全部商品").click();
  await p.locator(".store-categories button[aria-pressed=true]").filter({ hasText: "全部商品" }).waitFor();
  await button(p, "筛选").click();
  await p.getByLabel("仅看现货").check();
  await p.getByLabel("EP 足够").check();
  await p.getByLabel("商品排序").selectOption("2");
  await p.waitForURL(
    (url) =>
      url.searchParams.get("sort") === "2" &&
      url.searchParams.get("affordable") === "1" &&
      url.searchParams.get("available") === "1",
  );
  await p.locator(".store-item").first().filter({ hasText: "biubiu 周卡" }).waitFor();
  assert.equal(await p.locator(".store-item").count(), 5);
  await p.locator(".store-item").first().locator("a").first().click();
  await p.locator(".store-detail").waitFor();
  await button(p, "返回商城").click();
  await p.waitForURL((url) => url.searchParams.get("sort") === "2");
  await p.locator(".store-item").first().filter({ hasText: "biubiu 周卡" }).waitFor();
  await p.locator(".catalog-filter").click();
  assert.match(await p.locator(".store-item").first().innerText(), /biubiu 周卡/);
  await button(p, "清空筛选").click();
  await button(p, "收起筛选").click();
  await p.locator(".partners-row a[href='/store/brands/vora']").click();
  await p.locator(".brand-panel").waitFor();
  assert.equal(await p.locator(".store-item").count(), 2);
  await product(p, "echo-h7");
  assert(await button(p, "EP 不足").isDisabled());
  assert.match(await p.locator(".detail-copy").innerText(), /还差 140 EP/);
  await p.locator(".full-wish").click();
  await p.locator(".full-wish[aria-pressed=true]").waitFor();
  await p.locator(".store-links a[href='/store/wishlist']").click();
  await text(p, "还差 140 EP").waitFor();
  assert.equal(await p.locator(".store-item").count(), 1);
  await p.locator(".store-wish").click();
  await text(p, "还没有收藏的商品").waitFor();
  console.log("通过  推荐轮播、分类、筛选、品牌专区、余额不足与心愿单");
}
async function reserve(p) {
  await product(p, "glide-m4");
  await button(p, "加入预约").click();
  assert.match(await dialog(p).innerText(), /48 小时/);
  assert.equal(await dialog(p).locator("input").count(), 0);
  await finish(p, "确认预约", "已加入预约");
  assert.match(await dialog(p).innerText(), /第 1 位/);
  await close(p);
  await wallet(p, 2060, 2800);
}
async function reservation(p, a) {
  await reserve(p);
  await orders(p);
  await button(p, "预约中 · 1").click();
  await p.waitForURL("**/store/reservations");
  await p.locator(".order-nav [aria-pressed=true]").filter({ hasText: "预约中" }).waitFor();
  await button(p, "全部").click();
  await p.waitForURL("**/store/orders");
  await button(order(p, "GLIDE M4"), "取消预约").click();
  await finish(p, "取消预约", "已取消预约");
  await close(p);
  await wallet(p, 4860);
  await reserve(p);
  await adminItems(a);
  await button(row(a, "GLIDE M4"), "提前补货").click();
  await dialog(a).locator("input[name=quantity]").fill("1");
  await submitAdmin(a, "确认补货");
  await orders(p);
  const o = order(p, "GLIDE M4");
  assert.match(await o.innerText(), /待确认兑换/);
  await button(o, "确认兑换").click();
  assert.match(await dialog(p).innerText(), /不会重复扣减/);
  await finish(p, "确认兑换", "兑换成功");
  await close(p);
  const result = await wallet(p, 2060, 0, 2800);
  assert.equal(result.items[0].availableDelta, 0);
  assert.equal(result.items[0].frozenDelta, -2800);
  assert.equal(await p.locator(".ep-entry summary b").first().innerText(), "-2,800 EP");
  await adminPending(a);
  await button(row(a, "GLIDE M4"), "取消订单").click();
  await dialog(a).locator("textarea").fill("本地演示撤销未发货订单");
  await submitAdmin(a, "取消并退回 EP");
  await wallet(p, 4860);
  await product(p, "glide-m4");
  await button(p, "立即兑换").waitFor();
  console.log("通过  排队冻结、取消解冻、补货、预约转实扣、退款与库存归还");
}

async function physical(p, a) {
  await goto(p, "/store", ".stage-copy");
  await p.locator(".stage-copy .store-btn").click();
  await button(p, "立即兑换").click();
  const form = dialog(p);
  assert.match(await form.innerText(), /由 VORA 发货/);
  assert.equal(await form.locator('input[name="recipient"]').inputValue(), "测试选手");
  assert.match(await form.locator("textarea").inputValue(), /虚构地址/);
  await capture(p, "checkout");
  // 真实离线时未发送的操作不能在恢复后自动提交。
  let attempts = 0;
  const countOrders = (req) => {
    if (req.url() === web + "/api/shop/orders" && req.method() === "POST") attempts++;
  };
  p.on("request", countOrders);
  await p.context().setOffline(true);
  await p.waitForFunction(() => navigator.onLine === false);
  await button(form, "确认兑换").click();
  await form.getByText(/当前离线，操作未发送/).waitFor();
  assert.equal(attempts, 0);
  await p.context().setOffline(false);
  await p.waitForFunction(() => navigator.onLine);
  await form.getByText(/当前离线，操作未发送/).waitFor();
  assert.equal(attempts, 0);
  let committed = "";
  await p.route(
    "**/api/shop/orders",
    async (route) => {
      const result = await route.fetch();
      assert(result.ok());
      committed = (await result.json()).data.id;
      await route.abort("failed");
    },
    { times: 1 },
  );
  await finish(p, "确认兑换", "已找回原订单");
  assert.equal(attempts, 1);
  assert.match(await form.innerText(), /未重复扣款/);
  assert(await p.evaluate(() => Object.keys(sessionStorage).every((k) => !k.startsWith("evo:pending:order:"))));
  p.off("request", countOrders);
  console.log("通过  离线不补交、响应丢失、按原编号找回，未重复扣款");
  await form.getByRole("link", { name: "查看订单" }).click();
  const o = order(p, "ARC S1");
  await text(o, "待发货").waitFor();
  assert.equal(await o.getAttribute("id"), "order-" + committed);
  await wallet(p, 1260, 0, 3600);
  await adminPending(a);
  await button(row(a, "ARC S1"), "办理发货").click();
  await dialog(a).locator("address").waitFor();
  assert.match(await dialog(a).innerText(), /VORA/);
  await button(dialog(a), "关闭").click();
  await button(row(a, "ARC S1"), "放回订单").click();
  await dialog(a).getByRole("checkbox").check();
  await submitAdmin(a, "确认放回");
  await button(row(a, "ARC S1"), "办理发货").click();
  await dialog(a).locator("address").waitFor();
  await dialog(a).locator("input[name=carrier]").fill("演示配送");
  await dialog(a).locator("input[name=tracking]").fill("LOCAL-DEMO-001");
  await dialog(a).getByRole("checkbox").check();
  await capture(a, "admin-fulfillment");
  await submitAdmin(a, "确认已寄出");
  await orders(p);
  await text(o, "演示配送 · LOCAL-DEMO-001").waitFor();
  await button(o, "确认收货").click();
  await finish(p, "确认收货", "已确认收货");
  await close(p);
  await text(o, "已完成").waitFor();
  await product(p, "arc-s1");
  assert(await button(p, "限兑期内").isDisabled());
  await text(p, "剩余 2 件").waitFor();
  console.log("通过  赞助商确认、收件信息、运单、确认收货、限兑和扣库");
}
async function showCode(container) {
  assert.equal(await container.locator("code").count(), 0, "用户选择查看之前不显示明码");
  await button(container, "查看兑换码").click();
  return container.locator("code").innerText();
}
async function code(p, a) {
  await p.setViewportSize({ width: 390, height: 848 });
  await product(p, "biubiu-month");
  await button(p, "立即兑换").click();
  assert.equal(await dialog(p).locator("input").count(), 0);
  await finish(p, "确认兑换", "兑换成功");
  const value = await showCode(dialog(p));
  assert.match(value, /^DEMO-biubiu-month-/);
  await button(dialog(p), "隐藏兑换码").click();
  await dialog(p).locator("code").waitFor({ state: "detached" });
  await close(p);
  await orders(p);
  const month = order(p, "biubiu 月卡");
  assert.equal(await showCode(month), value);
  await p.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await month.locator("code").waitFor({ state: "detached" });
  // 只模拟系统剪贴板，取码仍走实际的本人订单接口。
  await p.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (code) => {
          window.__testCopyOK = /^DEMO-biubiu-month-/.test(code);
        },
      },
    });
  });
  await button(month, "复制兑换码").click();
  await text(month, "已复制").waitFor();
  assert.equal(await p.evaluate(() => window.__testCopyOK), true);
  assert.equal(await month.locator("code").count(), 0);
  await capture(p, "mobile-orders");
  await goto(a, "/admin/shop?tab=orders", "tbody tr");
  assert(!(await a.locator("body").innerText()).includes(value), "后台不能显示兑换码");
  await wallet(p, 860, 0, 4000);
  await p.setViewportSize({ width: 1440, height: 980 });
  console.log("通过  移动端数字权益发放、本人订单查码及后台隐藏明码");
}
async function importCodes(a) {
  const stock = async () => {
    const { data } = await (await a.request.get(web + "/api/shop")).json();
    return ["biubiu-week", "biubiu-month"].map((id) => data.products.find((p) => p.id === id).stock);
  };
  const [week, month] = await stock();
  await adminItems(a);
  await button(row(a, "biubiu 周卡"), "导入兑换码").click();
  const codes = dialog(a).locator("textarea[name=codes]");
  await codes.fill("  TEST-X\n\nTEST-X ");
  await text(dialog(a), "本批有 1 个重复项，请去重后再导入。").waitFor();
  assert(await button(dialog(a), "确认导入").isDisabled());
  assert(await button(dialog(a), "生成 3 个测试码").isDisabled());
  await codes.fill("x".repeat(257));
  assert(await button(dialog(a), "确认导入").isDisabled());
  await codes.fill("");
  await button(dialog(a), "生成 3 个测试码").click();
  await dialog(a)
    .getByText(/将为「biubiu 周卡」补充 3 份/)
    .waitFor();
  const generated = (await codes.inputValue()).split("\n");
  assert.equal(new Set(generated).size, 3);
  assert(generated.every((value) => value.startsWith("DEMO-biubiu-week-")));
  await submitAdmin(a, "确认导入");
  assert.deepEqual(await stock(), [week + 3, month]);
  assert(!(await a.locator("body").innerText()).includes(generated[0]));
  console.log("通过  后台导入前校验、生成演示码、仅增加所选卡种的现货");
}
async function cosmetic(p, a) {
  await adminItems(a);
  const item = row(a, "COBALT");
  await button(item, "上架").click();
  await submitAdmin(a, "上架商品");
  await button(item, "下架").waitFor();
  await product(p, "frame-cobalt");
  await button(p, "立即兑换").click();
  await finish(p, "确认兑换", "兑换成功");
  await close(p);
  // 兑换已更新库存。刷新管理页取得最新快照后再下架。
  await adminItems(a);
  await button(item, "下架").click();
  await submitAdmin(a, "下架商品");
  await button(item, "上架").waitFor();
  await orders(p);
  await button(p, "佩戴头像框").click();
  await button(p, "卸下头像框").waitFor();
  await goto(p, "/profile", "img[src$='/cobalt.svg']");
  await capture(p, "profile-frame");
  await orders(p);
  await button(p, "卸下头像框").click();
  await button(p, "佩戴头像框").waitFor();
  const [reset] = await Promise.all([
    p.waitForResponse((r) => r.url().includes("/api/shop/frame/")),
    goto(p, "/profile", "main"),
  ]);
  assert.equal((await reset.json()).data.equippedFrameId, "");
  assert.equal(await p.locator("img[src$='/cobalt.svg']").count(), 0);
  await wallet(p, 660, 0, 4200);
  console.log("通过  头像框上架、兑换、下架后佩戴、个人档案显示与卸下");
}

async function presentation(p, a) {
  const unique = "lab-" + Date.now();
  const name = "EXHIBIT " + unique.slice(-5);
  const fld = (k) => dialog(a).locator('[name="' + k + '"]');
  const fill = async (fields) => {
    for (const [k, v] of Object.entries(fields)) await fld(k).fill(v);
  };
  await goto(a, "/admin/shop?tab=brands", "tbody tr");
  await button(a, "新增品牌").click();
  await fill({ id: unique, name, description: "本地商品展示验收" });
  await text(dialog(a), "品牌封面与网站").click();
  await fill({ coverUrl: "/assets/shop/arc-macro.webp" });
  await dialog(a).locator("summary").filter({ hasText: "关联公开赛事" }).click();
  const title = dialog(a).locator("select option").filter({ hasText: "周六赛点制训练赛 · EP 演示" });
  await title.waitFor({ state: "attached" });
  await dialog(a)
    .locator("select")
    .selectOption(await title.getAttribute("value"));
  await fld("active").check();
  await submitAdmin(a, "保存品牌");
  await row(a, name).waitFor();
  await adminItems(a);
  await button(a, "新增商品").click();
  await fill({ id: unique, name: "LAB S2", category: "游戏外设", price: "2300", stock: "2" });
  await fld("brandId").selectOption(unique);
  await fld("delivery").selectOption("sponsor");
  if (process.env.SHOP_TEST_PNG) {
    const [upload] = await Promise.all([
      a.waitForResponse((r) => r.url().startsWith(web + "/api/uploads?kind=")),
      dialog(a).locator("input[type=file]").first().setInputFiles(process.env.SHOP_TEST_PNG),
    ]);
    assert(upload.ok(), "本地上传失败 " + upload.status());
    await a.waitForFunction(() => document.querySelector("dialog input[name=art]").value.startsWith("/uploads/"));
  } else await fill({ art: "/assets/shop/arc.webp" });
  await text(dialog(a), "展示级别、商品详情与发放说明").click();
  await fld("displayTier").selectOption("limited");
  await fill({ subtitle: "展示测试", deliveryNote: "不会实际寄出" });
  await dialog(a).locator("summary").filter({ hasText: "商品附图" }).click();
  await button(dialog(a), "添加附图").click();
  await fill({ gallery: "/assets/shop/arc-front.webp" });
  await fld("active").check();
  await submitAdmin(a, "保存商品");
  await row(a, "LAB S2").first().waitFor();
  await goto(a, "/admin/shop?tab=campaigns", "tbody tr");
  await button(a, "新增宣传位").click();
  await fld("brandId").selectOption(unique);
  await fld("productId").selectOption(unique);
  await fill({ id: unique, title: "LAB S2", subtitle: "本地限时宣传位", sort: "0" });
  await fld("active").check();
  await submitAdmin(a, "保存宣传位");
  const banner = row(a, "LAB S2").first();
  await banner.waitFor();
  await goto(p, "/store", ".stage-copy");
  await text(p.locator(".stage-copy"), "本地限时宣传位").waitFor();
  await p.locator(".stage-copy .store-btn").click();
  await p.locator(".gallery-slide img").first().waitFor();
  await p
    .locator(".gallery-slide img")
    .first()
    .evaluate((i) => i.decode());
  await button(p, "查看第 2 张商品图").click();
  await button(p, "放大商品图").click();
  await button(dialog(p), "上一张商品图").click();
  await p.keyboard.press("Escape");
  await p.locator(".detail-brand").click();
  await p.locator(".brand-events a").filter({ hasText: "周六赛点制训练赛 · EP 演示" }).waitFor();
  await button(banner, "停用").click();
  await submitAdmin(a, "停用宣传位");
  await goto(a, "/admin/shop?tab=brands", "tbody tr");
  await button(row(a, name), "隐藏").click();
  await submitAdmin(a, "隐藏品牌");
  await goto(p, "/store", ".stage-copy");
  assert.equal(await p.locator(".store-item").count(), 8);
  assert.equal(await p.locator(".stage-caption h2").textContent(), "ARC S1");
  console.log("通过  新增品牌、公开赛事关联、配置图库和发货方、上架商品、广告启停、品牌隐藏");
}
let player, admin;
try {
  player = await actor(false);
  admin = await actor(true);
  await checkLayout(player);
  await checkLayout(admin);
  await accounting(player, admin);
  await catalog(player);
  await reservation(player, admin);
  await physical(player, admin);
  await code(player, admin);
  await cosmetic(player, admin);
  await presentation(player, admin);
  await goto(admin, "/admin/ep", "tbody tr");
  await text(admin, "运营概览").click();
  await text(admin, "汇总一致，净发放等于可用、冻结和净消费之和。").waitFor();
  const pricing = admin.getByTestId("ep-projection");
  await text(pricing, "5.9 个月").waitFor();
  await text(pricing, "4.0 个月").waitFor();
  await text(pricing, "3.0 个月").waitFor();
  const supply = admin.getByTestId("ep-supply");
  await text(supply, "14,595 EP").waitFor();
  await text(supply, "63,245 EP").waitFor();
  await text(supply, "17.6 件").waitFor();
  await capture(admin, "ep-pricing");
  await supply.getByLabel("用于这件商品的比例").focus();
  await admin.keyboard.press("ArrowLeft");
  await text(supply, "16.7 件").waitFor();
  await admin.keyboard.press("End");
  await text(supply, "17.6 件").waitFor();
  await supply.getByLabel("每场参赛队伍").focus();
  await admin.keyboard.press("Home");
  await text(supply, "2,415 EP").waitFor();
  await admin.keyboard.press("End");
  await text(supply, "14,595 EP").waitFor();
  await admin.getByLabel("周六赛点制", { exact: false }).uncheck();
  await text(pricing, "10.4 个月").waitFor();
  await admin.getByLabel("周六赛点制", { exact: false }).check();
  for (const width of [320, 390, 768, 1440]) {
    await admin.setViewportSize({ width, height: 880 });
    // 切换断点后，先等移动布局和对应字体完成一次重排，再测量实际页面宽度。
    await admin.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await document.fonts.ready;
    });
    assert(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "运营概览溢出 " + width);
  }
  console.log("通过  运营总量核对、定价和月均供货试算、周赛出勤组合");

  await goto(player, "/store", ".store-ep-link");
  const headerBalance = player.locator('header a[href="/store/ep"]');
  await headerBalance.waitFor();
  await button(player, "本地演示").click();
  await button(player, "切换到演示管理员").click();
  await player.locator('.store-links a[href="/admin/ep"]').waitFor();
  await player.getByRole("link", { name: "个人资料 · referee", exact: true }).click();
  await player.waitForURL("**/profile");
  await player.getByRole("heading", { name: "个人档案", level: 1 }).waitFor();
  await player.getByRole("link", { name: "个人资料 · referee", exact: true }).waitFor();
  assert.equal(await headerBalance.count(), 0, "离开商城不展示管理员的余额");
  await player.locator('a[href="/store"]:visible').first().click();
  await button(player, "本地演示").click();
  await button(player, "切换到演示选手").click();
  await player.getByRole("link", { name: "个人资料 · wraith_king", exact: true }).click();
  await player.waitForURL("**/profile");
  await player.getByRole("heading", { name: "个人档案", level: 1 }).waitFor();
  await player.getByRole("link", { name: "个人资料 · wraith_king", exact: true }).waitFor();
  assert.equal(await headerBalance.count(), 0, "离开商城不展示选手的余额");
  await player.locator('a[href="/store"]:visible').first().click();
  await player.locator(".store-ep-link").waitFor();
  assert.equal(await player.locator('.store-links a[href^="/admin/"]').count(), 0);
  await player.locator('.store-links a[href="/store/orders"]').click();
  await text(order(player, "ARC S1"), "已完成").waitFor();
  await headerBalance.waitFor();
  await wallet(player, 660, 0, 4200);
  console.log("通过  本地演示换号、个人资料、订单与 EP 身份隔离");

  await goto(player, "/store/brands/biubiu", ".store-item");
  await player.locator("a[href='/store/products/biubiu-week']").click();
  await button(player, "立即兑换").click();
  await finish(player, "确认兑换", "兑换成功");
  const weekly = await showCode(dialog(player));
  assert.match(weekly, /^DEMO-biubiu-week-/);
  await close(player);
  await orders(player);
  await capture(player, "biubiu-orders");
  assert.equal(await showCode(order(player, "biubiu 周卡")), weekly);
  assert.match(await showCode(order(player, "biubiu 月卡")), /^DEMO-biubiu-month-/);
  await wallet(player, 510, 0, 4350);
  console.log("通过  biubiu 周卡和月卡分别扣款、独立码池和订单对应");
  await importCodes(admin);

  assert.deepEqual(failures, []);
  console.log("商城本地浏览器验收通过");
} catch (error) {
  if (player) await capture(player, "failure-player");
  if (admin) await capture(admin, "failure-admin");
  console.error(failures);
  throw error;
} finally {
  await browser.close();
}
