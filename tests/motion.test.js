import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MATERIALS } from "../src/materials.js";
import { createMotion } from "../src/motion.js";

const FRAME = 1 / 60;
const degrees = (radians) => (radians * 180) / Math.PI;

// 模擬一次完整的操作：拿起、按住不動、等速拖曳、放開，記錄畫面上看到的數值。
const simulate = (material, { speed = 1200, reduced = false } = {}) => {
  const offset = { x: 0, y: 0 };
  const motion = createMotion({ objectIds: ["a"], getOffset: () => offset, materialOf: () => material, reducedMotion: reduced });
  const record = {
    peakScale: 1,
    scaleSamples: [],
    maxTilt: 0,
    maxDeformWhileHeld: 0,
    maxLagPx: 0,
    minAlongAfterDrop: 1,
    settleMs: null,
    lift: 0,
  };
  const visual = () => motion.visualFor("a");
  const sampleHeld = () => {
    const v = visual();
    if (!v.transform) return;
    record.peakScale = Math.max(record.peakScale, v.transform.scale);
    record.scaleSamples.push(v.transform.scale);
    record.maxTilt = Math.max(record.maxTilt, Math.abs(degrees(v.transform.rotation)));
    record.maxDeformWhileHeld = Math.max(record.maxDeformWhileHeld, Math.abs(v.transform.along - 1), Math.abs(v.transform.across - 1));
  };

  motion.pickUp(["a"], "a", { x: 0, y: 0 });
  for (let i = 0; i < 30; i += 1) {
    motion.step(FRAME);
    sampleHeld();
  }
  record.heldScale = visual().transform?.scale ?? 1;
  record.lift = visual().lift;

  for (let i = 0; i < 24; i += 1) {
    offset.x += speed * FRAME;
    motion.step(FRAME);
    sampleHeld();
    record.maxLagPx = Math.max(record.maxLagPx, Math.abs(offset.x - visual().offset.x));
  }

  motion.release();
  const releasedAt = { ...offset };
  let elapsed = 0;
  for (let i = 0; i < 120; i += 1) {
    const active = motion.step(FRAME);
    elapsed += FRAME;
    const v = visual();
    if (v.transform) record.minAlongAfterDrop = Math.min(record.minAlongAfterDrop, v.transform.along);
    if (!active) {
      record.settleMs = Math.round(elapsed * 1000);
      break;
    }
  }
  record.finalOffset = visual().offset;
  record.releasedAt = releasedAt;
  record.finalTransform = visual().transform;
  return record;
};

const materials = Object.keys(MATERIALS);

describe("拿起", () => {
  for (const material of materials) {
    test(`${material}：拿起時放大到 1.05～1.08 倍並彈一下，最高不超過 1.08，並浮起陰影`, () => {
      const r = simulate(material);

      assert.ok(r.heldScale >= 1.05 && r.heldScale <= 1.08, `held ${r.heldScale}`);
      assert.ok(r.peakScale <= 1.08, `peak ${r.peakScale}`);
      assert.ok(r.peakScale > r.heldScale + 0.002, "拿起時應該有一點彈性過衝");
      assert.ok(r.lift > 0.95, `lift ${r.lift}`);
    });

    test(`${material}：彈一下後 200ms 內穩住，按住時不再晃`, () => {
      const r = simulate(material);
      // 前 12 幀（200ms）之後的每一幀，放大倍率都已穩定在目標附近。
      const afterPop = r.scaleSamples.slice(12);

      for (const scale of afterPop) assert.ok(Math.abs(scale - r.heldScale) < 0.002, `scale ${scale} vs ${r.heldScale}`);
    });
  }
});

describe("按住拖曳", () => {
  for (const material of materials) {
    test(`${material}：位置完全貼著指標，不傾斜、不變形`, () => {
      const r = simulate(material, { speed: 3000 });

      assert.equal(r.maxLagPx, 0);
      assert.equal(r.maxTilt, 0);
      assert.ok(r.maxDeformWhileHeld < 1e-9, `deform ${r.maxDeformWhileHeld}`);
    });
  }

  test("材質之間的拿起手感不同：草莓放大最多、海綿最少", () => {
    assert.ok(simulate("strawberry").heldScale > simulate("sponge").heldScale);
  });
});

