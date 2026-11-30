// Canvas 繪圖。畫面與之後的 PNG Export 共用 drawFood：
// 畫面會加上手感（transform、lift），匯出時只傳實際位置，不帶任何動畫效果。

import { layerRect } from "./geometry.js";

const ORIGIN = { x: 0, y: 0 };
// 拿起時的陰影（食物座標的像素，乘上 pixelScale 換成畫布像素；Canvas 的陰影不受 transform 影響）。
const SHADOW = { color: [61, 47, 40], alpha: 0.26, blur: 14, offsetY: 9 };

// 選取描邊：沿零件輪廓向外描一圈（像貼紙的邊），讓使用者知道圖層面板選到的是哪個零件。
// 用零件的透明度遮罩做出單色剪影，往 12 個方向各偏移一次畫在零件下面。剪影依圖片與顏色快取。
const OUTLINE_DIRECTIONS = Array.from({ length: 12 }, (_, i) => [Math.cos((i * Math.PI) / 6), Math.sin((i * Math.PI) / 6)]);
const silhouettes = new WeakMap();

const silhouetteOf = (image, color) => {
  const byColor = silhouettes.get(image) ?? new Map();
  silhouettes.set(image, byColor);
  if (!byColor.has(color)) {
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth || image.width;
    canvas.height = image.naturalHeight || image.height;
    const sctx = canvas.getContext("2d");
    sctx.drawImage(image, 0, 0);
    sctx.globalCompositeOperation = "source-in";
    sctx.fillStyle = color;
    sctx.fillRect(0, 0, canvas.width, canvas.height);
    byColor.set(color, canvas);
  }
  return byColor.get(color);
};

// 沒有場景時（例如驗證靜態畫面）的繪製清單：每一步都在組裝位置。
const assembledItems = (definition) =>
  definition.drawSteps.map((step) => ({ step, offset: ORIGIN, alpha: 1 }));

// 以抓取點為中心：傾斜、沿某個方向拉長或壓扁、整體放大。
const applyTransform = (ctx, { pivot, scale, rotation, axis, along, across }) => {
  ctx.translate(pivot.x, pivot.y);
  ctx.rotate(rotation);
  ctx.rotate(axis);
  ctx.scale(along * scale, across * scale);
  ctx.rotate(-axis);
  ctx.translate(-pivot.x, -pivot.y);
};

// 依清單順序畫出食物。origin 是食物座標 (0,0) 在目前畫布座標中的位置；pixelScale 是食物座標 1px 對應的畫布像素。
// clipRect 固定在組裝時的食物座標（和素材包重組工具相同），所以先裁切、再依位移移動圖層。
// outline（{ color, width }，width 是食物座標）只畫在 selected 的項目上；匯出時不傳，也不會有 selected。
export const drawFood = (ctx, definition, images, { origin = ORIGIN, items = assembledItems(definition), pixelScale = 1, outline = null } = {}) => {
  const assetSize = definition.canvas.width;
  for (const { step, offset, alpha = 1, transform = null, lift = 0, selected = false } of items) {
    const image = images.get(step.assetId);
    if (!image) continue;
    const { left, top, size } = layerRect(step, assetSize);

    ctx.save();
    ctx.translate(origin.x, origin.y);
    if (step.clipRect) {
      const { x, y, width, height } = step.clipRect;
      ctx.beginPath();
      ctx.rect(x, y, width, height);
      ctx.clip();
    }
    ctx.translate(offset.x, offset.y);
    if (transform) applyTransform(ctx, transform);
    if (step.rotation) {
      // manifest 的 rotation 以度為單位，繞圖片中心旋轉；目前兩包素材都是 0。
      ctx.translate(step.x, step.y);
      ctx.rotate((step.rotation * Math.PI) / 180);
      ctx.translate(-step.x, -step.y);
    }
    if (selected && outline) {
      const silhouette = silhouetteOf(image, outline.color);
      ctx.globalAlpha = step.opacity * alpha;
      for (const [dx, dy] of OUTLINE_DIRECTIONS) {
        ctx.drawImage(silhouette, left + dx * outline.width, top + dy * outline.width, size, size);
      }
    }
    if (lift > 0.01) {
      const [r, g, b] = SHADOW.color;
      ctx.shadowColor = `rgba(${r}, ${g}, ${b}, ${(SHADOW.alpha * Math.min(1, lift)).toFixed(3)})`;
      ctx.shadowBlur = SHADOW.blur * lift * pixelScale;
      ctx.shadowOffsetY = SHADOW.offsetY * lift * pixelScale;
    }
    ctx.globalAlpha = step.opacity * alpha;
    ctx.drawImage(image, left, top, size, size);
    ctx.restore();
  }
};

// 選取描邊的粗細（CSS 像素），畫的時候換算成食物座標，不同螢幕大小看起來一樣粗。
const OUTLINE_CSS_WIDTH = 2.5;

// 清空畫布，套用縮放與裝置像素比例，再畫出舞台上的食物。
export const renderStage = (ctx, viewport, food, stage, items, { outlineColor = null } = {}) => {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, viewport.pixelWidth, viewport.pixelHeight);
  const k = viewport.dpr * viewport.scale;
  ctx.setTransform(k, 0, 0, k, viewport.dpr * viewport.offsetX, viewport.dpr * viewport.offsetY);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  const outline = outlineColor ? { color: outlineColor, width: OUTLINE_CSS_WIDTH / viewport.scale } : null;
  drawFood(ctx, food.definition, food.images, { origin: stage.foodOrigin, pixelScale: k, outline, ...(items ? { items } : {}) });
};
