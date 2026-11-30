// 用本機 Chrome（headless）模擬真實的滑鼠與觸控，走一遍蛋糕的拆裝流程。
// 檢查使用者看得到的結果：狀態文字、按鈕可否按、畫面是否回到組好的樣子、手感（拿起放大、放下停穩、不吸附）。
// 用法：npm run check:interaction [截圖輸出資料夾]

import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readPngSize } from "./import-food.mjs";
import { launchBrowser, sleep, VIEWPORTS } from "./lib/cdp.mjs";

const CAKE = "strawberry-shortcake";
const CANVAS = `document.querySelector("[data-stage-canvas]")`;

const main = async () => {
  const outDir = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), "unpack-emoji-interaction-check"));
  await mkdir(outDir, { recursive: true });
  const browser = await launchBrowser({ profileDir: path.join(outDir, "chrome-profile") });
  const { send, evaluate, waitFor, screenshot, problems } = browser;
  const failures = [];
  let viewportName = "";

  const check = (ok, label, detail = "") => {
    console.log(`  ${ok ? "✓" : "✗"} ${label}${detail ? `（${detail}）` : ""}`);
    if (!ok) failures.push(`${viewportName}：${label}`);
  };
  const status = () => evaluate(`document.querySelector("[data-status]").textContent`);
  const disabled = (action) => evaluate(`document.querySelector('[data-action="${action}"]').disabled`);

  // 讀取畫布像素時，先複製到另一張專門讀取的畫布。直接讀主畫布會讓 Chrome 改變之後的繪製方式，
  // 外輪廓的半透明邊緣跟著改變（2026-11-29 實測：直接讀約 4200 個像素不同，改讀複本後剩 94 個）。
  const readCanvas = `(() => { const src = ${CANVAS};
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
  // 容許畫布像素的 0.02%：剩下的繪製雜訊實測 94 個像素；零件位置真的不同時差異上萬個像素。
  const MAX_NOISE_RATIO = 0.0002;
  const looksAssembled = async () => {
    const n = await changedPixels("assembled");
    const total = await evaluate(`${CANVAS}.width * ${CANVAS}.height`);
    const limit = Math.round(total * MAX_NOISE_RATIO);
    return { ok: n <= limit, detail: n <= limit ? "" : `${n} 個像素不同，容許 ${limit}` };
  };
  const shot = async (name) => writeFile(path.join(outDir, `${viewportName}-${name}.png`), await screenshot());
  const waitFrame = () => evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  const isAnimating = () => evaluate(`${CANVAS}.dataset.animating === "true"`);
  // 等畫面停穩（main.js 在動畫迴圈結束時移除 data-animating），回傳等了幾毫秒。
  const waitSettled = async (label) => {
    const start = Date.now();
    await waitFor(`${CANVAS}.dataset.animating !== "true"`, label);
    const waited = Date.now() - start;
    await waitFrame();
    return waited;
  };

  // 食物座標 → 頁面座標，用專案自己的 geometry 與 game.json 計算。
  const toClient = (point) =>
    evaluate(`(async () => {
      const { fitViewport, stageToCss } = await import("/src/geometry.js");
      const game = await (await fetch("/data/game.json")).json();
      const rect = ${CANVAS}.getBoundingClientRect();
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

  // 依實際透明遮罩找熱狗可點到的位置，避開前側麵包與醬汁的遮擋。
  const hotDogPoint = (objectId, sausageMove = null) => evaluate(`(async () => {
    const { createBrowserLoaders, loadCatalog, loadFood } = await import('/src/loader.js');
    const { createScene } = await import('/src/scene.js');
    const loaders = createBrowserLoaders();
    const catalog = await loadCatalog(new URL('/assets/emoji-source/catalog.json', location.href).href, loaders);
    const food = await loadFood(catalog.find((entry) => entry.id === 'hot-dog'), loaders);
    const game = await (await fetch('/data/game.json')).json();
    const scene = createScene(food.definition, game.foods['hot-dog'], game);
    const shift = ${JSON.stringify(sausageMove)};
    if (shift) {
      const origin = { x: food.definition.canvas.width / 2, y: food.definition.canvas.height / 2 };
      scene.beginDrag('sausage', origin);
      scene.dragTo({ x: origin.x + shift.x, y: origin.y + shift.y });
      scene.endDrag();
    }
    const id = ${JSON.stringify(objectId)};
    const center = scene.centerOf([id]);
    let best = null;
    for (let y = -game.stage.foodOrigin.y; y < game.stage.height - game.stage.foodOrigin.y; y += 2) {
      for (let x = -game.stage.foodOrigin.x; x < game.stage.width - game.stage.foodOrigin.x; x += 2) {
        const distance = (x - center.x) ** 2 + (y - center.y) ** 2;
        if ((!best || distance < best.distance) && scene.hitTest({ x, y }, food.masks) === id) best = { x, y, distance };
      }
    }
    if (!best) throw new Error('熱狗找不到可點到的零件：' + id);
    return { x: best.x, y: best.y };
  })()`);

  const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });

  // 依目前模擬的裝置，用滑鼠或觸控操作（頁面座標）。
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
  // 從 from 拖到 to（食物座標），中間經過幾個點，每點間隔 stepMs，讓手感模組量得到速度。
  const dragFood = async (from, to, touch, { release = true, steps = 8, stepMs = 12 } = {}) => {
    const a = await toClient(from);
    const b = await toClient(to);
    await pointer.down(a, touch);
    for (let i = 1; i <= steps; i += 1) {
      await pointer.move({ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }, touch);
      await sleep(stepMs);
    }
    if (release) await pointer.up(b, touch);
    await waitFrame();
    return b;
  };
  const clickAction = async (action) => {
    await evaluate(`document.querySelector('[data-action="${action}"]').click()`);
    await waitFrame();
  };
  const selectFood = async (id, readyText) => {
    await evaluate(`document.querySelector('[data-food-id="${id}"]').click()`);
    await waitFor(`document.querySelector("[data-status]").textContent.startsWith(${JSON.stringify(readyText)})`, id);
    await waitSettled(id);
  };
  const layerNames = () => evaluate(`[...document.querySelector("[data-layer-list]").querySelectorAll(".layer-name")].map((n) => n.textContent)`);
  const downloadDir = path.join(outDir, "downloads");
  const waitForDownload = async () => {
    for (let i = 0; i < 50; i += 1) {
      const files = (await readdir(downloadDir).catch(() => [])).filter((name) => name.endsWith(".png"));
      // Chrome 可能還在寫入；等檔頭讀得出 PNG 尺寸才算下載完成。
      if (files.length > 0 && readPngSize(await readFile(path.join(downloadDir, files[0])).catch(() => Buffer.alloc(0)))) return files[0];
      await sleep(100);
    }
    return null;
  };
  const setReducedMotion = (on) =>
    send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: on ? "reduce" : "no-preference" }] });

  try {
    for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
      viewportName = viewport.name;
      const touch = viewport.mobile;
      console.log(`${viewport.name}（${touch ? "觸控" : "滑鼠"}）`);
      await send("Emulation.setDeviceMetricsOverride", viewport);
      await send("Emulation.setTouchEmulationEnabled", touch ? { enabled: true, maxTouchPoints: 1 } : { enabled: false });
      await setReducedMotion(false);
      // 每一輪都當作第一次來：清掉「已關閉拖曳提示」的紀錄（上一輪拖過會記住）。
      await evaluate(`(() => { try { localStorage.clear(); } catch {} })()`);
      await send("Page.navigate", { url: browser.url });
      await waitFor(`document.querySelector("[data-status]")?.textContent === "試著拿起草莓"`, "蛋糕載入");

      // 先算好要點的位置，再記錄組好的畫面。
      const fruit = await opaquePoint("strawberry-fruit");
      const calyx = await opaquePoint("strawberry-calyx");
      const sponge = await opaquePoint("sponge-lower");
      // 第一次進來時草莓會自己彈一下（拖曳提示），等它跑完再記錄組好的畫面。
      await sleep(1000);
      await waitSettled("初始畫面");
      await remember("assembled");
      const hintText = () => evaluate(`document.querySelector("[data-stage-hint]").hidden ? null : document.querySelector("[data-stage-hint-text]").textContent`);
      check((await hintText()) === "試著拿起草莓", "第一次進來時料理區顯示拖曳提示", String(await hintText()));
      check(await disabled("undo"), "一開始「復原」不能按");
      check(await disabled("reset"), "一開始「重設」不能按");
      check(!(await disabled("explode")), "一開始「拆開」可以按");
      check(!(await isAnimating()), "靜止時不重繪");

      // 透明處：在奶油外層的正方形範圍內，但該處沒有圖案。
      await dragFood({ x: 20, y: 20 }, { x: 120, y: 120 }, touch);
      check((await status()) === "試著拿起草莓" && (await looksAssembled()).ok, "拖透明處不會拿起任何零件");

      // 以紅色果肉輪廓量測尺寸，排除陰影；實際拖曳不再放大與壓扁。
      const fruitBounds = () => evaluate(`(() => {
        const data = ${readCanvas}; const width = ${CANVAS}.width;
        const box = { left: width, top: ${CANVAS}.height, right: 0, bottom: 0 };
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 230 || data[i] <= data[i + 1] * 2 || data[i] <= data[i + 2] * 2) continue;
          const x = (i / 4) % width, y = Math.floor(i / 4 / width);
          box.left = Math.min(box.left, x); box.top = Math.min(box.top, y);
          box.right = Math.max(box.right, x); box.bottom = Math.max(box.bottom, y);
        }
        return box;
      })()`);
      const restingBounds = await fruitBounds();
      const fruitClient = await toClient(fruit);
      await pointer.down(fruitClient, touch);
      await sleep(250);
      await waitFrame();
      const heldDiff = await changedPixels("assembled");
      const heldBounds = await fruitBounds();
      check(JSON.stringify(heldBounds) === JSON.stringify(restingBounds), "拿起前後果肉輪廓尺寸與位置相同", JSON.stringify({ restingBounds, heldBounds }));
      await shot("1-held");
      await pointer.up(fruitClient, touch);
      const settleAfterTap = await waitSettled("點一下後停穩");
      check(heldDiff > 0, "按住時浮起陰影", `${heldDiff} 個像素不同`);
      let view = await looksAssembled();
      check(view.ok && (await disabled("undo")), "點一下沒移動：彈回原樣，不記入復原", view.detail);
      check(settleAfterTap <= 700, "點一下後很快停穩", `${settleAfterTap}ms`);

      // 拖曳中：快速移動時截圖（陰影），放開後停穩。
      const moveOut = { x: 150, y: -40 };
      const fruitOut = await dragFood(fruit, add(fruit, moveOut), touch, { release: false, steps: 6, stepMs: 8 });
      await shot("2-dragging");
      await pointer.up(fruitOut, touch);
      const settleAfterDrop = await waitSettled("放下草莓後停穩");
      check((await status()) === "拿出了整顆草莓", "拿出整顆草莓", await status());
      check((await hintText()) === null, "第一次拖曳後提示消失");
      check(settleAfterDrop <= 700, "放下後很快停穩", `${settleAfterDrop}ms`);
      check(!(await disabled("undo")) && !(await disabled("reset")), "拿出後可以復原、重設");
      await shot("3-strawberry-out");

      const pluck = { x: -40, y: 50 };
      await dragFood(add(calyx, moveOut), add(add(calyx, moveOut), pluck), touch);
      await waitSettled("拔葉子");
      check((await status()) === "移動了草莓葉", "草莓拿出後可以單獨拔下葉子", await status());

      // 不吸附：葉子放在果肉旁邊、蛋糕放在原位旁邊，都停在放開的位置。
      await dragFood(add(add(calyx, moveOut), pluck), add(calyx, add(moveOut, { x: 6, y: -4 })), touch);
      await waitSettled("葉子放在果肉旁");
      check((await status()) === "移動了草莓葉", "葉子放在果肉旁邊不會被接回去", await status());

      await clickAction("reset");
      await waitSettled("重設");
      view = await looksAssembled();
      check(view.ok && (await disabled("reset")), "按「重設」組回去，「重設」變成不能按", view.detail);

      await dragFood(sponge, add(sponge, { x: 7, y: 5 }), touch);
      await waitSettled("蛋糕放在原位旁");
      const nearHome = await changedPixels("assembled");
      const nearHomeStatus = await status();
      check(
        nearHomeStatus.startsWith("拿出了") && !(await disabled("reset")) && nearHome > 300,
        "放在原位旁邊不會被吸回原位",
        `${nearHomeStatus}，${nearHome} 個像素不同`,
      );
      await clickAction("reset");
      await waitSettled("重設");

      // 拆開：零件以動畫飛過去；復原後回到組好的樣子。
      await clickAction("explode");
      const flying = await isAnimating();
      await waitSettled("拆開");
      check((await status()).startsWith("拆開了") && flying, "按「拆開」，零件以動畫移過去", await status());
      await shot("4-exploded");
      await remember("exploded");
      const leafOffset = await evaluate(`(async () => (await (await fetch('/data/game.json')).json()).foods['${CAKE}'].exploded['strawberry-calyx'])()`);
      const separateLeaf = add(calyx, leafOffset);
      await dragFood(separateLeaf, add(separateLeaf, { x: 1, y: 0.5 }), touch, { steps: 1, stepMs: 0 });
      await waitSettled("拆開後微調");
      check((await status()) === "移動了草莓葉" && (await changedPixels("exploded")) > 0, "拆開後只移動 1px 也保留放開位置", await status());
      await clickAction("undo");
      await waitSettled("復原微調");
      // 瀏覽器中斷拖曳時，保留最後位置；只有明確按 Esc 才復原。
      await evaluate(`document.querySelector('[data-stage-canvas]').addEventListener('pointerdown',event=>{window.__interruptedPointerId=event.pointerId},{once:true})`);
      const interruptedStart = await toClient(separateLeaf);
      const interruptedEnd = await toClient(add(separateLeaf, { x: 1, y: 0.5 }));
      await pointer.down(interruptedStart, touch);
      await pointer.move(interruptedEnd, touch);
      if (touch) await send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
      else await evaluate(`document.querySelector('[data-stage-canvas]').releasePointerCapture(window.__interruptedPointerId)`);
      if (!touch) await pointer.up(interruptedEnd, false); // touchCancel 已結束觸控序列。
      await waitSettled("系統中斷後放下");
      check((await status()) === "移動了草莓葉" && (await changedPixels("exploded")) > 0, "系統中斷拖曳保留最後位置，不整塊還原", await status());
      await clickAction("undo");
      await waitSettled("復原中斷拖曳");
      await clickAction("undo");
      await waitSettled("復原");
      view = await looksAssembled();
      check(view.ok, "拆開後按「復原」回到組好的樣子", view.detail);

      // 圖層面板：草莓下移一層後到了奶油外層下面；復原後回到原本的順序。
      check(
        JSON.stringify(await layerNames()) === JSON.stringify(["草莓葉", "草莓", "奶油外層", "上層蛋糕", "鮮奶油夾層", "下層蛋糕"]),
        "圖層面板由上到下列出零件",
        (await layerNames()).join("、"),
      );
      if (touch) {
        await evaluate(`document.querySelector('[data-sidebar-mobile="layer-sheet"]').click()`);
        await sleep(300); // 抽屜滑入完成後才量把手的位置。
      }
      const layerPoint = async (id, area = ".layer-name") => evaluate(`(() => {
        const list = [...document.querySelectorAll('[data-layer-list]')].find((item) => item.getBoundingClientRect().width > 0);
        const rect = list.querySelector('[data-layer-id="${id}"] ${area}').getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      // 列名、縮圖與把手都可拿起；小幅連續移動必須立即有視覺回饋。
      for (const area of [".layer-name", ".sidebar-thumb", "[data-layer-handle]"]) {
        const start = await layerPoint("strawberry-fruit", area);
        await pointer.down(start, touch);
        const previewTop = () => evaluate(`(() => {
          const canvas = document.querySelector('[data-layer-drag-preview]');
          if (!canvas) return null;
          const ctx = canvas.getContext('2d');
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          for (let y = 0; y < canvas.height; y++) {
            for (let x = 0; x < canvas.width; x++) {
              if (data[(y * canvas.width + x) * 4 + 3]) return y / devicePixelRatio;
            }
          }
          return null;
        })()`);
        await pointer.move({ x: start.x, y: start.y + 8 }, touch);
        const firstTop = await previewTop();
        await pointer.move({ x: start.x, y: start.y + 16 }, touch);
        const secondTop = await previewTop();
        check(firstTop !== null && secondTop !== null && Math.abs(secondTop - firstTop - 8) < 1, "抓" + area + "時整列即時跟隨指標");
        await pointer.up({ x: start.x, y: start.y + 16 }, touch);
      }
      const from = await layerPoint("strawberry-fruit");
      const target = await layerPoint("top-back-frosting");
      await pointer.down(from, touch);
      const travel = target.y + 1 - from.y;
      for (let step = 1; step <= 12; step += 1) {
        await pointer.move({ x: from.x, y: from.y + travel * step / 12 }, touch);
      }
      const previewOrder = JSON.stringify(await layerNames());
      for (let step = 0; step < 5; step += 1) await pointer.move({ x: target.x, y: target.y + 1 }, touch);
      check(JSON.stringify(await layerNames()) === previewOrder, "游標停住時清單不反覆跳位");
      await shot("layer-dragging");
      await pointer.up({ x: target.x, y: target.y + 1 }, touch);
      if (touch) await evaluate(`document.querySelector('dialog[open]').close()`);
      await waitSettled("圖層下移");
      const reordered = await changedPixels("assembled");
      check(
        (await layerNames())[2] === "草莓" && reordered > 300 && !(await disabled("undo")),
        "拖曳排序後草莓被奶油外層蓋住，可以復原",
        `${(await layerNames()).join("、")}，${reordered} 個像素不同`,
      );
      await clickAction("undo");
      await waitSettled("復原圖層");
      view = await looksAssembled();
      check(view.ok && (await layerNames())[1] === "草莓", "復原後圖層順序回到原本", view.detail);

      // 跨多層排序、取消與鍵盤操作（手機使用實際抽屜）。
      if (touch) {
        await evaluate(`document.querySelector('[data-sidebar-mobile="layer-sheet"]').click()`);
        await sleep(300); // 抽屜滑入完成後才量把手的位置。
      }
      const originalLayers = JSON.stringify(await layerNames());
      const lower = await layerPoint("sponge-lower");
      const upper = await layerPoint("strawberry-calyx");
      await pointer.down(lower, touch);
      await pointer.move({ x: upper.x, y: upper.y - 1 }, touch);
      await pointer.up({ x: upper.x, y: upper.y - 1 }, touch);
      check((await layerNames())[0] === "下層蛋糕", "可以跨多層拖到最上方");
      await clickAction("undo");
      check(JSON.stringify(await layerNames()) === originalLayers, "跨多層拖曳只需復原一次");
      const cancelFrom = await layerPoint("sponge-lower");
      const cancelTo = await layerPoint("strawberry-calyx");
      await pointer.down(cancelFrom, touch);
      await pointer.move({ x: cancelTo.x, y: cancelTo.y - 1 }, touch);
      if (touch) await send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
      else {
        await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await pointer.up(cancelTo, false);
      }
      check(JSON.stringify(await layerNames()) === originalLayers, "取消拖曳保留原順序");
      const keyboardHandle = `(() => {
        const list = [...document.querySelectorAll('[data-layer-list]')].find((item) => item.getBoundingClientRect().width > 0);
        return list.querySelector('[data-layer-id="strawberry-fruit"] [data-layer-handle]');
      })()`;
      await evaluate(`${keyboardHandle}.focus()`);
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
      check((await layerNames())[2] === "草莓", "鍵盤方向鍵可以排序");
      await clickAction("undo");
      if (touch) await evaluate(`document.querySelector('dialog[open]').close()`);

      // 存成圖片：下載一張 PNG，畫面不受影響。
      await rm(downloadDir, { recursive: true, force: true });
      await mkdir(downloadDir, { recursive: true });
      await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });
      await clickAction("export");
      const downloaded = await waitForDownload();
      const size = downloaded ? readPngSize(await readFile(path.join(downloadDir, downloaded))) : null;
      check(
        Boolean(size) && /^unpack-emoji-strawberry-shortcake-\d{8}-\d{6}\.png$/.test(downloaded) && size.width > 300 && size.height > 300,
        "按「存成圖片」下載一張 PNG",
        downloaded ? `${downloaded}，${size?.width}×${size?.height}` : "沒有下載",
      );
      const exportLabel = await evaluate(`[...document.querySelectorAll('[data-action="export"] [data-export-label]')].find((el) => el.getBoundingClientRect().width > 0)?.textContent`);
      check(exportLabel === "已存好", "存好後按鈕短暫顯示「已存好」", String(exportLabel));
      // 存好時整份食物會彈一下，等它停穩再比對。
      await waitSettled("存成圖片後的彈跳");
      view = await looksAssembled();
      check(view.ok, "存成圖片不影響畫面（彈一下後回到原樣）", view.detail);

      // 取消：拖曳中按 Esc，零件回到原處，放開後也不會再移動。
      const holding = await dragFood(sponge, add(sponge, { x: 120, y: 80 }), touch, { release: false });
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await waitSettled("取消");
      const afterCancel = await looksAssembled();
      await pointer.up(holding, touch);
      await waitSettled("放開");
      const afterRelease = await looksAssembled();
      check(afterCancel.ok && afterRelease.ok, "拖曳中按 Esc 取消，零件回到原處，放開後也不會再移動", [afterCancel.detail, afterRelease.detail].filter(Boolean).join("／"));
      check((await status()) === "已取消，零件回到原處", "取消後顯示提示文字", await status());

      // 減少動態效果：沒有彈跳，放開後立刻停止動畫，仍然可以拖曳。
      await setReducedMotion(true);
      await waitSettled("切換減少動態效果");
      await dragFood(sponge, add(sponge, { x: 100, y: 60 }), touch);
      const reducedSettle = await waitSettled("減少動態效果時放下");
      const reducedStatus = await status();
      check(reducedStatus.startsWith("拿出了") && reducedSettle <= 150, "減少動態效果時仍可拖曳，放開後立刻停住", `${reducedStatus}，${reducedSettle}ms`);
      await clickAction("reset");
      await waitSettled("重設");
      await setReducedMotion(false);

      // 煎蛋（2026-11-30 取代菜單上的奶茶）：蛋白、蛋黃一起拿出鍋，拿出來後可以單獨拿起蛋黃。
      // 座標是食物座標：蛋在 (107,101) 附近（素材包 manifest 的 egg-white、egg-yolk 位置）。
      await selectFood("cooking", "試著拿起煎蛋");
      await remember("egg");
      await dragFood({ x: 107, y: 101 }, { x: 257, y: 71 }, touch);
      check((await status()) === "拿出了整顆煎蛋", "按住蛋時整顆煎蛋一起拿出鍋", await status());
      check((await changedPixels("egg")) > 0, "拿出煎蛋後畫面有改變");
      await dragFood({ x: 256, y: 75 }, { x: 256, y: 185 }, touch);
      check((await status()) === "移動了蛋黃", "煎蛋拿出鍋後，蛋黃可以單獨拿起", await status());
      await clickAction("reset");
      await waitSettled("煎蛋重設");
      const eggDiff = await changedPixels("egg");
      const eggLimit = Math.round((await evaluate(`${CANVAS}.width * ${CANVAS}.height`)) * MAX_NOISE_RATIO);
      check(eggDiff <= eggLimit, "煎蛋組回原樣後和剛選時一樣", `${eggDiff} 個像素不同，容許 ${eggLimit}`);

      // 熱狗：兩側麵包一起移動，香腸與醬汁一起拿出，再單獨拆醬汁。
      await selectFood("hot-dog", "試著拿起香腸");
      await remember("hot-dog");
      check((await layerNames()).length === 4, "熱狗只顯示四個圖層，不重複疊上空麵包參考變體");
      const sausageMove = { x: -100, y: -90 };
      const sausagePoint = await hotDogPoint("sausage");
      await dragFood(sausagePoint, add(sausagePoint, sausageMove), touch);
      await waitSettled("移開香腸");
      check((await status()) === "拿出了香腸與芥末醬", "香腸與芥末醬預設一起拿出", await status());
      const mustardPoint = await hotDogPoint("mustard", sausageMove);
      await dragFood(mustardPoint, add(mustardPoint, { x: 30, y: -40 }), touch);
      await waitSettled("拆下芥末醬");
      check((await status()) === "移動了芥末醬", "香腸移開後可單獨拆下芥末醬", await status());
      const bunPoint = await hotDogPoint("bun-front");
      await dragFood(bunPoint, add(bunPoint, { x: 50, y: 50 }), touch);
      await waitSettled("移開麵包");
      check((await status()) === "拿出了麵包", "前後麵包作為一組移動", await status());
      await shot("hot-dog-separated");
      await clickAction("reset");
      await waitSettled("熱狗組回原樣");
      const hotDogDiff = await changedPixels("hot-dog");
      const hotDogLimit = Math.round((await evaluate(`${CANVAS}.width * ${CANVAS}.height`)) * MAX_NOISE_RATIO);
      check(hotDogDiff <= hotDogLimit, "熱狗組回原樣後和剛選時一樣", `${hotDogDiff} 個像素不同，容許 ${hotDogLimit}`);

      await selectFood(CAKE, "試著拿起草莓");
      view = await looksAssembled();
      check(view.ok, "切回蛋糕時是組好的新狀態", view.detail);
      check((await hintText()) === null, "拖過一次之後，提示不會再出現");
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
