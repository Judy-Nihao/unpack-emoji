// 存成圖片：用零件的實際位置（不含任何動畫效果）畫到一張新畫布，透明背景，裁到零件看得到的範圍。
// 只讀這張新畫布，不讀畫面上的主畫布（讀主畫布會讓 Chrome 改變之後的繪製方式，見 docs/HANDOFF.md 第 3 步）。

import { layerRect } from "./geometry.js";
import { drawFood } from "./renderer.js";

const DEFAULT_PADDING = 8; // 食物座標的像素
const DEFAULT_SCALE = 2; // 食物座標 1px 輸出成幾個像素

// 計算輸出範圍（食物座標）、圖片尺寸，以及畫的時候要用的原點與繪製清單。
export const exportLayout = (definition, renderItems, { padding = DEFAULT_PADDING, scale = DEFAULT_SCALE } = {}) => {
  const assetSize = definition.canvas.width;
  const assets = new Map(definition.assets.map((asset) => [asset.id, asset]));
  // 只留實際位置，去掉畫面上的位移、變形與陰影。
  const items = renderItems.map(({ step, offset, alpha = 1 }) => ({ step, offset, alpha }));

  const bounds = items.reduce(
    (acc, { step, offset }) => {
      const rect = layerRect(step, assetSize);
      const visible = assets.get(step.assetId)?.bounds ?? { left: 0, top: 0, width: assetSize, height: assetSize };
      const k = rect.size / assetSize;
      let left = offset.x + rect.left + visible.left * k;
      let top = offset.y + rect.top + visible.top * k;
      let right = left + visible.width * k;
      let bottom = top + visible.height * k;
      // 有 clipRect 的繪製步驟只算裁切後看得到的部分（clipRect 固定在組裝座標）。
      if (step.clipRect) {
        left = Math.max(left, step.clipRect.x);
        top = Math.max(top, step.clipRect.y);
        right = Math.min(right, step.clipRect.x + step.clipRect.width);
        bottom = Math.min(bottom, step.clipRect.y + step.clipRect.height);
        if (right <= left || bottom <= top) return acc;
      }
      return {
        left: Math.min(acc.left, left),
        top: Math.min(acc.top, top),
        right: Math.max(acc.right, right),
        bottom: Math.max(acc.bottom, bottom),
      };
    },
    { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
  );

  return {
    bounds,
    width: Math.ceil((bounds.right - bounds.left + padding * 2) * scale),
    height: Math.ceil((bounds.bottom - bounds.top + padding * 2) * scale),
    scale,
    origin: { x: padding - bounds.left, y: padding - bounds.top },
    items,
  };
};

const pad = (value) => String(value).padStart(2, "0");

export const exportFileName = (foodId, date = new Date()) =>
  `unpack-emoji-${foodId}-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.png`;

// 瀏覽器用：產生 PNG 並下載。
export const downloadPng = async (food, renderItems) => {
  const layout = exportLayout(food.definition, renderItems);
  const canvas = document.createElement("canvas");
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext("2d");
  ctx.scale(layout.scale, layout.scale);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  drawFood(ctx, food.definition, food.images, { origin: layout.origin, items: layout.items, pixelScale: layout.scale });

  const blob = await new Promise((resolve, reject) =>
    canvas.toBlob((result) => (result ? resolve(result) : reject(new Error("無法產生圖片"))), "image/png"),
  );
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), { href: url, download: exportFileName(food.definition.id) });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { width: layout.width, height: layout.height };
};
