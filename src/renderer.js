// Canvas 繪圖。畫面與之後的 PNG Export 共用 drawFood，匯出時只換畫布與原點。

import { layerRect } from "./geometry.js";

// 依 zIndex 由下到上畫出食物。origin 是食物座標 (0,0) 在目前畫布座標中的位置。
// clipRect 用的是食物座標（和素材包重組工具相同），所以先裁切、再畫圖層。
export const drawFood = (ctx, definition, images, { origin = { x: 0, y: 0 } } = {}) => {
  const assetSize = definition.canvas.width;
  for (const step of definition.drawSteps) {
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
    ctx.globalAlpha = step.opacity;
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
export const renderStage = (ctx, viewport, food, stage) => {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, viewport.pixelWidth, viewport.pixelHeight);
  const k = viewport.dpr * viewport.scale;
  ctx.setTransform(k, 0, 0, k, viewport.dpr * viewport.offsetX, viewport.dpr * viewport.offsetY);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  drawFood(ctx, food.definition, food.images, { origin: stage.foodOrigin });
};
