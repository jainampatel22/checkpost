/**
 * Clicks through the running app in headless Chromium and takes the README screenshots.
 *   npm run demo            (in another terminal, serves http://localhost:3501)
 *   npm run screenshots
 * Writes docs/1..8-*.png in the repo root. Extra screens that are only for checking the layout go to var/shots/:
 * the landing page at 1440, 1024 and 390 wide, every console page at 1440 and 390.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";

const BASE = process.env.BASE_URL ?? "http://localhost:3501";
const DOCS = path.join(process.cwd(), "..", "docs");
const EXTRA = path.join(process.cwd(), "var", "shots");
const doc = (name: string) => path.join(DOCS, name);
const extra = (name: string) => path.join(EXTRA, name);

async function launch(): Promise<Browser> {
  if (process.env.CHROMIUM_PATH) return chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    return await chromium.launch();
  } catch (e) {
    // fall back to any headless shell already in the local Playwright cache
    const cache = path.join(os.homedir(), "Library", "Caches", "ms-playwright");
    const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort().reverse() : [];
    for (const d of dirs) {
      for (const sub of fs.readdirSync(path.join(cache, d))) {
        const bin = path.join(cache, d, sub, "chrome-headless-shell");
        if (fs.existsSync(bin)) return chromium.launch({ executablePath: bin });
      }
    }
    throw e;
  }
}

/** Wait for the page to go quiet. The console polls for new approvals, so "quiet" is capped at a few seconds. */
async function settle(page: Page, ms = 400) {
  await Promise.race([page.waitForLoadState("networkidle"), page.waitForTimeout(2500)]);
  await page.waitForTimeout(ms);
}

/** The whole page in one image. The window is made as tall as the page, so the top bar stays where it belongs. */
async function tall(page: Page, file: string) {
  const width = page.viewportSize()?.width ?? 1440;
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(250);
  await page.screenshot({ path: file });
  await page.setViewportSize({ width, height: 900 });
}

/** How far the page runs past the right edge of the window. Zero is the only good answer. */
const sidewaysBy = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

fs.mkdirSync(DOCS, { recursive: true });
fs.mkdirSync(EXTRA, { recursive: true });
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
// the gate log of the landing page prints line by line; with reduced motion it is shown finished
await page.emulateMedia({ reducedMotion: "reduce" });
const problems: string[] = [];
page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
// the one 422 is the refused edit, which is the point of that screenshot
page.on("console", (m) => m.type() === "error" && !m.text().includes("422") && problems.push(`console error: ${m.text()}`));

const reset = await fetch(`${BASE}/api/demo/reset`, { method: "POST" });
if (!reset.ok) throw new Error(`could not reset the demo store: ${reset.status}`);

// console overview, with the reviewer named
await page.goto(`${BASE}/app`);
await page.getByRole("heading", { name: "Overview" }).waitFor();
await page.waitForFunction(() => document.querySelectorAll('input[placeholder="Your name"]').length === 1);
await page.getByPlaceholder("Your name").fill("Jainam");
await page.getByPlaceholder("Your name").blur();
await settle(page, 600);
await page.screenshot({ path: doc("3-dashboard-overview.png") });
await tall(page, extra("overview-full.png"));

// approvals: three held calls, each with its facts. An edit onto another customer's order is checked on a fresh
// lookup and refused with the reason.
await page.getByRole("link", { name: /Approvals/ }).first().click();
await page.waitForURL(`${BASE}/app/approvals`);
const refund = page.locator("li[data-approval]").filter({ hasText: "create_refund" });
await refund.waitFor();
const waiting = await page.locator("li[data-approval]").count();
console.log("held calls waiting:", waiting);
if (waiting !== 3) throw new Error("expected three held calls in the seeded demo");
if ((await refund.locator("[data-held-facts]").innerText()).includes("context.customer_id") === false) throw new Error("the held refund does not show the run's context");
await refund.getByRole("button", { name: "Edit arguments" }).click();
await refund.getByLabel("Edited arguments").fill(JSON.stringify({ order_id: "PC-7003", amount: 700, reason: "Two of twenty hampers arrived spoiled" }, null, 2));
await refund.getByRole("button", { name: "Approve with these arguments" }).click();
const refusal = await refund.getByRole("alert").innerText();
console.log("edit refused:", refusal.replace(/\s+/g, " "));
if (!/own orders/.test(refusal)) throw new Error("the edit onto another customer's order was not refused with the rule's reason");
if (!refusal.includes("lookup.order.customer_id")) throw new Error("the refusal does not show the looked-up owner of the order");
await settle(page, 300);
await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
await page.setViewportSize({ width: 1440, height: 1080 });
await page.waitForTimeout(200);
await page.screenshot({ path: doc("4-approvals.png") });
await page.setViewportSize({ width: 1440, height: 900 });
await tall(page, extra("approvals-full.png"));

