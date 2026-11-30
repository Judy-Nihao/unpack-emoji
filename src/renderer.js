// Canvas 繪圖。畫面與之後的 PNG Export 共用 drawFood：
// 畫面會加上手感（transform、lift），匯出時只傳實際位置，不帶任何動畫效果。

import { layerRect } from "./geometry.js";

const ORIGIN = { x: 0, y: 0 };
// 拿起時的陰影（食物座標的像素，乘上 pixelScale 換成畫布像素；Canvas 的陰影不受 transform 影響）。
const SHADOW = { color: [61, 47, 40], alpha: 0.26, blur: 14, offsetY: 9 };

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
export const drawFood = (ctx, definition, images, { origin = ORIGIN, items = assembledItems(definition), pixelScale = 1 } = {}) => {
  const assetSize = definition.canvas.width;
  for (const { step, offset, alpha = 1, transform = null, lift = 0 } of items) {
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

// 清空畫布，套用縮放與裝置像素比例，再畫出舞台上的食物。
export const renderStage = (ctx, viewport, food, stage, items) => {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, viewport.pixelWidth, viewport.pixelHeight);
  const k = viewport.dpr * viewport.scale;
  ctx.setTransform(k, 0, 0, k, viewport.dpr * viewport.offsetX, viewport.dpr * viewport.offsetY);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  drawFood(ctx, food.definition, food.images, { origin: stage.foodOrigin, pixelScale: k, ...(items ? { items } : {}) });
};
