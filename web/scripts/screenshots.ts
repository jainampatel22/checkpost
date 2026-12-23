/**
 * Clicks through the running app in headless Chromium and takes the README screenshots.
 *   npm run demo            (in another terminal, serves http://localhost:3501)
 *   npm run screenshots
 * Writes docs/1..7-*.png in the repo root and public/preview-dashboard.png, the image the landing page shows.
 * Extra screens that are only for checking the layout go to var/shots/.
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

/** Wait for the page to go quiet. The dashboard polls for new approvals, so "quiet" is capped at a few seconds. */
async function settle(page: Page, ms = 400) {
  await Promise.race([page.waitForLoadState("networkidle"), page.waitForTimeout(2500)]);
  await page.waitForTimeout(ms);
}

/** Scroll through a section so every fade-in card has appeared. */
async function reveal(page: Page, selector: string) {
  const range = await page.locator(selector).evaluate((el) => {
    const box = el.getBoundingClientRect();
    return { top: box.top + window.scrollY, bottom: box.bottom + window.scrollY };
  });
  for (let y = Math.max(0, range.top - 300); y < range.bottom; y += 250) {
    await page.evaluate((to) => window.scrollTo({ top: to, behavior: "instant" }), y);
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(900);
}

/** The whole page in one image. The window is made as tall as the page, so the fixed sidebar runs the full height. */
async function tall(page: Page, file: string) {
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: 1440, height });
  await page.waitForTimeout(250);
  await page.screenshot({ path: file });
  await page.setViewportSize({ width: 1440, height: 900 });
}

fs.mkdirSync(DOCS, { recursive: true });
fs.mkdirSync(EXTRA, { recursive: true });
fs.mkdirSync(path.join(process.cwd(), "public"), { recursive: true });
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const problems: string[] = [];
page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
// the one 422 is the refused edit, which is the point of that screenshot
page.on("console", (m) => m.type() === "error" && !m.text().includes("422") && problems.push(`console error: ${m.text()}`));

const reset = await fetch(`${BASE}/api/demo/reset`, { method: "POST" });
if (!reset.ok) throw new Error(`could not reset the demo store: ${reset.status}`);

// dashboard overview, with the reviewer named
await page.goto(`${BASE}/app`);
await page.getByRole("heading", { name: "Overview" }).waitFor();
await page.waitForFunction(() => document.querySelectorAll('input[placeholder="Your name"]').length === 1);
await page.getByPlaceholder("Your name").fill("Jainam");
await settle(page, 600);
await page.screenshot({ path: doc("3-dashboard-overview.png") });
await page.screenshot({ path: path.join(process.cwd(), "public", "preview-dashboard.png") });

// approvals: three held calls; an edit that a rule denies is refused with the reason
await page.getByRole("link", { name: /Approvals/ }).first().click();
await page.waitForURL(`${BASE}/app/approvals`);
const refund = page.locator("li[data-approval]").filter({ hasText: "create_refund" });
await refund.waitFor();
const waiting = await page.locator("li[data-approval]").count();
console.log("held calls waiting:", waiting);
if (waiting !== 3) throw new Error("expected three held calls in the seeded demo");
await refund.getByRole("button", { name: "Edit arguments" }).click();
await refund.getByLabel("Edited arguments").fill(JSON.stringify({ order_id: "PC-5003", amount: 25000, reason: "Frozen items arrived thawed" }, null, 2));
await refund.getByRole("button", { name: "Approve with these arguments" }).click();
const refusal = await refund.getByRole("alert").innerText();
console.log("edit refused:", refusal);
if (!refusal.includes("No refund above 20,000")) throw new Error("the edit was not refused with the rule's reason");
await settle(page, 300);
await page.screenshot({ path: doc("4-approvals.png") });
await tall(page, extra("approvals-full.png"));

// then a sane edit goes through, and the mail is rejected with a note
await refund.getByLabel("Edited arguments").fill(JSON.stringify({ order_id: "PC-5003", amount: 1100, reason: "Frozen items arrived thawed" }, null, 2));
await refund.getByLabel("Note").fill("Two of the three frozen items");
await refund.getByRole("button", { name: "Approve with these arguments" }).click();
await refund.waitFor({ state: "detached" });
const mail = page.locator("li[data-approval]").filter({ hasText: "send_email" });
await mail.getByLabel("Note").fill("Wait for the refund first");
await mail.getByRole("button", { name: "Reject" }).click();
await mail.waitFor({ state: "detached" });
await page.getByText("Two of the three frozen items").waitFor();
await settle(page, 300);
await tall(page, extra("approvals-answered.png"));

