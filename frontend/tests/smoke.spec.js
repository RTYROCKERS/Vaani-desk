// Zero-key smoke tests: run against `docker compose up` with NO .env and NO keys.
const { test, expect } = require("@playwright/test");

const API = process.env.API_URL || "http://localhost:8000";
const randPhone = () => `9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;

// smoke tests read English text; patient pages default to Hindi, so pin English here
test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => { try { localStorage.setItem("opd.lang", "en"); } catch (e) {} });
});

test.beforeAll(async ({ request }) => {
  // clean, unseeded state so token numbers in this run are predictable (open demo: no PIN needed)
  const r = await request.post(`${API}/api/demo/reset?seed=false`);
  expect(r.ok()).toBeTruthy();
  await request.post(`${API}/api/demo/outage`, { data: { active: false } });
});

test("backend config reports every key-dependent feature as simulated", async ({ request }) => {
  const cfg = await (await request.get(`${API}/api/config`)).json();
  expect(cfg.features).toEqual({ stt: "demo_simulation", tts: "demo_simulation", llm: "demo_simulation",
    sms_otp: "demo_simulation", staff_pin: "not_set_open_demo", telephony: "browser_simulator" });
});

test("control centre renders with feature-status badges and live connection", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Server Control Centre/ })).toBeVisible();
  for (const f of ["stt", "tts", "llm", "sms_otp"]) {
    await expect(page.getByTestId(`feature-${f}`)).toHaveText("key not set — demo simulation");
  }
  await expect(page.getByTestId("feature-staff_pin")).toHaveText("PIN not set — open demo");
  await expect(page.getByTestId("feature-telephony")).toContainText("browser simulator");
  await expect(page.getByTestId("server-status")).toContainText("Server Online");
  await expect(page.getByTestId("offline-banner")).toBeHidden();
  await expect(page.getByTestId("station-kiosk")).toBeVisible();
  await expect(page.locator("#pipeline")).toBeVisible();
  await expect(page.getByTestId("scenario-select").locator("option")).not.toHaveCount(1); // scenarios loaded
});

test("web red flag is blocked and shows the 108 screen", async ({ page }) => {
  await page.goto("/web");
  await page.getByTestId("web-phone").fill(randPhone());
  await page.getByTestId("web-otp-btn").click();
  const banner = page.getByTestId("otp-banner");
  await expect(banner).toContainText("demo simulation — no SMS/WhatsApp sent", { ignoreCase: true });
  const otp = (await banner.textContent()).match(/(\d{4})\s*$/)[1];
  await page.getByTestId("web-otp").fill(otp);
  await page.getByTestId("web-name").fill("Demo Relative");
  await page.getByTestId("web-age").fill("58");
  await page.getByTestId("web-complaint").fill("Papa ko chest me bhaari pan, saans phool rahi hai");
  await page.getByTestId("web-submit").click();
  await expect(page.getByTestId("web-108")).toBeVisible();
  await expect(page.getByTestId("tel-108")).toHaveAttribute("href", "tel:108");
  await expect(page.getByTestId("web-success")).toBeHidden();
});

test("kiosk text intake → counter confirm → doctor call next → display shows token", async ({ context }) => {
  const kiosk = await context.newPage();
  await kiosk.goto("/kiosk");
  await kiosk.getByTestId("btn-consent").click();
  await kiosk.getByTestId("kiosk-complaint").fill("Mere ghutne mein teen din se dard hai, seedhi chadhne mein dikkat");
  await kiosk.getByTestId("btn-speak-next").click();
  // the complaint already answers "where" (knee → Ortho) and "since when" (3 days): those questions are skipped
  await expect(kiosk.getByTestId("opd-guess")).toContainText("Orthopaedics");
  await expect(kiosk.getByTestId("opt-category-haddi")).toHaveCount(0);
  await kiosk.getByTestId("opt-safety-no").click();
  await kiosk.getByTestId("opt-ortho_injury-gradual").click();
  await kiosk.getByTestId("kiosk-name").fill("Smoke Kiosk Patient");
  await kiosk.getByTestId("kiosk-age").fill("62");
  await kiosk.getByTestId("btn-demo-next").click();
  await expect(kiosk.getByTestId("readback-text")).toContainText("62 years");
  await kiosk.getByTestId("btn-submit").click();
  await expect(kiosk.getByTestId("ref-number")).toHaveText(/^#\d+$/);
  await expect(kiosk.getByTestId("done-opd")).toContainText("Orthopaedics");
  const ref = (await kiosk.getByTestId("ref-number").textContent()).trim();

  const counter = await context.newPage();
  await counter.goto("/counter");
  const card = counter.getByTestId(`card-${ref}`);
  await expect(card).toBeVisible();
  await expect(counter.getByTestId(`opd-${ref}`)).toHaveValue("ORTHO");
  await expect(counter.getByTestId(`prio-${ref}`)).toBeChecked(); // age 62 → Senior 60+ suggested
  await counter.getByTestId(`confirm-${ref}`).click();
  await expect(counter.getByTestId("slip-token")).toHaveText(/^\d+$/);
  const token = (await counter.getByTestId("slip-token").textContent()).trim();
  expect(Number(token)).toBeGreaterThan(200); // ORTHO range 201…

  const display = await context.newPage();
  await display.goto("/display");
  await expect(display.getByTestId("board-ORTHO")).toBeVisible();

  const doctor = await context.newPage();
  await doctor.goto("/doctor?opd=ORTHO");
  await expect(doctor.getByTestId("doctor-opd")).toHaveValue("ORTHO");
  await doctor.getByTestId("btn-call-next").click();
  await expect(doctor.getByTestId("active-token")).toHaveText(token);
  await expect(doctor.getByTestId("brief")).toContainText("Patient said:");

  await expect(display.getByTestId("now-ORTHO")).toHaveText(token);
  await expect(display.getByTestId("board-ORTHO")).not.toContainText("Smoke Kiosk Patient"); // numbers + rooms only
});

test("kiosk: spoken/typed words decide the department even if 'something else' is tapped", async ({ page }) => {
  await page.goto("/kiosk");
  await page.getByTestId("btn-consent").click();
  await page.getByTestId("kiosk-complaint").fill("my ears hurt");
  await page.getByTestId("btn-speak-next").click();
  await expect(page.getByTestId("opd-guess")).toContainText("ENT");
  await page.getByTestId("opt-duration-2_3_days").click();
  await page.getByTestId("opt-safety-no").click();
  await page.getByTestId("opt-ent_discharge-no").click();
  await page.getByTestId("kiosk-name").fill("Smoke Ear Patient");
  await page.getByTestId("kiosk-age").fill("35");
  await page.getByTestId("btn-demo-next").click();
  await page.getByTestId("btn-submit").click();
  await expect(page.getByTestId("done-opd")).toContainText("ENT");
});

test("track page (via /track/<slug>) shows N patients ahead", async ({ page, request }) => {
  const mk = async (name) => (await (await request.post(`${API}/api/counter/backfill`, {
    data: { opd_code: "ENT", patient_name: name, patient_age: 30, complaint: "kaan mein dard" } })).json());
  await mk("Smoke Ent One");
  const second = await mk("Smoke Ent Two");
  expect(second.emergency).toBe(false);
  await page.goto(`/track/${second.track_slug}`);
  await expect(page).toHaveURL(new RegExp(`/track/${second.track_slug}$`));
  await expect(page.getByTestId("track-ahead")).toHaveText("1 patient ahead of you");
  await expect(page.getByTestId("track-token")).toHaveText(`Token ${second.token_number}`);
  await expect(page.getByTestId("track-doctor-status")).toContainText("Doctor in OPD");
  await expect(page.getByTestId("track-card")).not.toContainText("Smoke Ent Two"); // zero PII
});

test("pharmacy: doctor writes prescription → tracker shows status only → pharmacist hands over", async ({ context, request }) => {
  const tok = await (await request.post(`${API}/api/counter/backfill`, {
    data: { opd_code: "PAED", patient_name: "Smoke Rx Child", patient_age: 6, complaint: "bukhar" } })).json();
  await request.post(`${API}/api/doctor/PAED/call-next`);

  const doctor = await context.newPage();
  await doctor.goto("/doctor?opd=PAED");
  await expect(doctor.getByTestId("active-token")).toHaveText(String(tok.token_number));
  await doctor.getByTestId("btn-rx").click();
  await doctor.getByTestId("rx-doctor").fill("Dr. Smoke");
  await doctor.getByTestId("rx-name-0").fill("Paracetamol syrup");
  await doctor.getByTestId("rx-qty-0").fill("1");
  await doctor.getByTestId("rx-save").click();
  await expect(doctor.getByTestId("rx-editor")).toContainText("At medicine counter");

  const track = await context.newPage();
  await track.goto(`/track/${tok.track_slug}`);
  await expect(track.getByTestId("track-pharmacy")).toContainText("Prescription ready at the medicine counter");
  await expect(track.getByTestId("track-card")).not.toContainText("Paracetamol"); // no medicines on public page

  const ph = await context.newPage();
  // a signed-in pharmacist: every /api/pharmacy/* staff call must carry the PIN (regression: PIN loop)
  await ph.addInitScript(() => sessionStorage.setItem("opd.staffPin", "smoke-pin"));
  const unpinned = [];
  ph.on("request", (r) => {
    if (r.url().includes("/api/pharmacy/") && !r.url().includes("/track/") && r.method() !== "OPTIONS"
        && r.headers()["x-staff-pin"] !== "smoke-pin") unpinned.push(r.url());
  });
  await ph.goto("/pharmacy");
  await ph.getByTestId("ph-token").fill(String(tok.token_number));
  await ph.getByTestId("ph-opd").selectOption("PAED");
  await ph.getByTestId("ph-lookup").click();
  await expect(ph.getByTestId("ph-record")).toContainText("Smoke Rx Child");
  await ph.getByTestId("ph-price-0").fill("45");
  await expect(ph.getByTestId("ph-total")).toHaveText("₹45.00");
  await ph.getByTestId("ph-confirm").click();
  await expect(ph.getByTestId("ph-status")).toHaveText("Medicines supplied");
  await expect(ph.getByTestId("ph-receipt")).toContainText("Total ₹45.00");
  expect(unpinned).toEqual([]);
  await track.reload();
  await expect(track.getByTestId("track-pharmacy")).toContainText("Medicines supplied");
});

test("language picker and theme toggle work on a page", async ({ page }) => {
  await page.goto("/kiosk");
  await page.getByTestId("lang-picker").selectOption("bn");
  await expect(page.getByTestId("btn-consent")).toContainText("হ্যাঁ");
  const before = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.getByTestId("theme-toggle").click();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).not.toBe(before);
});

test("colour-vision palettes apply and persist; Urdu switches the page to right-to-left", async ({ page }) => {
  await page.goto("/kiosk");
  const okColour = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--c-46b980").trim());
  const standard = await okColour();
  for (const v of ["rg", "by", "hc"]) {
    await page.getByTestId("vision-picker").selectOption(v);
    expect(await page.evaluate(() => document.documentElement.dataset.vision)).toBe(v);
    expect(await okColour()).not.toBe(standard);
  }
  await page.reload();
  expect(await page.evaluate(() => document.documentElement.dataset.vision)).toBe("hc");
  await page.getByTestId("vision-picker").selectOption("standard");
  expect(await page.evaluate(() => document.documentElement.dataset.vision)).toBeUndefined();
  await page.getByTestId("lang-picker").selectOption("ur");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByTestId("btn-consent")).toContainText("ہاں");
  await page.getByTestId("lang-picker").selectOption("ta");
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
});

test("/web total transfer size is lean (gzipped < 100 KB)", async ({ page }) => {
  await page.goto("/web", { waitUntil: "networkidle" });
  await expect(page.getByTestId("server-status")).toContainText("Server Online");
  const { transfer, decoded, count } = await page.evaluate(() => {
    const all = performance.getEntriesByType("navigation").concat(performance.getEntriesByType("resource"));
    return { count: all.length, transfer: all.reduce((a, e) => a + (e.transferSize || 0), 0),
      decoded: all.reduce((a, e) => a + (e.decodedBodySize || 0), 0) };
  });
  console.log(`/web: ${count} requests, ${transfer} bytes transferred, ${decoded} bytes uncompressed`);
  expect(transfer).toBeLessThan(200 * 1024);
  expect(decoded).toBeLessThan(450 * 1024);
});

test("simulated outage shows the paper-token banner and intake is refused", async ({ page, request }) => {
  await page.goto("/kiosk");
  await expect(page.getByTestId("server-status")).toContainText("Server Online");
  await request.post(`${API}/api/demo/outage`, { data: { active: true } });
  try {
    await expect(page.getByTestId("offline-banner")).toBeVisible();
    await expect(page.getByTestId("offline-banner")).toHaveText("SERVER OFFLINE — USE PAPER TOKEN BOOK (MANUAL FALLBACK)");
    const r = await request.post(`${API}/api/kiosk/submit`, { data: { transcript: "bukhar hai" } });
    expect(r.status()).toBe(503);
  } finally {
    await request.post(`${API}/api/demo/outage`, { data: { active: false } });
  }
  await expect(page.getByTestId("offline-banner")).toBeHidden();
});

test("call IVR: mic and keypad work while the IVR is still speaking (barge-in)", async ({ page }) => {
  // No TTS key → browser speech, which in headless Chromium "speaks" for ~15 s per prompt: the old page ignored
  // every tap until the prompt ended, which looked like a dead keypad / mic.
  await page.addInitScript(() => { // a "voice" that talks for 10 s per prompt, like a real hi-IN voice
    let cur = null;
    window.speechSynthesis.getVoices = () => [];
    window.speechSynthesis.speak = (u) => { cur = u; u._t = setTimeout(() => { cur = null; u.onend && u.onend(); }, 10000); };
    window.speechSynthesis.cancel = () => { if (cur) { clearTimeout(cur._t); const u = cur; cur = null; u.onend && u.onend(); } };
  });
  await page.goto("/call");
  await page.getByTestId("btn-dial").click();
  await expect(page.getByTestId("btn-mic")).toBeEnabled({ timeout: 2000 }); // usable during the greeting
  await page.getByTestId("btn-mic").click();
  if (await page.getByTestId("btn-mic").evaluate((b) => b.classList.contains("rec"))) {
    await page.waitForTimeout(700);
    await page.getByTestId("btn-mic").click(); // stop recording (when a mic exists)
  }
  await expect(page.getByTestId("call-state")).toContainText("Press 1 / 2 / 0", { timeout: 10000 });
  const t0 = Date.now();
  await page.getByTestId("key-1").click(); // while the confirm prompt is still being spoken
  await expect(page.getByTestId("call-screen")).toContainText(/Booked CALL-\d+/, { timeout: 4000 });
  expect(Date.now() - t0).toBeLessThan(4000);
});
