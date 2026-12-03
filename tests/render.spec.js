const { test, expect } = require("@playwright/test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

// Fixture ZIP sebagai base64 agar repo tetap berisi file UTF-8 saja (snapshot
// push GitHub menolak konten biner). Isinya: manifest.json + render.html —
// template 160×240, 10 fps, 2 detik, 1 foto ("Foto contoh"), renderFrameAt
// menggambar hue berdasarkan t. Byte-nya sama dengan yang dulu dibuat oleh
// python zipfile (ZIP_DEFLATED).
const FIXTURE_ZIP_B64 =
  "UEsDBBQAAAAIANoAg10ZZgf1kAAAAM8AAAANAAAAbWFuaWZlc3QuanNvbj2OsQoCMQyGX6VkPkVFHJzlZpHbxKFcow302l6bIiK+u4kHbvm+/0/IG8jB0QBjXRWMDgt0QsQBVQ845WAZzYDVXP45Ri4vzZeVtecpqH+SYy9+e9gIeaSHZ8HdXvGeq0Y6ulYsU4qadXplblTQnX3i9CuJzAonrGOhrF31V+hFmjFFTh5u0rLNUepp+RY+X1BLAwQUAAAACADaAINdlhE8sdIBAADnAgAACwAAAHJlbmRlci5odG1sdZJdb5swFIbv8ysYU2RoKFCWdRVgpqxrpV1Mq7reTNMuHGywNcdG9iEfivLfZyBqLqrd2IZz3ud8lu++/rh/+fX04HHYyKo8n4zQqtwwIF7NibEMsN9Dc33nV6WFg2TV1XFDTCtUnhYdoVSoNk9Pgzhaa3o47gQFnt/cpt2+4Ey0HPJsOXzoLTON1LucC0qZOtVEbYk9UmE7SQ75Wur6b/E/9alMpuhlMmU4xKrKieEJin0LpGW+NwKw7wi+NwGw7wgu+2RydmXURnRQzbbEeB3XoC3+/aeY7YSiehe7ip+Zosw8TaamVzUIrYIuPJ69V8aQQyzseLv/n7vcAU6vCDPqHw3ZsBVcABAeZ543RK0x1XW/YQrilsGDZMPzy+EbDdBYBgqjPa4H271WwPYQoIyisDjLec/wdwI8NrpXNAggycKrD7dpOHfH4LSPGyHlz6FhGHErA7RwmgWKPqXzaJnOQ1RMLs+shiCN0sj1K3JtCt+o3zdNM3q7RDBaa0m9zM3Ds0TZa8uMGK1DjispWoVR7UphBl1AL2P+TryAGPSj2DMaZGF054JmrwFH+s3yDfgCaFzrc7SYRhBLplrgI+TjAHHNdxsyDbZMpuVIxo3+B1BLAQIUAxQAAAAIANoAg10ZZgf1kAAAAM8AAAANAAAAAAAAAAAAAACAAQAAAABtYW5pZmVzdC5qc29uUEsBAhQDFAAAAAgA2gCDXZYRPLHSAQAA5wIAAAsAAAAAAAAAAAAAAIABuwAAAHJlbmRlci5odG1sUEsFBgAAAAACAAIAdAAAALYCAAAAAA==";

async function fixtureZipPath() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lj-render-fixture-"));
  const file = path.join(dir, "render-template-test.zip");
  await fs.writeFile(file, Buffer.from(FIXTURE_ZIP_B64, "base64"));
  return file;
}

// 1x1 PNG merah, untuk slot foto template tes.
const RED_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

test.beforeEach(async ({ page }) => {
  await page.route("https://fonts.googleapis.com/**", (route) => route.abort());
  await page.route("https://fonts.gstatic.com/**", (route) => route.abort());
  await page.goto("/render/");
});

async function loadFixture(page) {
  await page.locator("#zip-input").setInputFiles(await fixtureZipPath());
  await expect(page.locator("#manifest-info")).toBeVisible();
  await expect(page.locator("#manifest-kv")).toContainText("Template Tes Render");
  await expect(page.locator("#manifest-kv")).toContainText("160×240");
  await expect(page.locator("#btn-render")).toBeEnabled();
}

