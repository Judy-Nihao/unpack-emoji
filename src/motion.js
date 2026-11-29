// 手感動畫：只改變畫面呈現，不改零件的實際位置（實際位置在 scene.js）。
// - 按住時：零件完全貼著指標，不落後、不傾斜、不變形（使用者決定，見 docs/PRODUCT_LOG.md）
// - 實際拖曳（deform: false）：輪廓不縮放、不壓扁，只有陰影浮起與落下
// - 提示與存圖的裝飾動畫：以零件中心放大一下下並彈一次，陰影浮起
//   （不用抓取點當中心：放開縮回時零件會往抓取點收，小幅移動看起來像被吸回原位）
// - 放下：放大回彈，柔軟材質壓扁再彈回，陰影落下
// - 組回原樣、拆開、復原：零件以柔和的彈簧飛到新位置
// 不碰 DOM，時間由呼叫端傳入，可以直接用 node --test 測。

import { LAYOUT_SPRING, materialParams } from "./materials.js";

const SUBSTEP = 1 / 240; // 固定小步長積分，避免大 dt 時彈簧發散
const MAX_DT = 1 / 20; // 分頁切回來等長間隔時，最多只推進這麼多
const DROP_AXIS = -Math.PI / 2; // 放下時沿垂直方向壓扁
// 停穩門檻：小於這些值就直接對齊目標並停止動畫（肉眼看不出差別）。
const REST = { position: 0.05, scale: 0.0015, squash: 0.0015, lift: 0.01, velocity: 0.05 };

// 一維彈簧（半隱式 Euler）。
const spring = (value) => ({ x: value, v: 0 });
const stepSpring = (s, target, { stiffness, damping }, dt) => {
  s.v += (-stiffness * (s.x - target) - damping * s.v) * dt;
  s.x += s.v * dt;
};
const springAtRest = (s, target, threshold) => Math.abs(s.x - target) < threshold && Math.abs(s.v) < REST.velocity;
const integrate = (dt, update) => {
  for (let t = 0; t < dt; t += SUBSTEP) update(Math.min(SUBSTEP, dt - t));
};

