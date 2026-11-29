import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cssToStage, fitViewport, layerRect, stageToCss } from "../src/geometry.js";

describe("fitViewport", () => {
  test("舞台等比縮放後置中，橫向畫面左右留白", () => {
    const viewport = fitViewport({ cssWidth: 800, cssHeight: 400, dpr: 2, stageWidth: 400, stageHeight: 400 });

    assert.equal(viewport.scale, 1);
    assert.equal(viewport.offsetX, 200);
    assert.equal(viewport.offsetY, 0);
    assert.equal(viewport.pixelWidth, 1600);
    assert.equal(viewport.pixelHeight, 800);
  });

  test("直向畫面上下留白", () => {
    const viewport = fitViewport({ cssWidth: 300, cssHeight: 600, dpr: 1, stageWidth: 400, stageHeight: 400 });

    assert.equal(viewport.scale, 0.75);
    assert.equal(viewport.offsetX, 0);
    assert.equal(viewport.offsetY, 150);
  });
});

describe("座標轉換", () => {
  test("舞台座標與畫面座標可以互相轉回，不會累積誤差", () => {
    const viewport = fitViewport({ cssWidth: 375, cssHeight: 520, dpr: 3, stageWidth: 448, stageHeight: 448 });
    let point = { x: 123.4, y: 301.7 };
    for (let i = 0; i < 100; i += 1) {
      const css = stageToCss(viewport, point.x, point.y);
      point = cssToStage(viewport, css.x, css.y);
    }

    assert.ok(Math.abs(point.x - 123.4) < 1e-9);
    assert.ok(Math.abs(point.y - 301.7) < 1e-9);
  });

  test("視窗縮放後，同一個舞台位置仍在相同的相對位置", () => {
    const small = fitViewport({ cssWidth: 320, cssHeight: 320, dpr: 1, stageWidth: 448, stageHeight: 448 });
    const large = fitViewport({ cssWidth: 640, cssHeight: 640, dpr: 1, stageWidth: 448, stageHeight: 448 });

    const a = stageToCss(small, 224, 100);
    const b = stageToCss(large, 224, 100);
    assert.deepEqual({ x: b.x / 640, y: b.y / 640 }, { x: a.x / 320, y: a.y / 320 });
  });
});

describe("layerRect", () => {
  test("x、y 是整張圖片的中心；尺寸照素材包重組工具取整數", () => {
    // 草莓果肉：scale 0.2457 → round(256 × 0.2457) = 63
    const rect = layerRect({ x: 114, y: 66, scale: 0.24568965517241378 }, 256);

    assert.deepEqual(rect, { left: 82.5, top: 34.5, size: 63 });
  });
});
