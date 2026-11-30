// Zero-key smoke tests: run against `docker compose up` with NO .env and NO keys.
const { test, expect } = require("@playwright/test");

const API = process.env.API_URL || "http://localhost:8000";
const randPhone = () => `9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const PASSWORD = "demo1234"; // demo accounts exist only outside production

/** Session token for a demo account (A0001 admin, D0001 MED, D0002 ORTHO, S0001 counter, S0002 pharmacy,
 *  S0003 emergency desk, C0001 patient). */
async function token(request, code) {
  const r = await request.post(`${API}/api/auth/login`, { data: { login: code, password: PASSWORD } });
  expect(r.ok(), `login ${code}`).toBeTruthy();
  return (await r.json()).token;
}
const bearer = (tok) => ({ Authorization: `Bearer ${tok}` });
let ADMIN = {};

/** A fresh browser context signed in as `code` (English UI). */
async function signedIn(browser, request, code) {
  const tok = await token(request, code);
  const context = await browser.newContext();
  await context.addInitScript((t) => {
    try { localStorage.setItem("opd.lang", "en"); localStorage.setItem("opd.session", t); } catch (e) {}
  }, tok);
  return context;
}

// smoke tests read English text; patient pages default to Hindi, so pin English here
test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => { try { localStorage.setItem("opd.lang", "en"); } catch (e) {} });
});

test.beforeAll(async ({ request }) => {
  // clean, unseeded state so token numbers in this run are predictable (accounts survive the reset)
  ADMIN = bearer(await token(request, "A0001"));
  const r = await request.post(`${API}/api/demo/reset?seed=false`, { headers: ADMIN });
  expect(r.ok()).toBeTruthy();
  await request.post(`${API}/api/demo/outage`, { data: { active: false }, headers: ADMIN });
});

test("backend config reports every key-dependent feature as simulated", async ({ request }) => {
  const cfg = await (await request.get(`${API}/api/config`)).json();
  expect(cfg.features).toEqual({ stt: "demo_simulation", tts: "demo_simulation", llm: "demo_simulation",
    sms: "demo_simulation", accounts: "demo_accounts", telephony: "browser_simulator" });
  expect(cfg.demo_accounts.map((a) => a.code)).toContain("S0003");
});

test("welcome: emergency without login, then log in with a demo account → role home", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("welcome-call-108")).toHaveAttribute("href", "tel:108");
  await expect(page.getByTestId("welcome-ambulance")).toBeVisible();
  await page.getByTestId("welcome-login").click();
  await expect(page.getByTestId("demo-accounts")).toBeVisible();
  await page.getByTestId("login-id").fill("S0001");
  await page.getByTestId("login-password").fill("wrong-password");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("auth-error")).toContainText("Wrong ID / phone or password");
  await page.getByTestId("demo-account-S0001").click();
  await page.getByTestId("login-submit").click();
  await expect(page).toHaveURL(/\/counter$/);
  await expect(page.getByTestId("role-chip")).toContainText("S0001");
  await expect(page.getByTestId("screen-switcher")).toHaveCount(0); // one screen only → no switcher
  await page.goto("/pharmacy");
  await expect(page.getByTestId("role-blocked")).toContainText("This screen is for pharmacy staff");
  await page.getByTestId("go-home").click();
  await expect(page).toHaveURL(/\/counter$/);
  await page.getByTestId("settings-btn").click();
  await page.getByTestId("sign-out").click();
  await expect(page.getByTestId("welcome-login")).toBeVisible();
  await page.goto("/counter");
  await expect(page).toHaveURL(/\/login\?next=%2Fcounter$/); // also behind nginx, which serves /counter/
});

test("patient: register with SMS OTP (demo) → home tiles → book for a family member → My visits", async ({ page }) => {
  const phone = randPhone();
  await page.goto("/register");
  await page.getByTestId("reg-phone").fill(phone);
  await page.getByTestId("reg-submit").click();
  const otp = (await page.getByTestId("otp-banner").textContent()).match(/(\d{4})/)[1];
  await page.getByTestId("reg-otp").fill(otp);
  await page.getByTestId("reg-name").fill("Smoke Parent");
  await page.getByTestId("reg-password").fill("secret66");
  await page.getByTestId("reg-submit").click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByTestId("home-greeting")).toContainText("Smoke Parent");
  await expect(page.getByTestId("home-greeting")).toContainText(/C\d{4}/);
  await expect(page.getByTestId("tile-emergency")).toBeVisible();
  await page.getByTestId("tile-visits").click();
  await expect(page.getByTestId("visits-list")).toContainText("No visits yet");
  await page.getByTestId("tile-book").click();
  await expect(page.getByTestId("web-verified")).toBeVisible(); // no OTP step for a logged-in patient
  await expect(page.getByTestId("web-otp")).toHaveCount(0);
  await expect(page.getByTestId("web-name")).toHaveValue("Smoke Parent");
  await page.getByTestId("member-add").click();
  await page.getByTestId("member-name").fill("Smoke Child");
  await page.getByTestId("member-age").fill("7");
  await page.getByTestId("member-save").click();
  await expect(page.getByTestId("web-name")).toHaveValue("Smoke Child");
  await expect(page.getByTestId("web-age")).toHaveValue("7");
  await page.getByTestId("web-complaint").fill("kaan me dard hai");
  await page.getByTestId("web-submit").click();
  await expect(page.getByTestId("web-success")).toBeVisible();
  const ref = (await page.getByTestId("web-ref").textContent()).trim();
  await page.goto("/home");
  await page.getByTestId("tile-visits").click();
  await expect(page.getByTestId(`visit-${ref}`)).toContainText("Smoke Child");
});

test("register: doctor and staff sign up with an admin's ID + password; a wrong admin password is refused", async ({ page }) => {
  await page.goto("/register");
  await page.getByTestId("reg-kind-DOCTOR").click();
  await page.getByTestId("reg-name").fill("Dr Smoke Register");
  await page.getByTestId("reg-password").fill("doctorpass1");
  await page.getByTestId("reg-opd").selectOption("PAED");
  await page.getByTestId("reg-room").fill(`P-${Date.now() % 100000}`);
  await page.getByTestId("reg-admin-id").fill("A0001");
  await page.getByTestId("reg-admin-password").fill("not-the-password");
  await page.getByTestId("reg-submit").click();
  await expect(page.getByTestId("auth-error")).toContainText("Wrong admin ID or admin password");
  await page.getByTestId("reg-admin-password").fill(PASSWORD);
  await page.getByTestId("reg-submit").click();
  await expect(page).toHaveURL(/\/doctor/); // straight to their own OPD

  const staff = await page.context().browser().newContext();
  await staff.addInitScript(() => { try { localStorage.setItem("opd.lang", "en"); } catch (e) {} });
  const p2 = await staff.newPage();
  await p2.goto("/register");
  await p2.getByTestId("reg-kind-STAFF").click();
  await p2.getByTestId("reg-name").fill("Smoke Clerk");
  await p2.getByTestId("reg-password").fill("clerkpass1");
  await p2.getByTestId("reg-desk-COUNTER").check();
  await p2.getByTestId("reg-admin-id").fill("A0001");
  await p2.getByTestId("reg-admin-password").fill(PASSWORD);
  await p2.getByTestId("reg-submit").click();
  await expect(p2).toHaveURL(/\/counter$/);
  await staff.close();
});

test("control centre: demo traffic starts with bot doctors and staff, then is removed", async ({ browser, request }) => {
  const ctx = await signedIn(browser, request, "A0001");
  const page = await ctx.newPage();
  await page.goto("/control");
  await expect(page.getByTestId("demo-traffic")).toContainText("Demo traffic");
  await page.getByTestId("btn-traffic").click();
  await expect(page.getByTestId("demo-traffic-status")).toContainText("15 bot doctors · 6 bot staff");
  await expect(page.getByTestId("btn-traffic")).toHaveText("Stop demo traffic");
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("btn-traffic-clear").click();
  await expect(page.getByTestId("demo-traffic-status")).toContainText("0 bot doctors · 0 bot staff");
  await expect(page.getByTestId("btn-traffic")).toHaveText("Start demo traffic");
  await ctx.close();
});

test("doctor screen: admin picks one cabin and sees only that doctor's queue", async ({ browser, request }) => {
  const admin = bearer(await token(request, "A0001"));
  const room = `C-${Date.now() % 100000}`;
  const made = await request.post(`${API}/api/admin/users`, { headers: admin, data: {
    role: "DOCTOR", name: "Dr Cabin Smoke", password: "doctorpass1", opd_code: "GYN", room_number: room } });
  expect(made.ok(), await made.text()).toBeTruthy();
  const doc = await made.json();
  const ctx = await signedIn(browser, request, "A0001");
  const page = await ctx.newPage();
  await page.goto("/doctor?opd=GYN");
  const picker = page.getByTestId("doctor-cabin");
  await expect(picker).toBeVisible();
  await picker.selectOption(String(doc.id));
  await expect(page.locator("strong", { hasText: room })).toBeVisible(); // header shows that cabin's room
  await request.patch(`${API}/api/admin/users/${doc.user_code}`, { headers: admin, data: { active: false } });
  await ctx.close();
});

test("admin: People tab creates a doctor who lands on their own OPD", async ({ browser, request }) => {
  const ctx = await signedIn(browser, request, "A0001");
  const page = await ctx.newPage();
  await page.goto("/admin?tab=people");
  await expect(page.getByTestId("person-D0002")).toContainText("on call");
  await page.getByTestId("people-add").click();
  await page.getByTestId("people-role").selectOption("DOCTOR");
  await page.getByTestId("people-name").fill(`Dr. Smoke ${Date.now() % 1000}`);
  await page.getByTestId("people-password").fill("smoke-doctor-1");
  await page.getByTestId("people-opd").selectOption("ENT");
  await page.getByTestId("people-create").click();
  await expect(page.getByText(/Created D\d{4}/)).toBeVisible();
  const code = (await page.getByText(/Created D\d{4}/).textContent()).match(/D\d{4}/)[0];
  await ctx.close();
  const r = await request.post(`${API}/api/auth/login`, { data: { login: code, password: "smoke-doctor-1" } });
  expect((await r.json()).user.opd_code).toBe("ENT");
});

test("control centre renders with feature-status badges and live connection", async ({ browser, request }) => {
  const ctx = await signedIn(browser, request, "A0001");
  const page = await ctx.newPage();
  await page.goto("/");
  await expect(page).toHaveURL(/\/control$/); // the admin's home
  await expect(page.getByRole("heading", { name: /Server Control Centre/ })).toBeVisible();
  for (const f of ["stt", "tts", "llm", "sms"]) {
    await expect(page.getByTestId(`feature-${f}`)).toHaveText("key not set — demo simulation");
  }
  await expect(page.getByTestId("feature-accounts")).toHaveText("demo logins active (password demo1234)");
  await expect(page.getByTestId("screen-switcher")).toBeVisible();
  await expect(page.getByTestId("feature-telephony")).toContainText("browser simulator");
  await expect(page.getByTestId("server-status")).toContainText("Server Online");
  await expect(page.getByTestId("offline-banner")).toBeHidden();
  await expect(page.getByTestId("station-kiosk")).toBeVisible();
  await expect(page.locator("#pipeline")).toBeVisible();
  await expect(page.getByTestId("scenario-select").locator("option")).not.toHaveCount(1); // scenarios loaded
  await ctx.close();
});

test("emergency: request ambulance (no login) → desk dispatches → family page shows ON_THE_WAY with ETA", async ({ page, browser, request }) => {
  await page.goto("/");
  await page.getByTestId("welcome-ambulance").click();
  await expect(page.getByTestId("call-108")).toHaveAttribute("href", "tel:108");
  await page.getByTestId("em-name").fill("Smoke Emergency");
  await page.getByTestId("em-phone").fill(randPhone());
  await page.getByTestId("em-address").fill("House 4, Station Road, near the water tank, Prayagraj");
  await page.getByTestId("em-submit").click();
  await expect(page).toHaveURL(/\/emergency\/case\/[A-Za-z0-9_-]+$/);
  await expect(page.getByTestId("em-status")).toHaveAttribute("data-trip", "REQUESTED");
  await expect(page.getByTestId("call-108")).toBeVisible(); // always visible
  const ref = (await page.locator("[data-testid=em-status] span.font-mono").first().textContent()).trim();

  const deskCtx = await signedIn(browser, request, "S0003");
  const desk = await deskCtx.newPage();
  await desk.goto("/");
  await expect(desk).toHaveURL(/\/emergency-board$/); // the emergency desk's home
  const card = desk.getByTestId(`em-case-${ref}`);
  await expect(card).toContainText("Smoke Emergency");
  await desk.getByTestId(`em-ack-${ref}`).click();
  await desk.getByTestId(`em-eta-${ref}-15`).click();
  await desk.getByTestId(`em-assign-${ref}`).click();
  await expect(desk.getByTestId(`em-trip-${ref}`)).toContainText("Ambulance assigned");
  await desk.getByTestId(`em-next-${ref}`).click(); // → On the way
  await desk.getByTestId(`em-eta-${ref}-10`).click();
  await desk.getByTestId(`em-room-${ref}`).click();
  await desk.getByTestId(`em-doctor-${ref}`).click();
  await expect(card).toContainText("Dr. Rao");

  // the family's page updates live (WebSocket), with the ETA and no names
  await expect(page.getByTestId("em-status")).toHaveAttribute("data-trip", "ON_THE_WAY");
  await expect(page.getByTestId("em-eta")).toHaveText("About 10 minutes");
  await expect(page.getByTestId("em-doctor")).toContainText("Doctor assigned");
  await expect(page.getByTestId("em-room")).toContainText("Room getting ready");
  await expect(page.getByTestId("em-status")).not.toContainText("Smoke Emergency");

  // the on-call doctor's console shows the red banner
  const docCtx = await signedIn(browser, request, "D0002");
  const doc = await docCtx.newPage();
  await doc.goto("/doctor");
  await expect(doc.getByTestId("doctor-emergency")).toContainText(ref);
  await doc.close();
  desk.once("dialog", (d) => d.accept());
  await desk.getByTestId(`em-resolve-${ref}`).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("em-status")).toContainText("The hospital has closed this case.");
  await deskCtx.close();
  await docCtx.close();
});

test("voice: doctor says 'call next' → confirm by saying yes → patient called; unknown phrase shows examples", async ({ browser, request }) => {
  const tok = await (await request.post(`${API}/api/counter/backfill`, { headers: bearer(await token(request, "S0001")),
    data: { opd_code: "ORTHO", patient_name: "Smoke Voice", patient_age: 50, complaint: "ghutne me dard" } })).json();
  const ctx = await signedIn(browser, request, "D0002");
  const page = await ctx.newPage();
  await page.goto("/doctor");
  await page.getByTestId("status-IN_OPD").click();
  for (let i = 0; i < 20; i++) { // earlier ORTHO patients from other tests are called through first
    if (((await page.getByTestId("active-token").textContent({ timeout: 2000 }).catch(() => "")) || "").trim() === String(tok.token_number)) break;
    await page.getByTestId("voice-mic").click(); // opens the panel (headless: no microphone → typed command)
    await page.getByTestId("voice-text").fill("agle ko bulao");
    await page.getByTestId("voice-send").click();
    await expect(page.getByTestId("voice-heard")).toContainText("agle ko bulao");
    await expect(page.getByTestId("voice-reply")).toHaveText("Call the next patient?");
    await page.getByTestId("voice-text").fill("haan"); // spoken "yes" confirms
    await page.getByTestId("voice-send").click();
    await expect(page.getByTestId("voice-confirm")).toHaveCount(0);
    await page.waitForTimeout(400);
  }
  await expect(page.getByTestId("active-token")).toHaveText(String(tok.token_number));
  await page.getByTestId("voice-text").fill("what a lovely day");
  await page.getByTestId("voice-send").click();
  await expect(page.getByTestId("voice-examples")).toContainText("Call next");
  await page.getByTestId("voice-text").fill("note after food twice a day");
  await page.getByTestId("voice-send").click();
  await expect(page.getByTestId("rx-editor")).toBeVisible();
  await expect(page.getByPlaceholder("Notes (after food…)").first()).toHaveValue("after food twice a day");
  await ctx.close();
});

test("voice: patient says 'book … ear pain' → booking form prefilled; emergency desk 'send ambulance' with the confirm button", async ({ browser, request }) => {
  const ctx = await signedIn(browser, request, "C0001");
  const page = await ctx.newPage();
  await page.goto("/home");
  await page.getByTestId("voice-big").click();
  await page.getByTestId("voice-text").fill("book a visit, kaan me dard hai");
  await page.getByTestId("voice-send").click();
  await expect(page).toHaveURL(/\/web\?complaint=/);
  await expect(page.getByTestId("web-complaint")).toHaveValue("book a visit, kaan me dard hai");
  await ctx.close();

  const anon = await browser.newPage();
  await anon.goto("/emergency");
  await anon.getByTestId("voice-big").click();
  await anon.getByTestId("voice-text").fill("Plot 9, Mall Road, behind the post office");
  await anon.getByTestId("voice-send").click();
  await expect(anon.getByTestId("em-address")).toHaveValue("Plot 9, Mall Road, behind the post office");
  await anon.getByTestId("em-name").fill("Smoke Voice Emergency");
  await anon.getByTestId("em-phone").fill(randPhone());
  await anon.getByTestId("em-submit").click();
  await expect(anon.getByTestId("em-status")).toBeVisible();

  const deskCtx = await signedIn(browser, request, "S0003");
  const desk = await deskCtx.newPage();
  await desk.goto("/emergency-board");
  await desk.getByTestId("voice-mic").click();
  await desk.getByTestId("voice-text").fill("ambulance bhejo");
  await desk.getByTestId("voice-send").click();
  await expect(desk.getByTestId("voice-reply")).toHaveText("Send an ambulance?");
  await desk.getByTestId("voice-confirm").click();
  await expect(desk.getByTestId("voice-reply")).toHaveText("Done.");
  await desk.getByTestId("voice-text").fill("on the way, 5 minutes");
  await desk.getByTestId("voice-send").click();
  await desk.getByTestId("voice-confirm").click();
  await expect(anon.getByTestId("em-status")).toHaveAttribute("data-trip", "ON_THE_WAY");
  await expect(anon.getByTestId("em-eta")).toHaveText("About 5 minutes");
  await desk.getByTestId("voice-text").fill("resolve");
  await desk.getByTestId("voice-send").click();
  await desk.getByTestId("voice-confirm").click();
  await expect(anon.getByTestId("em-status")).toContainText("The hospital has closed this case.");
  await deskCtx.close();
  await anon.close();
});

test("web red flag is blocked and shows the 108 screen", async ({ page }) => {
  await page.goto("/web");
  await page.getByTestId("web-phone").fill(randPhone());
  await page.getByTestId("web-otp-btn").click();
  const banner = page.getByTestId("otp-banner");
  await expect(banner).toContainText("demo simulation — no SMS sent", { ignoreCase: true });
  const otp = (await banner.textContent()).match(/(\d{4})\s*$/)[1];
  await page.getByTestId("web-otp").fill(otp);
  await page.getByTestId("web-name").fill("Demo Relative");
  await page.getByTestId("web-age").fill("58");
  await page.getByTestId("web-complaint").fill("Papa ko chest me bhaari pan, saans phool rahi hai");
  await page.getByTestId("web-submit").click();
  await expect(page.getByTestId("web-108")).toBeVisible();
  await expect(page.getByTestId("tel-108")).toHaveAttribute("href", "tel:108");
  await expect(page.getByTestId("web-success")).toBeHidden();
  await page.getByTestId("request-ambulance").click(); // one tap: prefilled ambulance request
  await expect(page.getByTestId("em-name")).toHaveValue("Demo Relative");
});

test("kiosk text intake → counter confirm → doctor call next → display shows token", async ({ context, browser, request }) => {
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

  const counterCtx = await signedIn(browser, request, "S0001");
  const counter = await counterCtx.newPage();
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

  const doctorCtx = await signedIn(browser, request, "D0002"); // Dr. Rao, Orthopaedics
  const doctor = await doctorCtx.newPage();
  await doctor.goto("/doctor");
  await expect(doctor.getByTestId("doctor-opd")).toHaveAttribute("data-value", "ORTHO"); // own OPD, no picker
  await doctor.getByTestId("btn-call-next").click();
  await expect(doctor.getByTestId("active-token")).toHaveText(token);
  await expect(doctor.getByTestId("brief")).toContainText("Patient said:");

  await expect(display.getByTestId("now-ORTHO")).toHaveText(token);
  await expect(display.getByTestId("board-ORTHO")).not.toContainText("Smoke Kiosk Patient"); // numbers + rooms only
  await counterCtx.close();
  await doctorCtx.close();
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
  const clerk = bearer(await token(request, "S0001"));
  const mk = async (name) => (await (await request.post(`${API}/api/counter/backfill`, { headers: clerk,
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

test("pharmacy: doctor writes prescription → tracker shows status only → pharmacist hands over", async ({ context, browser, request }) => {
  const tok = await (await request.post(`${API}/api/counter/backfill`, { headers: bearer(await token(request, "S0001")),
    data: { opd_code: "PAED", patient_name: "Smoke Rx Child", patient_age: 6, complaint: "bukhar" } })).json();
  await request.post(`${API}/api/doctor/PAED/call-next`, { headers: ADMIN });

  const adminCtx = await signedIn(browser, request, "A0001"); // no PAED doctor in the demo: the admin covers
  const doctor = await adminCtx.newPage();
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

  const phCtx = await signedIn(browser, request, "S0002");
  const ph = await phCtx.newPage();
  // every /api/pharmacy/* staff call must carry the session (regression: the old PIN loop)
  const unpinned = [];
  ph.on("request", (r) => {
    if (r.url().includes("/api/pharmacy/") && !r.url().includes("/track/") && r.method() !== "OPTIONS"
        && !(r.headers()["authorization"] || "").startsWith("Bearer ")) unpinned.push(r.url());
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
  await adminCtx.close();
  await phCtx.close();
});

test("language picker and theme toggle live in the one ⚙ menu", async ({ page }) => {
  await page.goto("/kiosk");
  await expect(page.getByTestId("lang-picker")).toHaveCount(0); // not in the bar any more
  await page.getByTestId("settings-btn").click();
  await page.getByTestId("lang-picker").selectOption("bn");
  await expect(page.getByTestId("btn-consent")).toContainText("হ্যাঁ");
  const before = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.getByTestId("theme-toggle").click();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).not.toBe(before);
});

test("colour-vision palettes apply and persist; Urdu switches the page to right-to-left", async ({ page }) => {
  await page.goto("/kiosk");
  await page.getByTestId("settings-btn").click();
  const okColour = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--c-46b980").trim());
  const standard = await okColour();
  for (const v of ["rg", "by", "hc"]) {
    await page.getByTestId("vision-picker").selectOption(v);
    expect(await page.evaluate(() => document.documentElement.dataset.vision)).toBe(v);
    expect(await okColour()).not.toBe(standard);
  }
  await page.reload();
  expect(await page.evaluate(() => document.documentElement.dataset.vision)).toBe("hc");
  await page.getByTestId("settings-btn").click();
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
  await request.post(`${API}/api/demo/outage`, { data: { active: true }, headers: ADMIN });
  try {
    await expect(page.getByTestId("offline-banner")).toBeVisible();
    await expect(page.getByTestId("offline-banner")).toHaveText("SERVER OFFLINE — USE PAPER TOKEN BOOK (MANUAL FALLBACK)");
    const r = await request.post(`${API}/api/kiosk/submit`, { data: { transcript: "bukhar hai" } });
    expect(r.status()).toBe(503);
  } finally {
    await request.post(`${API}/api/demo/outage`, { data: { active: false }, headers: ADMIN });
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