test("render page loads and reports device capabilities", async ({ page }) => {
  await expect(page.locator("h1")).toContainText("ZIP animasi jadi MP4");
  await expect(page.locator("#cap-badges")).not.toContainText("Memeriksa");
  await expect(page.locator("#cap-badges")).toContainText("tanpa server");
  await expect(page.locator("#btn-render")).toBeDisabled();
  await expect(page.locator("#btn-preview")).toBeDisabled();
});

test("fixture ZIP loads, photo slot appears, preview runs to the end", async ({ page }) => {
  await loadFixture(page);
  await expect(page.locator(".photo-slot")).toHaveCount(1);
  await expect(page.locator(".photo-slot")).toContainText("Foto contoh");

  await page.locator(".photo-slot input[type=file]").setInputFiles({
    name: "foto.png",
    mimeType: "image/png",
    buffer: RED_PNG
  });
  await expect(page.locator(".photo-slot .ph-state.done")).toContainText("foto.png");

  await page.locator("#btn-preview").click();
  await expect(page.locator("#render-status")).toContainText("Preview selesai", { timeout: 15000 });
});

test("preview tidak muncul saat ZIP dimuat; baru muncul setelah tombol Preview ditekan", async ({ page }) => {
  await loadFixture(page);
  await expect(page.locator("#stage-frame")).toBeHidden();
  await expect(page.locator("#stage-empty")).toBeVisible();
  await expect(page.locator("#stage-empty")).toContainText("Tekan ▶ Preview");
  await page.locator("#btn-preview").click();
  await expect(page.locator("#stage-frame")).toBeVisible();
  await expect(page.locator("#stage-empty")).toBeHidden();
  await expect(page.locator("#render-status")).toContainText("Preview selesai", { timeout: 15000 });
});

test("fixture ZIP renders to a downloadable video, or reports the real engine limit", async ({ page }) => {
  await loadFixture(page);
  await page.locator(".photo-slot input[type=file]").setInputFiles({
    name: "foto.png",
    mimeType: "image/png",
    buffer: RED_PNG
  });
  await page.locator("#btn-render").click();
  // VideoEncoder H.264 tersedia di sebagian besar Chrome desktop/Android,
  // tapi tidak di semua build Chromium headless. Kedua hasil diterima,
  // asalkan salah satunya benar-benar terjadi (bukan diam tanpa status).
  await expect
    .poll(async () => {
      if (await page.locator("#render-result").isVisible()) return "done";
      const err = await page.locator("#render-error").textContent();
      if (err && err.trim()) return "error";
      return "waiting";
    }, { timeout: 120000 })
    .not.toBe("waiting");
  if (await page.locator("#render-result").isVisible()) {
    const href = await page.locator("#result-download").getAttribute("href");
    expect(href).toMatch(/^blob:/);
    const name = await page.locator("#result-download").getAttribute("download");
    expect(name).toMatch(/^tes-render_160x240_10fps\.(mp4|webm)$/);
    await expect(page.locator("#result-video")).toHaveAttribute("src", href);
  }
});

test("corrupt ZIP shows an actionable error instead of a fake success", async ({ page }) => {
  await page.locator("#zip-input").setInputFiles({
    name: "rusak.zip",
    mimeType: "application/zip",
    buffer: Buffer.from("ini bukan zip sama sekali")
  });
  await expect(page.locator("#zip-error")).not.toBeEmpty();
  await expect(page.locator("#btn-render")).toBeDisabled();
});

