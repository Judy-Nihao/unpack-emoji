import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, test } from "node:test";
import { buildFoodDefinition } from "../src/loader.js";
import { createScene } from "../src/scene.js";

const projectRoot = new URL("../", import.meta.url);
const readJson = async (relative) => JSON.parse(await readFile(new URL(relative, projectRoot), "utf8"));

const game = await readJson("data/game.json");
const cakeManifest = await readJson("assets/emoji-source/strawberry-shortcake/manifest.json");
const cake = buildFoodDefinition(cakeManifest, {
  id: "strawberry-shortcake",
  name: "草莓鮮奶油蛋糕",
  manifestUrl: "http://localhost/assets/emoji-source/strawberry-shortcake/manifest.json",
});

// 預設每張圖完全不透明；可以指定某些圖完全透明。
const masksFor = (definition, transparent = []) =>
  new Map(
    definition.assets.map((asset) => [
      asset.id,
      { width: 256, height: 256, alpha: new Uint8Array(256 * 256).fill(transparent.includes(asset.id) ? 0 : 255) },
    ]),
  );

const newCakeScene = () => createScene(cake, game.foods["strawberry-shortcake"], game);
const offsetOf = (scene, id) => scene.getOffset(id);
const drawOrder = (scene) => scene.getRenderItems().filter((item) => !item.ghost).map((item) => item.step.id);

// 從 from 拖到 to 再放開。
const drag = (scene, objectId, from, to) => {
  scene.beginDrag(objectId, from);
  scene.dragTo(to);
  return scene.endDrag();
};

const STRAWBERRY = { x: 114, y: 66 };
const FAR_AWAY = { x: 300, y: 300 };

describe("拿起與放下", () => {
  test("草莓在蛋糕上時，拿起果肉會連綠葉一起移動，放開後停在放開的位置", () => {
    const scene = newCakeScene();

    const result = drag(scene, "strawberry-fruit", STRAWBERRY, { x: 214, y: 26 });

    assert.equal(result.result, "taken-out");
    assert.equal(result.label, "整顆草莓");
    assert.deepEqual(offsetOf(scene, "strawberry-fruit"), { x: 100, y: -40 });
    assert.deepEqual(offsetOf(scene, "strawberry-calyx"), { x: 100, y: -40 });
  });

  test("草莓在蛋糕上時，抓綠葉也是拿起整顆草莓", () => {
    const scene = newCakeScene();

    drag(scene, "strawberry-calyx", { x: 130, y: 51 }, { x: 180, y: 51 });

    assert.deepEqual(offsetOf(scene, "strawberry-fruit"), { x: 50, y: 0 });
    assert.deepEqual(offsetOf(scene, "strawberry-calyx"), { x: 50, y: 0 });
  });

  test("拖曳中的零件畫在最上層", () => {
    const scene = newCakeScene();

    scene.beginDrag("sponge-lower", { x: 118, y: 156 });

    assert.equal(drawOrder(scene).at(-1), "sponge-lower");
  });

  test("零件不能被拖出舞台", () => {
    const scene = newCakeScene();

    drag(scene, "sponge-lower", { x: 118, y: 156 }, { x: 5000, y: -5000 });

    // 舞台在食物座標中的範圍是 -96 ~ 352；抓取點停在邊界上。
    assert.deepEqual(offsetOf(scene, "sponge-lower"), { x: 352 - 118, y: -96 - 156 });
  });
});

describe("不吸附：放在哪裡就停在哪裡", () => {
  test("放在原位附近，零件停在放開的位置，不會被吸回原位", () => {
    const scene = newCakeScene();
    drag(scene, "sponge-upper", { x: 119, y: 101 }, FAR_AWAY);

    const result = drag(scene, "sponge-upper", FAR_AWAY, { x: 119 + 4, y: 101 - 3 });

    assert.equal(result.result, "moved");
    assert.deepEqual(offsetOf(scene, "sponge-upper"), { x: 4, y: -3 });
  });

  test("拖曳中不會出現提示影子", () => {
    const scene = newCakeScene();
    drag(scene, "sponge-upper", { x: 119, y: 101 }, FAR_AWAY);

    scene.beginDrag("sponge-upper", FAR_AWAY);
    scene.dragTo({ x: 120, y: 102 });

    assert.equal(scene.getRenderItems().some((item) => item.ghost), false);
  });

  test("剛好放回原位時，前後順序恢復成組好的樣子", () => {
    const scene = newCakeScene();
    drag(scene, "sponge-upper", { x: 119, y: 101 }, FAR_AWAY);

    drag(scene, "sponge-upper", FAR_AWAY, { x: 119, y: 101 });

    assert.deepEqual(offsetOf(scene, "sponge-upper"), { x: 0, y: 0 });
    assert.deepEqual(drawOrder(scene), cake.drawSteps.map((step) => step.id));
    assert.equal(scene.isAssembled(), true);
  });
});

