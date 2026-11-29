import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MATERIALS } from "../src/materials.js";
import { createMotion } from "../src/motion.js";

const FRAME = 1 / 60;
const degrees = (radians) => (radians * 180) / Math.PI;

// 模擬一次完整的操作：拿起、靜止、等速拖曳、停住、放開，記錄畫面上看到的數值。
const simulate = (material, { speed = 1200, reduced = false } = {}) => {
  const offset = { x: 0, y: 0 };
  const motion = createMotion({ objectIds: ["a"], getOffset: () => offset, materialOf: () => material, reducedMotion: reduced });
  const record = { peakScale: 1, heldScale: null, maxTilt: 0, maxStretch: 0, minAlongAfterDrop: 1, maxLagPx: 0, settleMs: null, lift: 0 };
  let time = 0;
  const visual = () => motion.visualFor("a");

  motion.pickUp(["a"], "a", { x: 0, y: 0 }, 0);
  for (let i = 0; i < 18; i += 1) {
    motion.step(FRAME);
    time += FRAME;
    if (visual().transform) record.peakScale = Math.max(record.peakScale, visual().transform.scale);
  }
  record.heldScale = visual().transform?.scale ?? 1;
  record.lift = visual().lift;

  for (let i = 0; i < 24; i += 1) {
    for (let k = 0; k < 2; k += 1) {
      time += FRAME / 2;
      offset.x += (speed * FRAME) / 2;
      motion.dragMove({ x: offset.x, y: 0 }, time * 1000);
    }
    motion.step(FRAME);
    const v = visual();
    if (v.transform) {
      record.peakScale = Math.max(record.peakScale, v.transform.scale);
      record.maxTilt = Math.max(record.maxTilt, Math.abs(degrees(v.transform.rotation)));
      record.maxStretch = Math.max(record.maxStretch, v.transform.along - 1);
    }
    record.maxLagPx = Math.max(record.maxLagPx, offset.x - v.offset.x);
  }
  for (let i = 0; i < 12; i += 1) {
    motion.step(FRAME);
    time += FRAME;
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
    test(`${material}：拿起後放大到 1.05～1.08 倍，彈一下也不超過 1.08，並浮起陰影`, () => {
      const r = simulate(material);

      assert.ok(r.heldScale >= 1.05 && r.heldScale <= 1.08, `held ${r.heldScale}`);
      assert.ok(r.peakScale <= 1.08, `peak ${r.peakScale}`);
      assert.ok(r.peakScale > r.heldScale, "拿起時應該有一點彈性過衝");
      assert.ok(r.lift > 0.95, `lift ${r.lift}`);
    });
  }
});

describe("拖曳", () => {
  for (const material of materials) {
    test(`${material}：依速度傾斜，再快也不超過 ±8°`, () => {
      const r = simulate(material, { speed: 20000 });

      assert.ok(r.maxTilt > 1, `應該有傾斜：${r.maxTilt}`);
      assert.ok(r.maxTilt <= 8 && r.maxTilt <= MATERIALS[material].maxTilt + 1e-9, `tilt ${r.maxTilt}`);
    });

    test(`${material}：位置跟隨有彈性但沒有明顯延遲（1200 px/s 時落後少於 50ms）`, () => {
      const r = simulate(material);

      assert.ok(r.maxLagPx > 0, "應該有一點跟隨感");
      assert.ok(r.maxLagPx / 1200 < 0.05, `lag ${Math.round((r.maxLagPx / 1200) * 1000)}ms`);
    });
  }

  test("柔軟的材質（奶油、海綿）拖曳時拉長，結實的（草莓）不變形", () => {
    assert.ok(simulate("cream").maxStretch > 0.02);
    assert.ok(simulate("sponge").maxStretch > 0.02);
    assert.equal(simulate("strawberry").maxStretch, 0);
  });

  test("材質之間有手感差異：草莓最俐落、海綿最沉", () => {
    const strawberry = simulate("strawberry");
    const sponge = simulate("sponge");

    assert.ok(strawberry.maxLagPx < sponge.maxLagPx);
    assert.ok(strawberry.heldScale > sponge.heldScale);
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

  test("柔軟的材質放下時會被壓扁再回彈", () => {
    assert.ok(simulate("cream").minAlongAfterDrop < 0.98);
    assert.ok(simulate("sponge").minAlongAfterDrop < 0.99);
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
});

describe("減少動態效果", () => {
  test("開啟時沒有放大、傾斜、彈簧延遲，位置直接跟著走，放開立刻停止動畫", () => {
    const r = simulate("cream", { reduced: true });

    assert.equal(r.peakScale, 1);
    assert.equal(r.maxTilt, 0);
    assert.equal(r.maxLagPx, 0);
    assert.ok(r.settleMs <= Math.ceil(FRAME * 1000));
    assert.deepEqual(r.finalOffset, r.releasedAt);
  });
});