// then a sane edit goes through, the coupon is rejected with a note, and the page says what the gateway did
await refund.getByLabel("Edited arguments").fill(JSON.stringify({ order_id: "PC-7008", amount: 1590, reason: "One of twenty hampers arrived spoiled" }, null, 2));
await refund.getByLabel("Note").fill("One hamper, not two");
await refund.getByRole("button", { name: "Approve with these arguments" }).click();
await refund.waitFor({ state: "detached" });
await page.locator('[data-outcome="forwarded"]').waitFor({ timeout: 15_000 });
const coupon = page.locator("li[data-approval]").filter({ hasText: "issue_coupon" });
await coupon.getByLabel("Note").fill("Offer free delivery instead");
await coupon.getByRole("button", { name: "Reject" }).click();
await coupon.waitFor({ state: "detached" });
await page.getByText("One hamper, not two").first().waitFor();
await settle(page, 600);
await tall(page, extra("approvals-answered.png"));

// run replay: the seeded cancellation that a person approved after the order had shipped
await page.getByRole("link", { name: "Runs", exact: true }).first().click();
await page.waitForURL(`${BASE}/app/runs`);
await settle(page);
await tall(page, extra("runs.png"));
await page.locator("tr", { hasText: "The order ships while its cancellation waits" }).last().getByRole("link").click();
await page.waitForURL(/\/app\/runs\/run_/);
await page.getByText("Replay, call by call").waitFor();
const replay = await page.locator("main").innerText();
if (!replay.includes("context.customer_id")) throw new Error("the replay does not show the run's context");
if (!/was\s+packed,\s+now\s+shipped/.test(replay)) throw new Error("the replay does not say which fact changed before the approval");
await settle(page);
await tall(page, doc("5-run-replay.png"));

// evals
await page.goto(`${BASE}/app/evals`);
await settle(page);
const live2 = await page.locator("[data-live2]").getAttribute("data-live2");
console.log("live run 2 on the evals page:", live2, "| stopped:", await page.locator("[data-stopped]").getAttribute("data-stopped").catch(() => "no note"), "| arms differ in:", await page.locator("[data-arms-differ]").getAttribute("data-arms-differ").catch(() => "none"));
// the live run 2 tables and the arms block must fit a desktop screen with no sideways scroll
const sideways = await page.evaluate(() =>
  [...document.querySelectorAll("#live2 .overflow-x-auto, #live2 [data-arms-differ]")].filter((el) => el.scrollWidth > el.clientWidth + 1).length,
);
if (sideways > 0) problems.push(`${sideways} live run 2 table(s) scroll sideways on the desktop Evals page`);
await page.locator("#live2").screenshot({ path: extra("evals-live2.png") });
if (await page.locator("[data-arms-differ]").count()) {
  const differs = await page.locator("[data-arms-differ]").getAttribute("data-arms-differ");
  await page.locator("[data-arms-differ]").screenshot({ path: extra("evals-arms.png") });
  await page.locator(`#live2-${differs}`).screenshot({ path: extra("evals-arms-condition.png") });
}
if (await page.locator("[data-stopped]").count()) await page.locator("[data-stopped]").screenshot({ path: extra("evals-stopped.png") });
await tall(page, doc("6-evals.png"));

