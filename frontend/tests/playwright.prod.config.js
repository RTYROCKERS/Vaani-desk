// Production E2E: GitHub Pages frontend + live API. Run ONLY from the dispatch-only prod-verify workflow
// (or by the owner): BASE_URL=https://rtyrockers.github.io/Vaani-desk/ API_URL=https://<host> STAFF_PIN=… \
//   npx playwright test -c playwright.prod.config.js --trace off
// It creates synthetic intakes/tokens on the live demo DB (names start with "Prod E2E").
const { defineConfig, devices } = require("@playwright/test");

module.exports = defineConfig({
  testDir: "./prod",
  testMatch: /.*\.prod\.js/,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0, // never hammer production
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report-prod" }]],
  outputDir: "test-results-prod",
  use: {
    baseURL: (process.env.BASE_URL || "https://rtyrockers.github.io/Vaani-desk/").replace(/\/?$/, "/"),
    trace: "off",
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
});
