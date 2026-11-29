// 手感動畫：只改變畫面呈現，不改零件的實際位置（實際位置在 scene.js）。
// - 位置：畫面上的位置用彈簧追實際位置，拖曳時有輕微的跟隨感；重設、拆開、復原時飛過去
// - 手勢（拿起到停穩）：放大、依速度傾斜、擠壓伸展、陰影浮起，以抓取點為中心變形
// 不碰 DOM，時間由呼叫端傳入，可以直接用 node --test 測。

import { LAYOUT_SPRING, materialParams } from "./materials.js";

const SUBSTEP = 1 / 240; // 固定小步長積分，避免大 dt 時彈簧發散
const MAX_DT = 1 / 20; // 分頁切回來等長間隔時，最多只推進這麼多
const VELOCITY_SMOOTHING = 0.05; // 指標速度的平滑時間（秒）
const VELOCITY_DECAY = 0.06; // 指標停住後速度歸零的時間常數（秒）
const IDLE_BEFORE_DECAY = 0.03; // 超過這麼久沒有移動才開始衰減
// 停穩門檻：小於這些值就直接對齊目標並停止動畫（肉眼看不出差別）。
const REST = { position: 0.05, scale: 0.0015, tilt: 0.08, squash: 0.0015, lift: 0.01, velocity: 0.05 };

const toRadians = (degrees) => (degrees * Math.PI) / 180;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// 一維彈簧（半隱式 Euler）。
const spring = (value) => ({ x: value, v: 0 });
const stepSpring = (s, target, { stiffness, damping }, dt) => {
  s.v += (-stiffness * (s.x - target) - damping * s.v) * dt;
  s.x += s.v * dt;
};
const springAtRest = (s, target, threshold) => Math.abs(s.x - target) < threshold && Math.abs(s.v) < REST.velocity;

