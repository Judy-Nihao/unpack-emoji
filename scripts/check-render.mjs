// 用本機 Chrome（headless）檢查畫面：
// 1. 手機與桌機尺寸下頁面能載入每份食物，沒有 console 錯誤或失敗的請求，並截圖
// 2. renderer 畫出的 256×256 食物，和素材包的 validation/reassembled.png 比對
// 用法：npm run check:render -- "<素材包 output 資料夾>" [截圖輸出資料夾]

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { launchBrowser, projectDir, sleep, VIEWPORTS } from "./lib/cdp.mjs";

// 通過標準，依 2026-11-29 實測值留餘裕：輪廓重疊 99.18–99.29%、平均色差 1.98–2.53/255。
// 差異來自 Canvas 與 sharp 縮放演算法不同，集中在邊緣。
const MIN_ALPHA_IOU = 99;
const MAX_MEAN_DIFF = 4;

// 在頁面中用專案的 loader 與 renderer 畫出食物，和參考圖逐像素比較（白底合成，與素材包 README 的算法相同）。
const compareExpression = (foodId, referenceBase64) => `(async () => {
  const { createBrowserLoaders, loadCatalog, loadFood } = await import("/src/loader.js");
  const { drawFood } = await import("/src/renderer.js");
  const loaders = createBrowserLoaders();
  const catalog = await loadCatalog(new URL("/assets/emoji-source/catalog.json", location.href).href, loaders);
  const food = await loadFood(catalog.find((f) => f.id === ${JSON.stringify(foodId)}), loaders);
  const size = food.definition.canvas.width;
  const makeCanvas = () => { const c = document.createElement("canvas"); c.width = c.height = size; return [c, c.getContext("2d", { willReadFrequently: true })]; };
  const [out, outCtx] = makeCanvas();
  outCtx.imageSmoothingQuality = "high";
  drawFood(outCtx, food.definition, food.images);
  const reference = new Image();
  reference.src = "data:image/png;base64,${referenceBase64}";
  await reference.decode();
  const [, refCtx] = makeCanvas();
  refCtx.drawImage(reference, 0, 0);
  const a = outCtx.getImageData(0, 0, size, size).data;
  const b = refCtx.getImageData(0, 0, size, size).data;
  let sum = 0, intersection = 0, union = 0;
  for (let i = 0; i < a.length; i += 4) {
    const aa = a[i + 3] / 255, ba = b[i + 3] / 255;
    for (let c = 0; c < 3; c += 1) sum += Math.abs(a[i + c] * aa + 255 * (1 - aa) - (b[i + c] * ba + 255 * (1 - ba)));
    const inA = a[i + 3] >= 128, inB = b[i + 3] >= 128;
    if (inA && inB) intersection += 1;
    if (inA || inB) union += 1;
  }
  return { meanDiff: sum / (size * size * 3), alphaIoU: (intersection / union) * 100, png: out.toDataURL("image/png").split(",")[1] };
})()`;

const main = async () => {
  const sourceDir = process.argv[2];
  if (!sourceDir) {
    console.error('用法：npm run check:render -- "<素材包 output 資料夾>" [截圖輸出資料夾]');
    process.exit(1);
  }
  const outDir = path.resolve(process.argv[3] ?? path.join(os.tmpdir(), "unpack-emoji-render-check"));
  await mkdir(outDir, { recursive: true });
  const catalog = JSON.parse(await readFile(path.join(projectDir, "assets/emoji-source/catalog.json"), "utf8"));
  const game = JSON.parse(await readFile(path.join(projectDir, "data/game.json"), "utf8"));

  const browser = await launchBrowser({ profileDir: path.join(outDir, "chrome-profile") });
  const { send, evaluate, waitFor, screenshot, problems } = browser;
  const failures = [];
  try {
    for (const viewport of Object.values(VIEWPORTS)) {
      await send("Emulation.setDeviceMetricsOverride", viewport);
      await send("Page.navigate", { url: browser.url });
      for (const food of catalog.foods) {
        const readyText = game.foods[food.id]?.hint ?? `${food.name}已組好`;
        await waitFor(`!!document.querySelector('[data-food-id="${food.id}"]')`, `${food.id} 按鈕`);
        await evaluate(`document.querySelector('[data-food-id="${food.id}"]').click()`);
        await waitFor(`document.querySelector("[data-status]")?.textContent === ${JSON.stringify(readyText)}`, `${viewport.name} ${food.name}`);
        await sleep(150);
        await writeFile(path.join(outDir, `${viewport.name}-${food.id}.png`), await screenshot());
      }
      console.log(`✓ ${viewport.name}（${viewport.width}×${viewport.height} @${viewport.deviceScaleFactor}x）：${catalog.foods.length} 份食物都已顯示`);
    }

    for (const food of catalog.foods) {
      const referencePath = path.join(sourceDir, food.id, "validation/reassembled.png");
      if (!existsSync(referencePath)) {
        console.log(`- ${food.id}：找不到參考圖，略過比對（${referencePath}）`);
        continue;
      }
      const reference = (await readFile(referencePath)).toString("base64");
      const { meanDiff, alphaIoU, png } = await evaluate(compareExpression(food.id, reference));
      await writeFile(path.join(outDir, `${food.id}-rendered.png`), Buffer.from(png, "base64"));
      const ok = alphaIoU >= MIN_ALPHA_IOU && meanDiff <= MAX_MEAN_DIFF;
      if (!ok) failures.push(food.id);
      console.log(`${ok ? "✓" : "✗"} ${food.id}：輪廓重疊 ${alphaIoU.toFixed(2)}%（需 ≥ ${MIN_ALPHA_IOU}），平均色差 ${meanDiff.toFixed(2)}/255（需 ≤ ${MAX_MEAN_DIFF}）`);
    }
  } finally {
    await browser.close();
  }

  console.log(problems.length ? `✗ 瀏覽器問題：\n  ${problems.join("\n  ")}` : "✓ 沒有 console 錯誤或失敗的請求");
  console.log(`截圖：${outDir}`);
  if (problems.length || failures.length) process.exit(1);
};

await main();