export const createMotion = ({ objectIds, getOffset, materialOf, reducedMotion = false }) => {
  let reduced = reducedMotion;
  // 每個物件畫面上的位置。held 為 true 時直接等於實際位置；否則用柔和的彈簧追（組回原樣、拆開、復原）。
  const positions = new Map(
    objectIds.map((id) => {
      const offset = getOffset(id);
      return [id, { x: spring(offset.x), y: spring(offset.y), held: false }];
    }),
  );
  let gestures = [];
  let held = null;

  const gestureOf = (objectId) => gestures.find((gesture) => gesture.ids.includes(objectId));

  const snapTo = (position, target) => {
    position.x = spring(target.x);
    position.y = spring(target.y);
  };

  // center：零件看得到的範圍的中心（scene.centerOf）；沒給時退回用抓取點。
  const pickUp = (ids, primaryId, point, center = point, { deform = true } = {}) => {
    // 同一個物件上一個手勢還沒停穩時，接著用它的狀態，避免畫面跳一下。
    const previous = gestures.find((gesture) => gesture.ids.some((id) => ids.includes(id)));
    gestures = gestures.filter((gesture) => gesture !== previous);
    // 正在飛行中的零件被拿起時，立刻貼到實際位置，之後完全跟著指標。
    for (const id of ids) {
      const position = positions.get(id);
      position.held = true;
      snapTo(position, getOffset(id));
    }
    const primaryOffset = getOffset(primaryId);
    const gesture = {
      ids,
      deform,
      material: materialParams(materialOf(primaryId)),
      // 變形中心相對於零件的位置：放大、回彈、壓扁都以零件中心為準，放下時中心不動。
      pivot: { x: center.x - primaryOffset.x, y: center.y - primaryOffset.y },
      scale: previous?.scale ?? spring(1),
      squash: previous?.squash ?? spring(0),
      lift: previous?.lift ?? spring(0),
      held: true,
    };
    gestures.push(gesture);
    held = gesture;
  };

  // 放開或取消：手勢繼續動畫直到停穩；柔軟材質放下時壓扁一下再回彈。
  const release = () => {
    if (!held) return;
    held.held = false;
    if (held.deform && held.material.squash) held.squash.v += held.material.squash.dropKick;
    for (const id of held.ids) {
      const position = positions.get(id);
      // move 與 release 之間不一定有動畫幀；先同步最終位置，放下時不回追舊位置。
      snapTo(position, getOffset(id));
      position.held = false;
    }
    held = null;
  };

  // 組回原樣、拆開、復原：所有物件用柔和的彈簧飛到新位置。
  const layoutChanged = () => {
    for (const position of positions.values()) position.held = false;
  };

  const stepGesture = (gesture, dt) => {
    const m = gesture.material;
    const scaleTarget = gesture.held && gesture.deform ? m.pickupScale : 1;
    const scaleSpring = gesture.held ? m.pickupSpring : m.dropSpring;
    integrate(dt, (h) => {
      stepSpring(gesture.scale, scaleTarget, scaleSpring, h);
      if (m.squash) stepSpring(gesture.squash, 0, m.squash.spring, h);
      stepSpring(gesture.lift, gesture.held ? 1 : 0, m.liftSpring, h);
    });
    const settled =
      !gesture.held &&
      springAtRest(gesture.scale, 1, REST.scale) &&
      springAtRest(gesture.squash, 0, REST.squash) &&
      springAtRest(gesture.lift, 0, REST.lift);
    return !settled;
  };

  const stepPosition = (id, position, dt) => {
    const target = getOffset(id);
    if (reduced || position.held) {
      snapTo(position, target);
      return false;
    }
    integrate(dt, (h) => {
      stepSpring(position.x, target.x, LAYOUT_SPRING, h);
      stepSpring(position.y, target.y, LAYOUT_SPRING, h);
    });
    if (springAtRest(position.x, target.x, REST.position) && springAtRest(position.y, target.y, REST.position)) {
      snapTo(position, target);
      return false;
    }
    return true;
  };

  // 推進動畫；回傳 true 表示還在動，呼叫端要繼續要下一幀。
  const step = (elapsedSeconds) => {
    const dt = Math.min(MAX_DT, Math.max(0, elapsedSeconds));
    let active = false;
    for (const [id, position] of positions) active = stepPosition(id, position, dt) || active;
    gestures = reduced ? gestures.filter((gesture) => gesture.held) : gestures.filter((gesture) => stepGesture(gesture, dt));
    return active || gestures.length > 0;
  };

  // 給 renderer：畫面上的位移，以及以抓取點為中心的變形（沒有手勢時為 null）。
  const visualFor = (objectId) => {
    const position = positions.get(objectId);
    const offset = position.held || reduced ? getOffset(objectId) : { x: position.x.x, y: position.y.x };
    const gesture = gestureOf(objectId);
    if (!gesture) return { offset, transform: null, lift: 0 };
    if (reduced) return { offset, transform: null, lift: gesture.held ? 1 : 0 };
    if (!gesture.deform) return { offset, transform: null, lift: Math.max(0, gesture.lift.x) };
    const q = gesture.squash.x;
    return {
      offset,
      lift: Math.max(0, gesture.lift.x),
      transform: {
        pivot: gesture.pivot,
        scale: gesture.scale.x,
        rotation: 0,
        axis: DROP_AXIS,
        along: 1 + q, // 沿垂直方向的縮放（放下時小於 1 = 壓扁）
        across: 1 / (1 + q), // 水平方向，大致維持面積
      },
    };
  };

  return {
    pickUp,
    release,
    layoutChanged,
    step,
    visualFor,
    isHolding: () => held !== null,
    setReducedMotion: (value) => {
      reduced = value;
    },
  };
};