describe("草莓拆解", () => {
  test("草莓拿出蛋糕後，抓綠葉只會拔下綠葉", () => {
    const scene = newCakeScene();
    drag(scene, "strawberry-fruit", STRAWBERRY, { x: 214, y: 26 });

    const result = drag(scene, "strawberry-calyx", { x: 230, y: 11 }, { x: 280, y: 11 });

    assert.equal(result.label, "草莓葉");
    assert.deepEqual(offsetOf(scene, "strawberry-fruit"), { x: 100, y: -40 });
    assert.deepEqual(offsetOf(scene, "strawberry-calyx"), { x: 150, y: -40 });
  });

  test("葉子放在果肉旁邊也停在放開的位置，不會被接回去", () => {
    const scene = newCakeScene();
    drag(scene, "strawberry-fruit", STRAWBERRY, { x: 214, y: 26 });
    drag(scene, "strawberry-calyx", { x: 230, y: 11 }, { x: 280, y: 11 });

    drag(scene, "strawberry-calyx", { x: 280, y: 11 }, { x: 235, y: 15 });

    assert.deepEqual(offsetOf(scene, "strawberry-calyx"), { x: 105, y: -36 });
    assert.deepEqual(offsetOf(scene, "strawberry-fruit"), { x: 100, y: -40 });
  });

  test("葉子拔下後，拿果肉只會移動果肉", () => {
    const scene = newCakeScene();
    drag(scene, "strawberry-fruit", STRAWBERRY, { x: 214, y: 26 });
    drag(scene, "strawberry-calyx", { x: 230, y: 11 }, { x: 280, y: 11 });

    const result = drag(scene, "strawberry-fruit", { x: 214, y: 26 }, { x: 114, y: 66 });

    assert.equal(result.label, "草莓");
    assert.deepEqual(offsetOf(scene, "strawberry-fruit"), { x: 0, y: 0 });
    assert.deepEqual(offsetOf(scene, "strawberry-calyx"), { x: 150, y: -40 });
  });
});

describe("點擊判斷", () => {
  test("點到最上層零件的不透明處，就拿起那個零件", () => {
    const scene = newCakeScene();

    assert.equal(scene.hitTest({ x: 100, y: 80 }, masksFor(cake)), "strawberry-fruit");
  });

  test("最上層零件在該處透明時，點擊會穿過去選到下面的零件", () => {
    const scene = newCakeScene();
    const masks = masksFor(cake, ["strawberry-fruit"]);

    assert.equal(scene.hitTest({ x: 100, y: 80 }, masks), "top-back-frosting");
  });

  test("拿出來放在旁邊的零件，點擊位置跟著零件移動", () => {
    const scene = newCakeScene();
    drag(scene, "sponge-lower", { x: 118, y: 156 }, { x: 318, y: 156 });
    const masks = masksFor(cake);

    assert.equal(scene.hitTest({ x: 318, y: 156 }, masks), "sponge-lower");
  });

  test("點到完全空白處不會選到任何零件", () => {
    const scene = newCakeScene();

    assert.equal(scene.hitTest({ x: -80, y: -80 }, masksFor(cake)), null);
  });
});

