// Canvas 繪圖。畫面與之後的 PNG Export 共用 drawFood，匯出時只換畫布、原點與繪製清單。

import { layerRect } from "./geometry.js";

const ORIGIN = { x: 0, y: 0 };

// 沒有場景時（例如驗證靜態畫面）的繪製清單：每一步都在組裝位置。
const assembledItems = (definition) =>
  definition.drawSteps.map((step) => ({ step, offset: ORIGIN, alpha: 1 }));

// 依清單順序畫出食物。origin 是食物座標 (0,0) 在目前畫布座標中的位置。
// clipRect 固定在組裝時的食物座標（和素材包重組工具相同），所以先裁切、再依位移移動圖層。
export const drawFood = (ctx, definition, images, { origin = ORIGIN, items = assembledItems(definition) } = {}) => {
  const assetSize = definition.canvas.width;
  for (const { step, offset, alpha } of items) {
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
    ctx.globalAlpha = step.opacity * alpha;
    if (step.rotation) {
      // manifest 的 rotation 以度為單位，繞圖片中心旋轉；目前兩包素材都是 0。
      ctx.translate(step.x, step.y);
      ctx.rotate((step.rotation * Math.PI) / 180);
      ctx.translate(-step.x, -step.y);
    }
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
  drawFood(ctx, food.definition, food.images, { origin: stage.foodOrigin, ...(items ? { items } : {}) });
};