// ZIP dirakit di dalam halaman dengan JSZip — untuk variasi template yang
// tidak tercakup fixture base64 di atas.
async function loadInlineZip(page, manifest, renderHtml) {
  const zipB64 = await page.evaluate(async ({ manifest, renderHtml }) => {
    const zip = new JSZip();
    zip.file("manifest.json", JSON.stringify(manifest));
    zip.file("render.html", renderHtml);
    return await zip.generateAsync({ type: "base64" });
  }, { manifest, renderHtml });
  await page.locator("#zip-input").setInputFiles({
    name: "template-uji.zip",
    mimeType: "application/zip",
    buffer: Buffer.from(zipB64, "base64")
  });
}

function hueFrameScript(fnName) {
  return (
    "<!doctype html><canvas id=c width=160 height=240></canvas><script>" +
    "window." + fnName + "=function(t){var c=document.getElementById('c').getContext('2d');" +
    "c.fillStyle='hsl('+((t*20)%360)+',70%,50%)';c.fillRect(0,0,160,240);};" +
    "<\/script>"
  );
}

test("template dengan fungsi render (alias renderFrameAt) bisa di-preview", async ({ page }) => {
  await loadInlineZip(page, {
    id: "tes-alias", title: "Template Alias", entry: "render.html",
    width: 160, height: 240, fps: 10, duration: 2, photoDescriptions: []
  }, hueFrameScript("render"));
  await expect(page.locator("#manifest-info")).toBeVisible();
  await expect(page.locator("#manifest-kv")).toContainText("Template Alias");
  await expect(page.locator("#zip-error")).toBeEmpty();
  await expect(page.locator("#btn-render")).toBeEnabled();
  await page.locator("#btn-preview").click();
  await expect(page.locator("#render-status")).toContainText("Preview selesai", { timeout: 15000 });
});

test("template tanpa fungsi frame tapi punya canvas tetap di-render statis", async ({ page }) => {
  await loadInlineZip(page, {
    id: "tes-statis", title: "Template Statis", entry: "render.html",
    width: 160, height: 240, fps: 10, duration: 2, photoDescriptions: []
  },
  "<!doctype html><canvas id=c width=160 height=240></canvas><script>" +
  "var c=document.getElementById('c').getContext('2d');" +
  "c.fillStyle='red';c.fillRect(0,0,160,240);" +
  "window.setRenderPhotos=function(){};<\/script>");
  await expect(page.locator("#manifest-info")).toBeVisible();
  await expect(page.locator("#manifest-kv")).toContainText("Template Statis");
  await expect(page.locator("#zip-error")).toBeEmpty();
  await expect(page.locator("#btn-render")).toBeEnabled({ timeout: 15000 });
  await page.locator("#btn-preview").click();
  await expect(page.locator("#render-status")).toContainText("Preview selesai", { timeout: 15000 });
});

test("template tanpa setRenderPhotos tetap dimuat; foto hanya diperingatkan", async ({ page }) => {
  await loadInlineZip(page, {
    id: "tes-tanpa-foto-fn", title: "Template Tanpa Foto Fn", entry: "render.html",
    width: 160, height: 240, fps: 10, duration: 2, photoDescriptions: ["Foto contoh"]
  }, hueFrameScript("renderFrameAt"));
  await expect(page.locator("#manifest-info")).toBeVisible();
  await expect(page.locator("#zip-error")).toBeEmpty();
  await expect(page.locator("#btn-render")).toBeEnabled();
  await expect(page.locator(".photo-slot")).toHaveCount(1);
  await expect(page.locator("#render-log")).toContainText("tidak menyediakan setRenderPhotos");
});

test("template tanpa fungsi dan tanpa canvas menampilkan error yang bisa ditindaklanjuti", async ({ page }) => {
  await loadInlineZip(page, {
    id: "tes-kosong", title: "Template Kosong", entry: "render.html",
    width: 160, height: 240, fps: 10, duration: 2, photoDescriptions: []
  }, "<!doctype html><p>Halo, saya bukan template render.</p>");
  await expect(page.locator("#zip-error")).toContainText("renderFrameAt", { timeout: 15000 });
  await expect(page.locator("#zip-error")).toContainText("window.renderFrameAt = function");
  await expect(page.locator("#btn-render")).toBeDisabled();
});

