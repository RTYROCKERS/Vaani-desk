// Live E2E against GitHub Pages + the production API (see playwright.prod.config.js). Never run on push.
const { test, expect } = require("@playwright/test");

const API = (process.env.API_URL || "").replace(/\/$/, "");
const LOGIN = process.env.VERIFY_LOGIN || "A0001";
const PASSWORD = process.env.VERIFY_PASSWORD || "";
const AI_DOWN_OK = process.env.ALLOW_AI_DOWN === "true";
// Production never shows a demo OTP, and "Send OTP" texts the number for real: the /web test runs only with
// VERIFY_PHONE (your own number) and then checks the 108 path; the booking itself needs an on-screen demo OTP.
const VERIFY_PHONE = process.env.VERIFY_PHONE || "";
async function demoOtp(page) {
  await page.getByTestId("web-otp-btn").click();
  const text = (await page.getByTestId("otp-banner").textContent({ timeout: 10000 }).catch(() => "")) || "";
  const m = text.match(/(\d{4})\s*$/);
  return m ? m[1] : null;
}
let TOKEN = "";
// an ADMIN session (passes every role check), injected like a real login would store it
const withSession = async (page) => page.addInitScript((t) => { localStorage.setItem("opd.session", t); }, TOKEN);

test.beforeAll(async ({ request }) => {
  expect(API, "API_URL must be set").toMatch(/^https?:\/\//);
  expect(PASSWORD, "VERIFY_PASSWORD must be set").not.toBe("");
  const r = await request.post(`${API}/api/auth/login`, { data: { login: LOGIN, password: PASSWORD } });
  expect(r.ok(), "admin login").toBeTruthy();
  TOKEN = (await r.json()).token;
});

test("Pages control centre: online, production badges, no console errors", async ({ page }) => {
  await withSession(page);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto("./control");
  await expect(page.getByRole("heading", { name: /Server Control Centre/ })).toBeVisible();
  await expect(page.getByTestId("server-status")).toContainText("Server Online");
  await expect(page.getByTestId("offline-banner")).toBeHidden();
  await expect(page.getByTestId("feature-accounts")).toHaveAttribute("data-value", "ready");
  for (const f of ["stt", "tts", "llm"]) {
    const v = await page.getByTestId(`feature-${f}`).getAttribute("data-value");
    console.log(`feature ${f}: ${v}`);
    if (!AI_DOWN_OK) expect(v).toBe("live");
  }
  expect(errors.filter((e) => !/401|Please log in/.test(e))).toEqual([]);
});

test("counter sends a logged-out user to the login screen, then opens after login", async ({ page }) => {
  await page.goto("./counter");
  await expect(page.getByTestId("login-id")).toBeVisible();
  await expect(page.getByTestId("demo-accounts")).toHaveCount(0); // never in production
  await page.getByTestId("login-id").fill(LOGIN);
  await page.getByTestId("login-password").fill(PASSWORD);
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("intake-list")).toBeVisible();
  await expect(page.getByTestId("server-status")).toContainText("Server Online"); // WSS /ws/counter?token
});

