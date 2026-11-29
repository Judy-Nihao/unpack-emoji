// 用本機 Chrome（headless，經 DevTools Protocol）檢查畫面：
// 1. 手機與桌機尺寸下頁面能載入每份食物，沒有 console 錯誤或失敗的請求，並截圖
// 2. renderer 畫出的 256×256 食物，和素材包的 validation/reassembled.png 比對
// 用法：npm run check:render -- "<素材包 output 資料夾>" [截圖輸出資料夾]

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 5199;
const CDP_PORT = 9333;

// 通過標準，依 2026-11-29 實測值留餘裕：輪廓重疊 99.18–99.29%、平均色差 1.98–2.53/255。
// 差異來自 Canvas 與 sharp 縮放演算法不同，集中在邊緣。
const MIN_ALPHA_IOU = 99;
const MAX_MEAN_DIFF = 4;

const VIEWPORTS = [
  { name: "mobile", width: 390, height: 844, deviceScaleFactor: 3, mobile: true },
  { name: "desktop", width: 1280, height: 860, deviceScaleFactor: 2, mobile: false },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const connect = async (problems) => {
  let targets;
  for (let i = 0; i < 50 && !targets; i += 1) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    } catch {
      await sleep(200);
    }
  }
  if (!targets) throw new Error("無法連上 Chrome DevTools");
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener("open", resolve));

  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
    const p = msg.params;
    if (msg.method === "Runtime.exceptionThrown")
      problems.push(`exception: ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`);
    if (msg.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(p.type))
      problems.push(`console.${p.type}: ${p.args.map((a) => a.value ?? a.description).join(" ")}`);
    if (msg.method === "Network.loadingFailed") problems.push(`request failed: ${p.errorText}`);
    if (msg.method === "Network.responseReceived" && p.response.status >= 400)
      problems.push(`HTTP ${p.response.status}: ${p.response.url}`);
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expression, label) => {
    for (let i = 0; i < 80; i += 1) {
      if (await evaluate(expression)) return;
      await sleep(100);
    }
    throw new Error(`等待逾時：${label}`);
  };
  return { ws, send, evaluate, waitFor };
};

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

  const profileDir = path.join(outDir, "chrome-profile");
  const server = spawn("node", [path.join(projectDir, "scripts/dev-server.mjs")], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: "ignore",
  });
  const chrome = spawn(
    CHROME,
    ["--headless=new", `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profileDir}`, "--no-first-run", "--hide-scrollbars", "about:blank"],
    { stdio: "ignore" },
  );

  const problems = [];
  const failures = [];
  try {
    const { ws, send, evaluate, waitFor } = await connect(problems);
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Network.enable");
    await send("Network.setCacheDisabled", { cacheDisabled: true });

    const statusIs = (text) => `document.querySelector("[data-status]")?.textContent === ${JSON.stringify(text)}`;
    for (const viewport of VIEWPORTS) {
      await send("Emulation.setDeviceMetricsOverride", viewport);
      await send("Page.navigate", { url: `http://localhost:${PORT}/` });
      for (const food of catalog.foods) {
        await waitFor(`!!document.querySelector('[data-food-id="${food.id}"]')`, `${food.id} 按鈕`);
        await evaluate(`document.querySelector('[data-food-id="${food.id}"]').click()`);
        await waitFor(statusIs(`${food.name}已組好`), `${viewport.name} ${food.name}`);
        await sleep(150);
        const { data } = await send("Page.captureScreenshot", { format: "png" });
        await writeFile(path.join(outDir, `${viewport.name}-${food.id}.png`), Buffer.from(data, "base64"));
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
    ws.close();
  } finally {
    chrome.kill();
    server.kill();
    await sleep(300);
    await rm(profileDir, { recursive: true, force: true });
  }

  console.log(problems.length ? `✗ 瀏覽器問題：\n  ${problems.join("\n  ")}` : "✓ 沒有 console 錯誤或失敗的請求");
  console.log(`截圖：${outDir}`);
  if (problems.length || failures.length) process.exit(1);
};

await main();