export const createMotion = ({ objectIds, getOffset, materialOf, reducedMotion = false }) => {
  let reduced = reducedMotion;
  // 每個物件畫面上的位置；mode 決定用哪種彈簧追：follow（拖曳手感）或 layout（按鈕造成的移動）。
  const positions = new Map(
    objectIds.map((id) => {
      const offset = getOffset(id);
      return [id, { x: spring(offset.x), y: spring(offset.y), mode: "layout", material: materialParams(materialOf(id)) }];
    }),
  );
  let gestures = [];
  let held = null;

  const gestureOf = (objectId) => gestures.find((gesture) => gesture.ids.includes(objectId));

  const pickUp = (ids, primaryId, point, time) => {
    const material = materialParams(materialOf(primaryId));
    // 同一個物件上一個手勢還沒停穩時，接著用它的狀態，避免畫面跳一下。
    const previous = gestures.find((gesture) => gesture.ids.some((id) => ids.includes(id)));
    gestures = gestures.filter((gesture) => gesture !== previous);
    const primary = positions.get(primaryId);
    const gesture = {
      ids,
      primaryId,
      material,
      // 抓取點相對於零件的位置（扣掉零件畫面上的位移），放大與傾斜以它為中心。
      pivot: { x: point.x - primary.x.x, y: point.y - primary.y.x },
      scale: previous?.scale ?? spring(1),
      tilt: previous?.tilt ?? spring(0),
      squash: previous?.squash ?? spring(0),
      lift: previous?.lift ?? spring(0),
      axis: -Math.PI / 2,
      velocity: { x: 0, y: 0 },
      lastPoint: point,
      lastTime: time,
      idle: 0,
      held: true,
    };
    if (material.squash) gesture.squash.v += material.squash.pickupKick;
    for (const id of ids) positions.get(id).mode = "follow";
    gestures.push(gesture);
    held = gesture;
  };

  // 記錄指標速度（食物座標的 px/s），用來決定傾斜與拉長。
  const dragMove = (point, time) => {
    if (!held) return;
    const dt = Math.max(0.001, (time - held.lastTime) / 1000);
    const blend = Math.min(1, dt / VELOCITY_SMOOTHING);
    held.velocity.x += ((point.x - held.lastPoint.x) / dt - held.velocity.x) * blend;
    held.velocity.y += ((point.y - held.lastPoint.y) / dt - held.velocity.y) * blend;
    held.lastPoint = point;
    held.lastTime = time;
    held.idle = 0;
  };

  // 放開或取消：手勢繼續動畫直到停穩；放下時壓扁一下再回彈。
  const release = () => {
    if (!held) return;
    held.held = false;
    held.velocity = { x: 0, y: 0 };
    held.axis = -Math.PI / 2;
    if (held.material.squash) held.squash.v += held.material.squash.dropKick;
    held = null;
  };

  // 重設、拆開、復原：所有物件改用柔和的彈簧飛到新位置。
  const layoutChanged = () => {
    for (const position of positions.values()) position.mode = "layout";
  };

  const stepGesture = (gesture, dt) => {
    const m = gesture.material;
    if (gesture.held) {
      gesture.idle += dt;
      if (gesture.idle > IDLE_BEFORE_DECAY) {
        const decay = Math.exp(-dt / VELOCITY_DECAY);
        gesture.velocity.x *= decay;
        gesture.velocity.y *= decay;
      }
    }
    const { x: vx, y: vy } = gesture.velocity;
    const speed = Math.hypot(vx, vy);
    if (gesture.held && speed > 30) gesture.axis = Math.atan2(vy, vx);

    const scaleTarget = gesture.held ? m.pickupScale : 1;
    const tiltTarget = gesture.held ? clamp(vx * m.tiltPerSpeed, -m.maxTilt, m.maxTilt) : 0;
    const stretchTarget = gesture.held && m.squash ? Math.min(m.squash.maxStretch, speed * m.squash.stretchPerSpeed) : 0;
    const liftTarget = gesture.held ? 1 : 0;

    for (let t = 0; t < dt; t += SUBSTEP) {
      const h = Math.min(SUBSTEP, dt - t);
      stepSpring(gesture.scale, scaleTarget, m.scaleSpring, h);
      stepSpring(gesture.tilt, tiltTarget, m.tiltSpring, h);
      if (m.squash) stepSpring(gesture.squash, stretchTarget, m.squash.spring, h);
      stepSpring(gesture.lift, liftTarget, m.liftSpring, h);
    }
    // 傾斜與放大的上限是硬性的，彈簧過衝也不能超過。
    gesture.tilt.x = clamp(gesture.tilt.x, -m.maxTilt, m.maxTilt);

    const settled =
      !gesture.held &&
      springAtRest(gesture.scale, 1, REST.scale) &&
      springAtRest(gesture.tilt, 0, REST.tilt) &&
      springAtRest(gesture.squash, 0, REST.squash) &&
      springAtRest(gesture.lift, 0, REST.lift);
    return !settled;
  };

  const stepPosition = (id, position, dt) => {
    const target = getOffset(id);
    if (reduced) {
      position.x = spring(target.x);
      position.y = spring(target.y);
      return false;
    }
    const params = position.mode === "follow" ? position.material.follow : LAYOUT_SPRING;
    for (let t = 0; t < dt; t += SUBSTEP) {
      const h = Math.min(SUBSTEP, dt - t);
      stepSpring(position.x, target.x, params, h);
      stepSpring(position.y, target.y, params, h);
    }
    if (springAtRest(position.x, target.x, REST.position) && springAtRest(position.y, target.y, REST.position)) {
      position.x = spring(target.x);
      position.y = spring(target.y);
      return false;
    }
    return true;
  };

  // 推進動畫；回傳 true 表示還在動，呼叫端要繼續要下一幀。
  const step = (elapsedSeconds) => {
    const dt = Math.min(MAX_DT, Math.max(0, elapsedSeconds));
    let active = false;
    for (const [id, position] of positions) active = stepPosition(id, position, dt) || active;
    if (reduced) {
      gestures = gestures.filter((gesture) => gesture.held);
      return active || gestures.length > 0;
    }
    gestures = gestures.filter((gesture) => stepGesture(gesture, dt));
    return active || gestures.length > 0;
  };

  // 給 renderer：畫面上的位移，以及以抓取點為中心的變形（沒有手勢時為 null）。
  const visualFor = (objectId) => {
    const position = positions.get(objectId);
    const offset = { x: position.x.x, y: position.y.x };
    const gesture = gestureOf(objectId);
    if (!gesture) return { offset, transform: null, lift: 0 };
    if (reduced) return { offset, transform: null, lift: gesture.held ? 1 : 0 };
    const q = gesture.squash.x;
    return {
      offset,
      lift: Math.max(0, gesture.lift.x),
      transform: {
        pivot: gesture.pivot,
        scale: gesture.scale.x,
        rotation: toRadians(gesture.tilt.x),
        axis: gesture.axis,
        along: 1 + q, // 沿 axis 方向的縮放
        across: 1 / (1 + q), // 垂直方向，大致維持面積
      },
    };
  };

  return {
    pickUp,
    dragMove,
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
