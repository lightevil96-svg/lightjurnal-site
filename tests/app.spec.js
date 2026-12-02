const { test, expect } = require("@playwright/test");

test.beforeEach(async ({ page }) => {
  await page.route("https://fonts.googleapis.com/**", route => route.abort());
  await page.route("https://fonts.gstatic.com/**", route => route.abort());
  await page.goto("/");
});

test("homepage is the render tool", async ({ page }) => {
  await expect(page).toHaveTitle(/Render Animasi/);
  await expect(page.locator("h1")).toContainText("ZIP animasi jadi MP4");
  await expect(page.locator("#dropzone")).toBeVisible();
  await expect(page.locator("#zip-input")).toBeAttached();
  await expect(page.locator("#btn-render")).toBeDisabled();
  await expect(page.locator("#btn-preview")).toBeDisabled();
  await expect(page.locator("#cap-badges")).not.toBeEmpty();
});

test("homepage exposes render metadata and no journal UI", async ({ page }) => {
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /Render Animasi.*MP4/i);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://lightjurnal.my.id/");
  await expect(page.locator("body")).not.toContainText("Trading journal");
  await expect(page.locator("body")).not.toContainText("Catat Trade");
  await expect(page.locator("#page-title")).toHaveCount(0);
});

test("render page at /render/ still loads the same tool", async ({ page }) => {
  await page.goto("/render/");
  await expect(page).toHaveTitle(/Render Animasi/);
  await expect(page.locator("h1")).toContainText("ZIP animasi jadi MP4");
  await expect(page.locator("#dropzone")).toBeVisible();
  await expect(page.locator("#btn-render")).toBeDisabled();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://lightjurnal.my.id/render/");
});

test("render tool explains the client-side model", async ({ page }) => {
  await expect(page.locator("#faq-title")).toContainText("Cara kerja");
  await expect(page.locator("body")).toContainText("Tidak ada server");
  await expect(page.locator("#opt-scale")).toBeVisible();
  await expect(page.locator("#opt-quality")).toBeVisible();
});
