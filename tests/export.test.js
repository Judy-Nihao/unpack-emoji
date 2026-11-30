import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, test } from "node:test";
import { exportFileName, exportLayout } from "../src/export.js";
import { buildFoodDefinition } from "../src/loader.js";
import { createScene } from "../src/scene.js";

const projectRoot = new URL("../", import.meta.url);
const readJson = async (relative) => JSON.parse(await readFile(new URL(relative, projectRoot), "utf8"));
const game = await readJson("data/game.json");
const cake = buildFoodDefinition(await readJson("assets/emoji-source/strawberry-shortcake/manifest.json"), {
  id: "strawberry-shortcake",
  name: "草莓鮮奶油蛋糕",
  manifestUrl: "http://localhost/assets/emoji-source/strawberry-shortcake/manifest.json",
});
const newScene = () => createScene(cake, game.foods["strawberry-shortcake"], game);

describe("存成圖片的範圍", () => {
  test("組好的蛋糕：範圍剛好包住所有零件看得到的部分，四周留邊距", () => {
    const layout = exportLayout(cake, newScene().getRenderItems(), { padding: 8, scale: 2 });

    // 奶油外層的可見範圍（bounds.left 12、top 39、232×177，縮放 0.918）決定左、右、下緣；草莓葉決定上緣。
    assert.ok(layout.bounds.left > 0 && layout.bounds.left < 30, `left ${layout.bounds.left}`);
    assert.ok(layout.bounds.top > 0 && layout.bounds.top < 40, `top ${layout.bounds.top}`);
    assert.equal(layout.width, Math.ceil((layout.bounds.right - layout.bounds.left + 16) * 2));
    assert.equal(layout.height, Math.ceil((layout.bounds.bottom - layout.bounds.top + 16) * 2));
  });

  test("零件拿到旁邊後，範圍跟著擴大", () => {
    const scene = newScene();
    const before = exportLayout(cake, scene.getRenderItems(), { padding: 8, scale: 2 });
    scene.beginDrag("sponge-lower", { x: 118, y: 156 });
    scene.dragTo({ x: 318, y: 156 });
    scene.endDrag();

    const after = exportLayout(cake, scene.getRenderItems(), { padding: 8, scale: 2 });

    assert.ok(after.bounds.right > before.bounds.right + 150);
    assert.ok(after.width > before.width);
  });

  test("畫面原點把範圍左上角對到圖片的邊距位置", () => {
    const layout = exportLayout(cake, newScene().getRenderItems(), { padding: 8, scale: 2 });

    assert.deepEqual(layout.origin, { x: 8 - layout.bounds.left, y: 8 - layout.bounds.top });
  });

  test("只用實際位置：即使傳入帶有動畫效果與選取描邊的清單，也忽略畫面上的位移、變形與描邊", () => {
    const items = newScene().getRenderItems();
    const animated = items.map((item) => ({
      ...item,
      visualOffset: { x: 50, y: 50 },
      transform: { pivot: { x: 0, y: 0 }, scale: 1.07, rotation: 0, axis: 0, along: 1, across: 1 },
      lift: 1,
      selected: true,
    }));

    assert.deepEqual(exportLayout(cake, animated).bounds, exportLayout(cake, items).bounds);
    assert.ok(exportLayout(cake, animated).items.every((item) => !item.transform && !item.lift && !item.selected));
  });
});

describe("檔名", () => {
  test("用食物 id 和本地時間，只含英數與連字號", () => {
    const name = exportFileName("strawberry-shortcake", new Date(2026, 10, 29, 21, 5, 9));

    assert.equal(name, "unpack-emoji-strawberry-shortcake-20261129-210509.png");
  });
});
