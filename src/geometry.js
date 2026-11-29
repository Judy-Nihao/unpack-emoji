// 座標轉換。三種座標：
// - 食物座標：manifest 的 256×256 組裝座標
// - 舞台座標：整個料理區（食物 + 周邊空間），食物座標加上 foodOrigin
// - CSS 座標：畫布在頁面上的 CSS 像素；乘上 dpr 才是畫布實際像素

// 把舞台等比縮放進畫布並置中。
export const fitViewport = ({ cssWidth, cssHeight, dpr, stageWidth, stageHeight }) => {
  const scale = Math.min(cssWidth / stageWidth, cssHeight / stageHeight);
  return {
    cssWidth,
    cssHeight,
    dpr,
    scale,
    offsetX: (cssWidth - stageWidth * scale) / 2,
    offsetY: (cssHeight - stageHeight * scale) / 2,
    pixelWidth: Math.round(cssWidth * dpr),
    pixelHeight: Math.round(cssHeight * dpr),
  };
};

export const stageToCss = (viewport, x, y) => ({
  x: viewport.offsetX + x * viewport.scale,
  y: viewport.offsetY + y * viewport.scale,
});

export const cssToStage = (viewport, x, y) => ({
  x: (x - viewport.offsetX) / viewport.scale,
  y: (y - viewport.offsetY) / viewport.scale,
});

// 圖層在食物座標中佔的正方形。尺寸取整數，和素材包 tools/reassemble.mjs 一致；位置保留小數，拖曳時才不會一格一格跳。
export const layerRect = ({ x, y, scale }, assetSize) => {
  const size = Math.round(assetSize * scale);
  return { left: x - size / 2, top: y - size / 2, size };
};
