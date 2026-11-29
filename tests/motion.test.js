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