describe("放下", () => {
  for (const material of materials) {
    test(`${material}：拆開的零件小幅移動後立刻放開，每一幀都停在最後位置`, () => {
      const offset = { x: 100, y: -40 };
      const motion = createMotion({ objectIds: ["a"], getOffset: () => offset, materialOf: () => material });
      motion.pickUp(["a"], "a", { x: 140, y: 20 });
      motion.step(FRAME);
      offset.x += 0.5;
      offset.y -= 0.25;
      assert.deepEqual(motion.visualFor("a").offset, offset);
      // pointermove 和 pointerup 可以發生在同一個動畫幀，不能依賴 step 先執行。
      motion.release();
      for (let frame = 0; frame < 60; frame += 1) {
        assert.deepEqual(motion.visualFor("a").offset, offset, `放開後第 ${frame} 幀不應往舊位置移動`);
        motion.step(FRAME);
      }
    });
  }

  for (const material of materials) {
    test(`${material}：放下後 350ms 內停穩，停在放開的位置`, () => {
      const r = simulate(material);

      assert.ok(r.settleMs !== null && r.settleMs <= 350, `settle ${r.settleMs}ms`);
      assert.deepEqual(r.finalOffset, r.releasedAt);
      assert.equal(r.finalTransform, null, "停穩後不再有任何變形");
    });
  }

  test("柔軟的材質（奶油、海綿）放下時會被壓扁再回彈，草莓不變形", () => {
    assert.ok(simulate("cream").minAlongAfterDrop < 0.98);
    assert.ok(simulate("sponge").minAlongAfterDrop < 0.99);
    assert.equal(simulate("strawberry").minAlongAfterDrop, 1);
  });
});