describe("取消、復原與重設", () => {
  test("拖曳被取消時回到拿起前的位置與順序，不記入復原", () => {
    const scene = newCakeScene();
    scene.beginDrag("cream-filling", { x: 121, y: 128 });
    scene.dragTo(FAR_AWAY);

    scene.cancelDrag();

    assert.deepEqual(offsetOf(scene, "cream-filling"), { x: 0, y: 0 });
    assert.deepEqual(drawOrder(scene), cake.drawSteps.map((step) => step.id));
    assert.equal(scene.canUndo(), false);
    assert.equal(scene.isDragging(), false);
  });

  test("只點一下沒有移動，不記入復原", () => {
    const scene = newCakeScene();

    const result = drag(scene, "cream-filling", { x: 121, y: 128 }, { x: 121, y: 128 });

    assert.equal(result.result, "unchanged");
    assert.equal(scene.canUndo(), false);
  });

  test("復原一次退回一步", () => {
    const scene = newCakeScene();
    drag(scene, "sponge-lower", { x: 118, y: 156 }, { x: 218, y: 156 });
    drag(scene, "sponge-lower", { x: 218, y: 156 }, { x: 218, y: 256 });

    scene.undo();
    assert.deepEqual(offsetOf(scene, "sponge-lower"), { x: 100, y: 0 });
    scene.undo();
    assert.deepEqual(offsetOf(scene, "sponge-lower"), { x: 0, y: 0 });
    assert.equal(scene.canUndo(), false);
  });

  test("重設把所有零件組回去；重設後還能復原", () => {
    const scene = newCakeScene();
    drag(scene, "sponge-lower", { x: 118, y: 156 }, { x: 218, y: 156 });
    drag(scene, "strawberry-fruit", STRAWBERRY, FAR_AWAY);

    scene.reset();
    assert.equal(scene.isAssembled(), true);
    assert.deepEqual(drawOrder(scene), cake.drawSteps.map((step) => step.id));

    scene.undo();
    assert.deepEqual(offsetOf(scene, "sponge-lower"), { x: 100, y: 0 });
  });

  test("已經組好時重設不會記入復原", () => {
    const scene = newCakeScene();

    scene.reset();

    assert.equal(scene.canUndo(), false);
  });
});

describe("圖層順序", () => {
  const manifestOrder = () => cake.drawSteps.map((step) => step.id);
  const layerIds = (scene) => scene.getLayers().map((layer) => layer.id);

  test("圖層清單由上到下列出零件與名稱", () => {
    const scene = newCakeScene();

    assert.deepEqual(
      scene.getLayers().map((layer) => [layer.id, layer.label]),
      [
        ["strawberry-calyx", "草莓葉"],
        ["strawberry-fruit", "草莓"],
        ["top-back-frosting", "奶油外層"],
        ["sponge-upper", "上層蛋糕"],
        ["cream-filling", "鮮奶油夾層"],
        ["sponge-lower", "下層蛋糕"],
      ],
    );
  });

  test("拖曳放下後回到原本的圖層位置，不會自動疊到最上層", () => {
    const scene = newCakeScene();

    drag(scene, "top-back-frosting", { x: 129, y: 126 }, { x: 135, y: 126 });

    assert.deepEqual(drawOrder(scene), manifestOrder());
  });

  test("跨多層排序只需一次復原；重設還原順序", () => {
    const scene = newCakeScene();
    const original = layerIds(scene);
    assert.equal(scene.reorderLayer("sponge-lower", 0), true);
    assert.deepEqual(layerIds(scene), ["sponge-lower", ...original.slice(0, -1)]);
    scene.undo();
    assert.deepEqual(layerIds(scene), original);
    assert.equal(scene.canUndo(), false);
    assert.equal(scene.reorderLayer("strawberry-calyx", 5), true);
    assert.deepEqual(layerIds(scene), [...original.slice(1), "strawberry-calyx"]);
    scene.reset();
    assert.deepEqual(layerIds(scene), original);
  });

  test("原位或無效排序不產生復原紀錄", () => {
    const scene = newCakeScene();
    for (const [id, target] of [["strawberry-calyx", 0], ["missing", 2], ["sponge-lower", -1], ["sponge-lower", 6]]) {
      assert.equal(scene.reorderLayer(id, target), false);
    }
    assert.equal(scene.canUndo(), false);
    assert.deepEqual(drawOrder(scene), manifestOrder());
  });

  test("上移、下移改變前後順序；最上層不能再上移、最下層不能再下移", () => {
    const scene = newCakeScene();

    assert.equal(scene.moveLayer("strawberry-fruit", "down"), true);
    assert.deepEqual(layerIds(scene).slice(0, 3), ["strawberry-calyx", "top-back-frosting", "strawberry-fruit"]);
    assert.equal(scene.moveLayer("strawberry-calyx", "up"), false);
    assert.equal(scene.moveLayer("sponge-lower", "down"), false);
    const [top, , , , , bottom] = scene.getLayers();
    assert.equal(top.canMoveUp, false);
    assert.equal(bottom.canMoveDown, false);
  });

  test("畫面與點擊都照新的前後順序：草莓移到奶油下面後，點同一處會選到奶油", () => {
    const scene = newCakeScene();
    scene.moveLayer("strawberry-fruit", "down");

    assert.ok(drawOrder(scene).indexOf("strawberry-fruit") < drawOrder(scene).indexOf("top-back-frosting"));
    assert.equal(scene.hitTest({ x: 100, y: 80 }, masksFor(cake)), "top-back-frosting");
  });

  test("調整圖層可以復原；重設會恢復原本的圖層順序", () => {
    const scene = newCakeScene();
    scene.moveLayer("sponge-lower", "up");
    scene.moveLayer("sponge-lower", "up");

    scene.undo();
    assert.deepEqual(layerIds(scene).slice(-2), ["sponge-lower", "cream-filling"]);
    assert.equal(scene.isAssembled(), false);

    scene.reset();
    assert.deepEqual(drawOrder(scene), manifestOrder());
    assert.equal(scene.isAssembled(), true);
  });

  test("拖曳中的零件暫時畫在最上層，取消後回到原本的圖層", () => {
    const scene = newCakeScene();
    scene.moveLayer("strawberry-fruit", "down");

    scene.beginDrag("sponge-lower", { x: 118, y: 156 });
    assert.equal(drawOrder(scene).at(-1), "sponge-lower");
    scene.cancelDrag();

    assert.equal(layerIds(scene).at(-1), "sponge-lower");
  });
});

