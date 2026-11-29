// 用本機 Chrome（headless）模擬真實的滑鼠與觸控，走一遍蛋糕的拆裝流程。
// 檢查使用者看得到的結果：狀態文字、按鈕可否按、畫面是否回到組好的樣子。
// 用法：npm run check:interaction [截圖輸出資料夾]

import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { launchBrowser, sleep, VIEWPORTS } from "./lib/cdp.mjs";

const CAKE = "strawberry-shortcake";

const main = async () => {
  const outDir = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), "unpack-emoji-interaction-check"));
  await mkdir(outDir, { recursive: true });
  const browser = await launchBrowser({ profileDir: path.join(outDir, "chrome-profile") });
  const { send, evaluate, waitFor, screenshot, problems } = browser;
  const failures = [];
  let viewportName = "";

  const check = (ok, label, detail = "") => {
    console.log(`  ${ok ? "✓" : "✗"} ${label}${!ok && detail ? `（${detail}）` : ""}`);
    if (!ok) failures.push(`${viewportName}：${label}`);
  };
  const status = () => evaluate(`document.querySelector("[data-status]").textContent`);
  const disabled = (action) => evaluate(`document.querySelector('[data-action="${action}"]').disabled`);
  // 讀取畫布像素時，先複製到另一張專門讀取的畫布。直接讀主畫布會讓 Chrome 改變之後的繪製方式，
  // 外輪廓的半透明邊緣跟著改變（2026-11-29 實測：直接讀約 4200 個像素不同，改讀複本後剩 94 個）。
  const readCanvas = `(() => { const src = document.querySelector("[data-stage-canvas]");
    const copy = document.createElement("canvas"); copy.width = src.width; copy.height = src.height;
    const cctx = copy.getContext("2d", { willReadFrequently: true }); cctx.drawImage(src, 0, 0);
    return cctx.getImageData(0, 0, copy.width, copy.height).data; })()`;
  const remember = (name) => evaluate(`(() => { (window.__check ??= {})[${JSON.stringify(name)}] = ${readCanvas}; })()`);
  // 有明顯差異（任一色版差超過 16）的像素數量。
  const changedPixels = (name) =>
    evaluate(`(() => { const a = ${readCanvas}, b = window.__check[${JSON.stringify(name)}];
      if (a.length !== b.length) return Infinity;
      let n = 0;
      for (let i = 0; i < a.length; i += 4)
        if (Math.abs(a[i] - b[i]) > 16 || Math.abs(a[i + 1] - b[i + 1]) > 16 || Math.abs(a[i + 2] - b[i + 2]) > 16 || Math.abs(a[i + 3] - b[i + 3]) > 16) n += 1;
      return n; })()`);
  // 容許畫布像素的 0.02%：剩下的繪製雜訊實測 94 個像素；零件位置真的不同時（例如葉子沒接回）差異上萬個像素。
  const MAX_NOISE_RATIO = 0.0002;
  const looksAssembled = async () => {
    const n = await changedPixels("assembled");
    const total = await evaluate(`(() => { const c = document.querySelector("[data-stage-canvas]"); return c.width * c.height; })()`);
    const limit = Math.round(total * MAX_NOISE_RATIO);
    return { ok: n <= limit, detail: `${n} 個像素不同，容許 ${limit}` };
  };
  const shot = async (name) => writeFile(path.join(outDir, `${viewportName}-${name}.png`), await screenshot());
  const waitFrame = () => evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);

  // 食物座標 → 頁面座標，用專案自己的 geometry 與 game.json 計算。
  const toClient = (point) =>
    evaluate(`(async () => {
      const { fitViewport, stageToCss } = await import("/src/geometry.js");
      const game = await (await fetch("/data/game.json")).json();
      const canvas = document.querySelector("[data-stage-canvas]");
      const rect = canvas.getBoundingClientRect();
      const viewport = fitViewport({ cssWidth: rect.width, cssHeight: rect.height, dpr: 1, stageWidth: game.stage.width, stageHeight: game.stage.height });
      const css = stageToCss(viewport, ${point.x} + game.stage.foodOrigin.x, ${point.y} + game.stage.foodOrigin.y);
      return { x: rect.left + css.x, y: rect.top + css.y };
    })()`);

  // 找某個圖層在組裝位置時，最靠近圖片中心的完全不透明像素（食物座標），確保點得到那個零件。
  const opaquePoint = (layerId) =>
    evaluate(`(async () => {
      const manifest = await (await fetch("/assets/emoji-source/${CAKE}/manifest.json")).json();
      const layer = manifest.layers.find((l) => l.id === ${JSON.stringify(layerId)});
      const asset = manifest.assets.find((a) => a.id === layer.assetId);
      const image = new Image(); image.src = "/assets/emoji-source/${CAKE}/" + asset.src; await image.decode();
      const c = document.createElement("canvas"); c.width = image.naturalWidth; c.height = image.naturalHeight;
      const ctx = c.getContext("2d"); ctx.drawImage(image, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      const cx = asset.bounds.left + asset.bounds.width / 2, cy = asset.bounds.top + asset.bounds.height / 2;
      let best = null;
      for (let y = 0; y < c.height; y += 2) for (let x = 0; x < c.width; x += 2) {
        if (data[(y * c.width + x) * 4 + 3] < 255) continue;
        const d = (x - cx) ** 2 + (y - cy) ** 2;
        if (!best || d < best.d) best = { x, y, d };
      }
      const size = Math.round(c.width * layer.scale);
      return { x: layer.x - size / 2 + (best.x / c.width) * size, y: layer.y - size / 2 + (best.y / c.height) * size };
    })()`);

  const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });

  // 依目前模擬的裝置，用滑鼠或觸控從 from 拖到 to（食物座標），中間經過幾個點。
  const pointer = {
    down: async (p, touch) =>
      touch
        ? send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x, y: p.y }] })
        : send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", buttons: 1, clickCount: 1 }),
    move: async (p, touch) =>
      touch
        ? send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: p.x, y: p.y }] })
        : send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y, button: "left", buttons: 1 }),
    up: async (p, touch) =>
      touch
        ? send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
        : send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", buttons: 0, clickCount: 1 }),
  };
  const dragFood = async (from, to, touch, { release = true } = {}) => {
    const a = await toClient(from);
    const b = await toClient(to);
    await pointer.down(a, touch);
    for (let i = 1; i <= 8; i += 1) {
      await pointer.move({ x: a.x + ((b.x - a.x) * i) / 8, y: a.y + ((b.y - a.y) * i) / 8 }, touch);
    }
    if (release) await pointer.up(b, touch);
    await waitFrame();
    return b;
  };
  const clickAction = async (action) => {
    await evaluate(`document.querySelector('[data-action="${action}"]').click()`);
    await waitFrame();
  };

  try {
    for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
      viewportName = viewport.name;
      const touch = viewport.mobile;
      console.log(`${viewport.name}（${touch ? "觸控" : "滑鼠"}）`);
      await send("Emulation.setDeviceMetricsOverride", viewport);
      await send("Emulation.setTouchEmulationEnabled", touch ? { enabled: true, maxTouchPoints: 1 } : { enabled: false });
      await send("Page.navigate", { url: browser.url });
      await waitFor(`document.querySelector("[data-status]")?.textContent === "試著拿起草莓"`, "蛋糕載入");
      await waitFrame();

      // 先算好要點的位置，再記錄組好的畫面。
      const fruit = await opaquePoint("strawberry-fruit");
      const calyx = await opaquePoint("strawberry-calyx");
      const sponge = await opaquePoint("sponge-lower");
      await waitFrame();
      await remember("assembled");
      check(await disabled("undo"), "一開始「復原」不能按");
      check(await disabled("reset"), "一開始「重設」不能按");
      check(!(await disabled("explode")), "一開始「拆開」可以按");

      // 透明處：在奶油外層的正方形範圍內，但該處沒有圖案。
      await dragFood({ x: 20, y: 20 }, { x: 120, y: 120 }, touch);
      check((await status()) === "試著拿起草莓" && (await looksAssembled()).ok, "拖透明處不會拿起任何零件");

      const moveOut = { x: 150, y: -40 };
      await dragFood(fruit, add(fruit, moveOut), touch);
      check((await status()) === "拿出了整顆草莓", "拿出整顆草莓", await status());
      check(!(await disabled("undo")) && !(await disabled("reset")), "拿出後可以復原、重設");
      await shot("1-strawberry-out");

      const pluck = { x: -40, y: 50 };
      await dragFood(add(calyx, moveOut), add(add(calyx, moveOut), pluck), touch);
      check((await status()) === "移動了草莓葉", "草莓拿出後可以單獨拔下葉子", await status());
      await shot("2-calyx-plucked");

      await dragFood(add(add(calyx, moveOut), pluck), add(calyx, add(moveOut, { x: 4, y: -3 })), touch);
      check((await status()) === "草莓葉接回去了", "葉子放回果肉附近會接回去", await status());

      await dragFood(add(fruit, moveOut), add(fruit, { x: 9, y: 7 }), touch);
      check((await status()) === "整顆草莓放回去了", "草莓放回蛋糕附近會吸回原位", await status());
      let view = await looksAssembled();
      check(view.ok, "放回後畫面和一開始相同", view.detail);

      await clickAction("explode");
      check((await status()).startsWith("拆開了"), "按「拆開」", await status());
      await shot("3-exploded");
      await clickAction("undo");
      view = await looksAssembled();
      check(view.ok, "拆開後按「復原」回到組好的樣子", view.detail);

      await clickAction("explode");
      await clickAction("reset");
      view = await looksAssembled();
      check(view.ok && (await disabled("reset")), "拆開後按「重設」組回去，「重設」變成不能按", view.detail);

      const held = await dragFood(sponge, add(sponge, { x: 120, y: 80 }), touch, { release: false });
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await waitFrame();
      const afterCancel = await looksAssembled();
      await pointer.up(held, touch);
      await waitFrame();
      const afterRelease = await looksAssembled();
      check(afterCancel.ok && afterRelease.ok, "拖曳中按 Esc 取消，零件回到原處，放開後也不會再移動", `${afterCancel.detail}／${afterRelease.detail}`);
      check((await status()) === "已取消，零件回到原處", "取消後顯示提示文字", await status());

      await evaluate(`document.querySelector('[data-food-id="bubble-tea"]').click()`);
      await waitFor(`document.querySelector("[data-status]").textContent.startsWith("珍珠奶茶")`, "切換奶茶");
      await waitFrame();
      await remember("tea");
      await dragFood({ x: 128, y: 150 }, { x: 250, y: 150 }, touch);
      check((await changedPixels("tea")) === 0, "奶茶目前不能拖曳");
      check((await disabled("explode")) && (await disabled("undo")) && (await disabled("reset")), "奶茶的按鈕都不能按");

      await evaluate(`document.querySelector('[data-food-id="${CAKE}"]').click()`);
      await waitFor(`document.querySelector("[data-status]").textContent === "試著拿起草莓"`, "切回蛋糕");
      await waitFrame();
      view = await looksAssembled();
      check(view.ok, "切回蛋糕時是組好的新狀態", view.detail);
      await sleep(50);
    }
  } finally {
    await browser.close();
  }

  console.log(problems.length ? `✗ 瀏覽器問題：\n  ${problems.join("\n  ")}` : "✓ 沒有 console 錯誤或失敗的請求");
  console.log(`截圖：${outDir}`);
  if (problems.length || failures.length) {
    console.log(`✗ ${failures.length} 項失敗`);
    process.exit(1);
  }
};

await main();