test("renderFrameAt yang dideklarasikan dengan const tetap terdeteksi", async ({ page }) => {
  await loadInlineZip(page, {
    id: "tes-const", title: "Template Const", entry: "render.html",
    width: 160, height: 240, fps: 10, duration: 2, photoDescriptions: []
  },
  "<!doctype html><canvas id=c width=160 height=240></canvas><script>" +
  "const renderFrameAt=function(t){var c=document.getElementById('c').getContext('2d');" +
  "c.fillStyle='hsl('+((t*20)%360)+',70%,50%)';c.fillRect(0,0,160,240);};" +
  "window.setRenderPhotos=function(){};<\/script>");
  await expect(page.locator("#manifest-info")).toBeVisible();
  await expect(page.locator("#manifest-kv")).toContainText("Template Const");
  await expect(page.locator("#zip-error")).toBeEmpty();
  await expect(page.locator("#btn-render")).toBeEnabled();
  await page.locator("#btn-preview").click();
  await expect(page.locator("#render-status")).toContainText("Preview selesai", { timeout: 15000 });
});

test("renderFrameAt yang didefinisikan belakangan (async) tetap ditunggu", async ({ page }) => {
  await loadInlineZip(page, {
    id: "tes-lambat", title: "Template Lambat", entry: "render.html",
    width: 160, height: 240, fps: 10, duration: 2, photoDescriptions: []
  },
  "<!doctype html><canvas id=c width=160 height=240></canvas><script>" +
  "window.setRenderPhotos=function(){};" +
  "setTimeout(function(){" +
  "window.renderFrameAt=function(t){var c=document.getElementById('c').getContext('2d');" +
  "c.fillStyle='hsl('+((t*20)%360)+',70%,50%)';c.fillRect(0,0,160,240);};" +
  "},1500);<\/script>");
  await expect(page.locator("#manifest-info")).toBeVisible();
  await expect(page.locator("#manifest-kv")).toContainText("Template Lambat");
  await expect(page.locator("#zip-error")).toBeEmpty();
  await expect(page.locator("#btn-render")).toBeEnabled();
  await page.locator("#btn-preview").click();
  await expect(page.locator("#render-status")).toContainText("Preview selesai", { timeout: 15000 });
});

test("manifest di atas batas lama (600 detik, 6000 frame) diterima tanpa batasan", async ({ page }) => {
  // ZIP dirakit di dalam halaman dengan JSZip yang sama dipakai render.js —
  // durasi 600 detik dan 6000 frame dulu ditolak batas 300 detik / 18000 frame.
  const zipB64 = await page.evaluate(async () => {
    const zip = new JSZip();
    zip.file("manifest.json", JSON.stringify({
      id: "tes-tanpa-batas",
      title: "Template Tanpa Batas",
      entry: "render.html",
      width: 160,
      height: 240,
      fps: 10,
      duration: 600,
      photoDescriptions: ["Foto contoh"]
    }));
    zip.file(
      "render.html",
      "<!doctype html><canvas id=c width=160 height=240></canvas><script>" +
      "window.renderFrameAt=function(t){var c=document.getElementById('c').getContext('2d');" +
      "c.fillStyle='hsl('+((t*20)%360)+',70%,50%)';c.fillRect(0,0,160,240);};" +
      "window.setRenderPhotos=function(){};<\/script>"
    );
    return await zip.generateAsync({ type: "base64" });
  });
  await page.locator("#zip-input").setInputFiles({
    name: "tanpa-batas.zip",
    mimeType: "application/zip",
    buffer: Buffer.from(zipB64, "base64")
  });
  await expect(page.locator("#manifest-info")).toBeVisible();
  await expect(page.locator("#manifest-kv")).toContainText("Template Tanpa Batas");
  await expect(page.locator("#manifest-kv")).toContainText("10 mnt");
  await expect(page.locator("#manifest-kv")).toContainText("6.000");
  await expect(page.locator("#zip-error")).toBeEmpty();
  await expect(page.locator("#btn-render")).toBeEnabled();
});