describe("拆開", () => {
  test("拆開後每個零件移到 game.json 設定的位置，可以復原", () => {
    const scene = newCakeScene();
    const exploded = game.foods["strawberry-shortcake"].exploded;

    scene.explode();

    for (const object of cake.objects) assert.deepEqual(offsetOf(scene, object.id), exploded[object.id]);
    assert.equal(scene.isAssembled(), false);
    scene.undo();
    assert.equal(scene.isAssembled(), true);
  });

  test("拆開後草莓的果肉與綠葉仍在一起", () => {
    const scene = newCakeScene();

    scene.explode();

    assert.deepEqual(offsetOf(scene, "strawberry-fruit"), offsetOf(scene, "strawberry-calyx"));
  });
});

describe("查詢會一起拿起的零件", () => {
  test("idsFor 回答點某個零件會拿起哪些零件，不改變任何狀態", () => {
    const scene = newCakeScene();

    assert.deepEqual(scene.idsFor("strawberry-fruit"), ["strawberry-fruit", "strawberry-calyx"]);
    assert.deepEqual(scene.idsFor("sponge-lower"), ["sponge-lower"]);
    assert.equal(scene.isDragging(), false);
    assert.equal(scene.canUndo(), false);
  });
});

describe("遊戲規則檢查", () => {
  test("game.json 的 nudge 指到不存在的零件時列出問題", () => {
    assert.throws(
      () => createScene(cake, { nudge: "ghost-berry" }, game),
      (error) => error.details.some((d) => d.includes("ghost-berry")),
    );
  });

  test("game.json 指定了不存在的材質時列出問題", () => {
    const rules = { materials: { "sponge-lower": "jelly", ghost: "cream" } };

    assert.throws(
      () => createScene(cake, rules, game),
      (error) => error.details.some((d) => d.includes("jelly")) && error.details.some((d) => d.includes("ghost")),
    );
  });

  test("game.json 引用不存在的零件或群組時，一次列出所有問題", () => {
    const rules = {
      labels: { ghost: "鬼" },
      exploded: { nobody: { x: 0, y: 0 } },
      groups: { "no-such-group": { label: "x" }, "strawberry-topping": { pluckable: ["sponge-lower"] } },
    };

    assert.throws(
      () => createScene(cake, rules, game),
      (error) =>
        error.details.length === 4 &&
        ["ghost", "nobody", "no-such-group", "sponge-lower"].every((id) => error.details.some((d) => d.includes(id))),
    );
  });
});