describe("小幅移動後放下（使用者回報：看起來會被吸回去）", async () => {
  const { readFile } = await import("node:fs/promises");
  const { buildFoodDefinition } = await import("../src/loader.js");
  const { createScene } = await import("../src/scene.js");
  const { layerRect } = await import("../src/geometry.js");
  const root = new URL("../", import.meta.url);
  const readJson = async (relative) => JSON.parse(await readFile(new URL(relative, root), "utf8"));
  const game = await readJson("data/game.json");
  const cake = buildFoodDefinition(await readJson("assets/emoji-source/strawberry-shortcake/manifest.json"), {
    id: "strawberry-shortcake",
    name: "草莓鮮奶油蛋糕",
    manifestUrl: "http://localhost/assets/emoji-source/strawberry-shortcake/manifest.json",
  });
  const rules = game.foods["strawberry-shortcake"];

  // 下層蛋糕畫面上看得到的左右邊緣（套用位移與手勢變形）。
  const visibleEdges = (motion, scene) => {
    const step = cake.drawSteps.find((s) => s.id === "sponge-lower");
    const asset = cake.assets.find((a) => a.id === "sponge-lower");
    const rect = layerRect(step, 256);
    const k = rect.size / 256;
    const left = rect.left + asset.bounds.left * k;
    const right = left + asset.bounds.width * k;
    const { offset, transform } = motion.visualFor("sponge-lower");
    if (!transform) return { left: left + offset.x, right: right + offset.x };
    const sx = transform.scale * transform.across;
    const map = (x) => offset.x + transform.pivot.x + (x - transform.pivot.x) * sx;
    return { left: map(left), right: map(right) };
  };

  test("實際拖曳：微調後放開，左右邊緣都保持在放開時的位置", () => {
    const scene = createScene(cake, rules, game);
    scene.explode();
    const motion = createMotion({
      objectIds: cake.objects.map((o) => o.id), getOffset: scene.getOffset, materialOf: (id) => rules.materials[id],
    });
    const grab = { x: 50, y: 260 };
    const { ids } = scene.beginDrag("sponge-lower", grab);
    motion.pickUp(ids, "sponge-lower", grab, scene.centerOf(ids), { deform: false });
    for (let frame = 0; frame < 30; frame += 1) motion.step(FRAME);
    scene.dragTo({ x: grab.x + 1, y: grab.y });
    const releasedEdges = visibleEdges(motion, scene);
    scene.endDrag();
    motion.release();
    for (let frame = 0; frame < 60; frame += 1) motion.step(FRAME);
    const settledEdges = visibleEdges(motion, scene);
    assert.ok(Math.abs(settledEdges.right - releasedEdges.right) < 0.01,
      `放開後右緣往回縮 ${releasedEdges.right - settledEdges.right}px（只拖動了 1px）`);
    assert.ok(Math.abs(settledEdges.left - releasedEdges.left) < 0.01);
  });

  test("按住零件邊緣移動 6px 後放下，回彈時零件中心不動，不會往抓取點縮回", () => {
    const scene = createScene(cake, rules, game);
    const motion = createMotion({
      objectIds: cake.objects.map((o) => o.id),
      getOffset: scene.getOffset,
      materialOf: (id) => rules.materials[id],
    });
    // 抓在下層蛋糕的左緣附近（不是中心）。
    const grab = { x: 40, y: 170 };
    const { ids } = scene.beginDrag("sponge-lower", grab);
    motion.pickUp(ids, "sponge-lower", grab, scene.centerOf(ids));
    for (let i = 0; i < 20; i += 1) motion.step(FRAME);
    scene.dragTo({ x: grab.x + 6, y: grab.y });
    motion.step(FRAME);
    scene.endDrag();
    motion.release();

    const centers = [];
    let frames = 0;
    do {
      const { left, right } = visibleEdges(motion, scene);
      centers.push((left + right) / 2);
      frames += 1;
    } while (motion.step(FRAME) && frames < 120);
    const { left, right } = visibleEdges(motion, scene);
    centers.push((left + right) / 2);

    const finalCenter = centers.at(-1);
    for (const center of centers) assert.ok(Math.abs(center - finalCenter) < 0.01, `center drift ${center - finalCenter}`);
  });
});

describe("重設、拆開、復原的移動", () => {
  test("零件以動畫飛到新位置，最後完全對齊", () => {
    const offset = { x: 0, y: 0 };
    const motion = createMotion({ objectIds: ["a"], getOffset: () => offset, materialOf: () => "cream" });
    offset.x = 100;
    motion.layoutChanged();

    motion.step(FRAME);
    const midway = motion.visualFor("a").offset.x;
    let frames = 0;
    while (motion.step(FRAME) && frames < 600) frames += 1;

    assert.ok(midway > 0 && midway < 100, `第一幀應該在半路：${midway}`);
    assert.deepEqual(motion.visualFor("a").offset, { x: 100, y: 0 });
  });

  test("飛行途中拿起零件，零件立刻貼到指標所在的位置", () => {
    const offset = { x: 0, y: 0 };
    const motion = createMotion({ objectIds: ["a"], getOffset: () => offset, materialOf: () => "cream" });
    offset.x = 100;
    motion.layoutChanged();
    motion.step(FRAME);

    motion.pickUp(["a"], "a", { x: 40, y: 0 });
    offset.x = 130;
    motion.step(FRAME);

    assert.deepEqual(motion.visualFor("a").offset, { x: 130, y: 0 });
  });
});

describe("減少動態效果", () => {
  test("開啟時沒有放大、彈跳，放開立刻停止動畫", () => {
    const r = simulate("cream", { reduced: true });

    assert.equal(r.peakScale, 1);
    assert.equal(r.maxLagPx, 0);
    assert.ok(r.settleMs <= Math.ceil(FRAME * 1000));
    assert.deepEqual(r.finalOffset, r.releasedAt);
  });
});