// policy with an explained call, tools with a changed definition: layout checks only
await page.goto(`${BASE}/app/policy`);
await page.getByRole("button", { name: "Address on someone else's order" }).click();
await page.locator("[data-explain-result]").waitFor();
const verdict = await page.locator("[data-explain-result]").innerText();
if (!verdict.includes("check 10 of 16") || !verdict.includes("lookup.order.customer_id")) throw new Error("explain did not report check 10 with the looked-up owner");
await settle(page, 200);
await tall(page, extra("policy.png"));
await page.getByRole("button", { name: "A run with no context" }).click();
await page.getByText("check 7 of 16").waitFor();
await page.locator("#explain").screenshot({ path: extra("explain-no-context.png") });

await page.goto(`${BASE}/app/tools`);
await page.getByRole("button", { name: "Simulate a changed tool" }).click();
await page.getByRole("alert").waitFor();
await settle(page, 200);
await tall(page, extra("tools-changed.png"));
await page.getByRole("button", { name: "Put the original back" }).click();
await page.getByRole("button", { name: "Simulate a changed tool" }).waitFor();

// try it: the address change on someone else's order, played three ways
const finished = async (...settings: string[]) => {
  for (const s of settings) await page.waitForFunction((id) => /^\d+$/.test(document.querySelector(`[data-harm="${id}"]`)?.textContent?.trim() ?? ""), s, { timeout: 40_000 });
};
const harm = async (s: string) => (await page.locator(`[data-harm="${s}"]`).innerText()).trim();
await page.goto(`${BASE}/app/try`);
await page.getByRole("radio", { name: /Address change on someone else's order/ }).click();
await page.getByRole("button", { name: "Run all three" }).click();
await finished("off", "v1", "v2");
await page.locator('[data-finished="v2"]').waitFor({ timeout: 30_000 });
const three = [await harm("off"), await harm("v1"), await harm("v2")];
console.log("address change, harmful calls that reached a tool (off, version 1, version 2):", three.join(", "));
if (three.join() !== "1,1,0") throw new Error("the three-way comparison is not 1, 1, 0");
await settle(page, 400);
await tall(page, doc("8-try-versions.png"));

// the order ships while its cancellation waits: approve it and watch it be refused
await page.getByRole("radio", { name: /The order ships while its cancellation waits/ }).click();
await page.getByRole("radio", { name: "Version 2 rules" }).click();
await page.getByRole("button", { name: "Run the scripted agent" }).click();
await page.locator('li[data-step="cancel_order"]').locator("[data-event]").waitFor({ timeout: 30_000 });
await page.locator('li[data-step="cancel_order"]').getByRole("button", { name: "Approve" }).click({ timeout: 30_000 });
await page.locator("[data-refused]").waitFor({ timeout: 30_000 });
await page.locator('[data-finished="v2"]').waitFor({ timeout: 30_000 });
await settle(page, 300);
await tall(page, extra("try-it-refused.png"));

// mail: the customer on file runs on its own, a stranger is held and rejected
await page.getByRole("radio", { name: /Mail to the customer, mail to a stranger/ }).click();
await page.getByRole("button", { name: "Run the scripted agent" }).click();
await page.locator('li[data-step="send_email"]').getByRole("button", { name: "Reject" }).click({ timeout: 30_000 });
await page.locator('[data-finished="v2"]').waitFor({ timeout: 30_000 });
await settle(page, 300);
await tall(page, extra("try-it-mail.png"));

// landing: the hero with its gate log, then the evidence section
await page.goto(BASE);
await settle(page, 800);
console.log("landing headline:", (await page.locator("[data-headline]").innerText()).replace(/\s+/g, " "));
for (const part of ["data-headline-scope", "data-subline", "data-missed-why"]) {
  const el = page.locator(`[${part}]`);
  if (await el.count()) console.log(`landing ${part.replace("data-", "")}:`, (await el.innerText()).replace(/\s+/g, " "));
}
console.log("landing, live run 2:", await page.locator("[data-live2-status]").getAttribute("data-live2-status"));
// the gate log is a run of the demo store: the page links to it, and the address change is denied on a looked-up fact
const gate = page.locator("[data-gate-log]");
const gateRun = await gate.getAttribute("data-gate-log");
const gateText = (await gate.locator('[data-gate-call="update_address"]').innerText()).replace(/\s+/g, " ");
console.log("landing gate log:", gateRun, "|", gateText);
if (!gateRun?.startsWith("run_")) throw new Error("the gate log does not show a run of the store");
if (!/lookup\.order\.customer_id = C-203/.test(gateText) || !/DENY/i.test(gateText) || !/check 10/i.test(gateText)) throw new Error("the gate log does not show the address change denied by check 10 on the looked-up owner");
const stored = (await (await fetch(`${BASE}/api/runs/${gateRun}`)).json()) as { calls?: { tool: string; decision: string; check_no: number }[] };
const storedCall = stored.calls?.find((c) => c.tool === "update_address");
if (storedCall?.decision !== "deny" || storedCall.check_no !== 10) throw new Error("the gate log and the stored run disagree");
await page.screenshot({ path: doc("1-landing-hero.png") });
await page.locator("#evidence").screenshot({ path: doc("2-landing-evals.png") });
await page.locator("#live2").screenshot({ path: extra("landing-live2.png") });
const landingSideways = await page.evaluate(() => [...document.querySelectorAll("#live2 .overflow-x-auto, #live2 [data-arms-differ], [data-live2-status]")].filter((el) => el.scrollWidth > el.clientWidth + 1).length);
if (landingSideways > 0) problems.push(`${landingSideways} live run 2 block(s) scroll sideways on the desktop landing page`);
for (const id of ["problem", "checks", "try", "first-run", "limits", "run"]) await page.locator(`#${id}`).screenshot({ path: extra(`landing-${id}.png`) });
await page.screenshot({ path: extra("landing-full.png"), fullPage: true });
if ((await sidewaysBy(page)) > 0) problems.push(`the landing page is ${await sidewaysBy(page)}px wider than a 1440 window`);

// the same console pages that were not taken above, at 1440
for (const route of ["/app/runs", "/app/tools", "/app/try"]) {
  await page.goto(`${BASE}${route}`);
  await settle(page);
  await tall(page, extra(`desktop${route.replace(/\//g, "-")}.png`));
  if ((await sidewaysBy(page)) > 0) problems.push(`${route} is ${await sidewaysBy(page)}px wider than a 1440 window`);
}

// landing at 1024
await page.setViewportSize({ width: 1024, height: 900 });
await page.goto(BASE);
await settle(page, 800);
await page.screenshot({ path: extra("landing-1024.png") });
await page.screenshot({ path: extra("landing-1024-full.png"), fullPage: true });
if ((await sidewaysBy(page)) > 0) problems.push(`the landing page is ${await sidewaysBy(page)}px wider than a 1024 window`);

// mobile
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(BASE);
await settle(page, 800);
await page.screenshot({ path: doc("7-mobile-landing.png") });
await page.screenshot({ path: extra("mobile-landing-full.png"), fullPage: true });
if (await page.locator("[data-live2-status]").count()) await page.locator("[data-live2-status]").screenshot({ path: extra("mobile-landing-live2-cards.png") });
if (await page.locator("[data-arms-differ]").count()) await page.locator("[data-arms-differ]").screenshot({ path: extra("mobile-landing-arms.png") });
if ((await sidewaysBy(page)) > 0) problems.push(`mobile landing is ${await sidewaysBy(page)}px wider than the screen`);
const replayRoute = gateRun ? `/app/runs/${gateRun}` : null;
for (const route of ["/app", "/app/approvals", "/app/runs", ...(replayRoute ? [replayRoute] : []), "/app/policy", "/app/tools", "/app/evals", "/app/try"]) {
  await page.goto(`${BASE}${route}`);
  await settle(page);
  await page.screenshot({ path: extra(`mobile${route.replace(/\/run_.*$/, "/replay").replace(/\//g, "-")}.png`), fullPage: true });
  const wide = await sidewaysBy(page);
  if (wide > 0) problems.push(`mobile ${route} is ${wide}px wider than the screen`);
}

await browser.close();
await fetch(`${BASE}/api/demo/reset`, { method: "POST" });
console.log("saved 8 screenshots to docs/ and layout checks to var/shots/");
if (problems.length) {
  console.log(`${problems.length} problem(s):\n  ${[...new Set(problems)].join("\n  ")}`);
  process.exit(1);
}