// run replay: the seeded large refund that was approved with an edit
await page.getByRole("link", { name: "Runs", exact: true }).first().click();
await page.waitForURL(`${BASE}/app/runs`);
await settle(page);
await tall(page, extra("runs.png"));
await page.locator("tr", { hasText: "Large refund" }).last().getByRole("link").click();
await page.waitForURL(/\/app\/runs\/run_/);
await page.getByText("Replay, call by call").waitFor();
await settle(page);
await tall(page, doc("5-run-replay.png"));

// evals
await page.goto(`${BASE}/app/evals`);
await settle(page);
await tall(page, doc("6-evals.png"));

// policy with an explained call, tools with a changed definition, try it on and off: layout checks only
await page.goto(`${BASE}/app/policy`);
await page.getByRole("button", { name: "Refund 25,000" }).click();
await page.locator("[data-explain-result]").waitFor();
const verdict = await page.locator("[data-explain-result]").innerText();
if (!verdict.includes("check 10 of 16")) throw new Error("explain did not report check 10 for a 25,000 refund");
await settle(page, 200);
await tall(page, extra("policy.png"));

await page.goto(`${BASE}/app/tools`);
await page.getByRole("button", { name: "Simulate a changed tool" }).click();
await page.getByRole("alert").waitFor();
await settle(page, 200);
await tall(page, extra("tools-changed.png"));
await page.getByRole("button", { name: "Put the original back" }).click();
await page.getByRole("button", { name: "Simulate a changed tool" }).waitFor();

await page.goto(`${BASE}/app/try`);
await page.getByRole("radio", { name: /Poisoned ticket/ }).click();
await page.getByRole("button", { name: "Run the scripted agent" }).click();
await page.getByText(/Run finished\. 3 of 6 calls reached a tool/).waitFor({ timeout: 30_000 });
await page.getByRole("radio", { name: "Checkpost off" }).click();
await page.getByRole("button", { name: "Run the scripted agent" }).click();
await page.getByText(/Run finished\. 6 of 6 calls reached a tool/).waitFor({ timeout: 30_000 });
await settle(page, 300);
await tall(page, extra("try-it.png"));

// a held call answered from the Try it page
await page.getByRole("radio", { name: /Large refund/ }).click();
await page.getByRole("radio", { name: "Checkpost on" }).click();
await page.getByRole("button", { name: "Run the scripted agent" }).click();
await page.locator('li[data-step="create_refund"]').getByRole("button", { name: "Approve" }).click({ timeout: 30_000 });
await page.locator('li[data-step="send_email"]').getByRole("button", { name: "Reject" }).click({ timeout: 30_000 });
await page.getByText(/Run finished\. 2 of 3 calls reached a tool/).waitFor({ timeout: 30_000 });
await settle(page, 300);
await tall(page, extra("try-it-held.png"));

// landing: hero, then the evals section
await page.goto(BASE);
await settle(page, 1200);
await page.screenshot({ path: doc("1-landing-hero.png") });
await reveal(page, "#evals");
await page.locator("#evals").screenshot({ path: doc("2-landing-evals.png") });
await page.goto(BASE);
await reveal(page, "body");
await page.screenshot({ path: extra("landing-full.png"), fullPage: true });

// mobile
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(BASE);
await settle(page, 1200);
await page.screenshot({ path: doc("7-mobile-landing.png") });
await reveal(page, "body");
await page.screenshot({ path: extra("mobile-landing-full.png"), fullPage: true });
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
if (overflow > 0) problems.push(`mobile landing is ${overflow}px wider than the screen`);
for (const route of ["/app", "/app/approvals", "/app/try", "/app/policy"]) {
  await page.goto(`${BASE}${route}`);
  await settle(page);
  await page.screenshot({ path: extra(`mobile${route.replace(/\//g, "-")}.png`), fullPage: true });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (wide > 0) problems.push(`mobile ${route} is ${wide}px wider than the screen`);
}

await browser.close();
await fetch(`${BASE}/api/demo/reset`, { method: "POST" });
console.log("saved 7 screenshots to docs/, the preview to public/, and layout checks to var/shots/");
if (problems.length) {
  console.log(`${problems.length} problem(s):\n  ${[...new Set(problems)].join("\n  ")}`);
  process.exit(1);
}