test("kiosk → counter confirm → doctor call next → display + brief", async ({ context }) => {
  const kiosk = await context.newPage();
  await kiosk.goto("./kiosk.html");
  await kiosk.getByTestId("btn-consent").click();
  await kiosk.getByTestId("kiosk-complaint").fill("Mere ghutne mein teen din se dard hai, seedhi chadhne mein dikkat");
  await kiosk.getByTestId("btn-speak-next").click();
  // voice-first kiosk: the complaint already answers "where" (knee → Ortho) and "since when" (3 days)
  await expect(kiosk.getByTestId("opd-guess")).toContainText("Orthopaedics");
  await kiosk.getByTestId("opt-safety-no").click();
  await kiosk.getByTestId("opt-ortho_injury-gradual").click();
  await kiosk.getByTestId("kiosk-name").fill("Prod E2E Kiosk");
  await kiosk.getByTestId("kiosk-age").fill("62");
  await kiosk.getByTestId("btn-demo-next").click();
  await kiosk.getByTestId("btn-submit").click();
  await expect(kiosk.getByTestId("ref-number")).toHaveText(/^#\d+$/);
  const ref = (await kiosk.getByTestId("ref-number").textContent()).trim();
  await expect(kiosk.getByTestId("done-opd")).toContainText("Orthopaedics");

  const counter = await context.newPage();
  await withSession(counter);
  await counter.goto("./counter.html");
  await expect(counter.getByTestId(`card-${ref}`)).toBeVisible();
  await counter.getByTestId(`opd-${ref}`).selectOption("ORTHO");
  const t0 = Date.now();
  await counter.getByTestId(`confirm-${ref}`).click();
  await expect(counter.getByTestId("slip-token")).toHaveText(/^\d+$/);
  console.log(`token issued in the browser in ${Date.now() - t0} ms`);
  const token = (await counter.getByTestId("slip-token").textContent()).trim();

  const display = await context.newPage();
  await display.goto("./display.html");
  await expect(display.getByTestId("board-ORTHO")).toBeVisible();

  const doctor = await context.newPage();
  await withSession(doctor);
  await doctor.goto("./doctor.html?opd=ORTHO");
  await expect(doctor.getByTestId("doctor-opd")).toHaveValue("ORTHO");
  await doctor.getByTestId("status-IN_OPD").click();
  for (let i = 0; i < 40; i++) { // patients ahead of ours are called + completed (live demo queue)
    await doctor.getByTestId("btn-call-next").click();
    await doctor.waitForTimeout(600);
    if (((await doctor.getByTestId("active-token").textContent({ timeout: 5000 }).catch(() => "")) || "").trim() === token) break;
  }
  await expect(doctor.getByTestId("active-token")).toHaveText(token);
  await expect(doctor.getByTestId("brief")).toContainText("Patient said:");
  console.log("doctor brief:", (await doctor.getByTestId("brief").textContent()).replace(/\s+/g, " ").slice(0, 200));
  await expect(display.getByTestId("now-ORTHO")).toHaveText(token);
  await expect(display.getByTestId("board-ORTHO")).not.toContainText("Prod E2E Kiosk");
  await doctor.getByTestId("btn-complete").click();
});

test("web booking → tracker page (zero PII), and 108 blocker", async ({ page }) => {
  test.skip(!VERIFY_PHONE, "set VERIFY_PHONE (your own number): Send OTP sends a real SMS");
  await page.goto("./web.html");
  await page.getByTestId("web-phone").fill(VERIFY_PHONE);
  const otp = await demoOtp(page);
  if (otp) {
    await page.getByTestId("web-otp").fill(otp);
    await page.getByTestId("web-name").fill("Prod E2E Web");
    await page.getByTestId("web-age").fill("30");
    await page.getByTestId("web-complaint").fill("kaan mein dard hai do din se");
    await page.getByTestId("web-submit").click();
    await expect(page.getByTestId("web-success")).toBeVisible();
    const href = await page.getByTestId("web-track-link").getAttribute("href");
    expect(href).toMatch(/track\.html\?s=/);
    await page.goto("./track.html?s=" + new URL(href).searchParams.get("s"));
    await expect(page.getByTestId("track-card")).toBeVisible();
    await expect(page.getByTestId("track-card")).not.toContainText("Prod E2E Web");
  }

  await page.goto("./web.html");
  await page.getByTestId("web-phone").fill(VERIFY_PHONE);
  const otp2 = await demoOtp(page);
  await page.getByTestId("web-otp").fill(otp2 || "0000"); // a red flag is blocked to 108 even with a bad OTP
  await page.getByTestId("web-name").fill("Prod E2E Web");
  await page.getByTestId("web-age").fill("58");
  await page.getByTestId("web-complaint").fill("Papa ko chest me bhaari pan, saans phool rahi hai");
  await page.getByTestId("web-submit").click();
  await expect(page.getByTestId("web-108")).toBeVisible();
});

test("display TTS: server WAV (Piper) or browser fallback", async ({ page }) => {
  await page.goto("./display.html");
  const res = await page.evaluate(async (api) => {
    const t0 = performance.now();
    const r = await fetch(api + "/api/tts", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "टोकन नंबर दो सौ एक, कमरा नंबर बारह।" }) });
    return { status: r.status, type: r.headers.get("content-type"), fallback: r.headers.get("x-tts-fallback"),
      ms: Math.round(performance.now() - t0), bytes: (await r.arrayBuffer()).byteLength };
  }, API);
  console.log("TTS from the Pages origin:", JSON.stringify(res));
  if (AI_DOWN_OK) expect([200, 204]).toContain(res.status);
  else expect(res.status).toBe(200);
});
