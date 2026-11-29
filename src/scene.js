// 場景狀態：每個物件的實際位置、前後順序、拖曳、吸附、復原與重設。
// 不碰 DOM 與 Canvas。位置以「相對於組裝位置的位移」記錄，(0,0) 就是在原位。
// 只有這個模組能改狀態；renderer 透過 getRenderItems 讀取。

import { layerRect } from "./geometry.js";
import { createHistory } from "./history.js";
import { alphaAt } from "./loader.js";

const ORIGIN = Object.freeze({ x: 0, y: 0 });
const samePoint = (a, b) => a.x === b.x && a.y === b.y;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const insideRect = (point, rect) =>
  point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height;

// 檢查 game.json 裡這份食物的規則有沒有引用不存在的零件或群組。
const validateRules = (definition, rules) => {
  const objectIds = new Set(definition.objects.map((object) => object.id));
  const errors = [];
  for (const id of Object.keys(rules.labels ?? {}))
    if (!objectIds.has(id)) errors.push(`labels 有不存在的零件：${id}`);
  for (const id of Object.keys(rules.exploded ?? {}))
    if (!objectIds.has(id)) errors.push(`exploded 有不存在的零件：${id}`);
  for (const [groupId, groupRule] of Object.entries(rules.groups ?? {})) {
    const group = definition.groups.find((g) => g.id === groupId);
    if (!group) {
      errors.push(`groups 有不存在的群組：${groupId}`);
      continue;
    }
    for (const id of groupRule.pluckable ?? [])
      if (!group.objectIds.includes(id)) errors.push(`群組 ${groupId} 的 pluckable 不是群組成員：${id}`);
  }
  if (errors.length > 0)
    throw Object.assign(new Error(`${definition.name} 的遊戲規則有誤`), { name: "GameRulesError", details: errors });
};

export const createScene = (definition, rules, { stage, interaction }) => {
  validateRules(definition, rules);

  const assetSize = definition.canvas.width;
  const history = createHistory(interaction.historyLimit);
  // 每個物件：offset 是相對組裝位置的位移；layer 為 null 時照 manifest 的前後順序，有數字時疊在上面（越大越上面）。
  const objects = new Map(definition.objects.map((object) => [object.id, { offset: ORIGIN, layer: null }]));
  let layerCounter = 0;
  let drag = null;

  // 舞台在食物座標中的範圍；拖曳的抓取點不能超出，零件就不會消失在畫面外。
  const bounds = {
    minX: -stage.foodOrigin.x,
    minY: -stage.foodOrigin.y,
    maxX: stage.width - stage.foodOrigin.x,
    maxY: stage.height - stage.foodOrigin.y,
  };
  const clampToStage = (point) => ({
    x: clamp(point.x, bounds.minX, bounds.maxX),
    y: clamp(point.y, bounds.minY, bounds.maxY),
  });

  const snapshot = () => new Map([...objects].map(([id, state]) => [id, { ...state }]));
  const restore = (saved) => {
    for (const [id, state] of saved) objects.set(id, { ...state });
  };
  const changedSince = (saved) =>
    [...objects].some(([id, state]) => !samePoint(state.offset, saved.get(id).offset) || state.layer !== saved.get(id).layer);

  const groupOf = (objectId) => definition.groups.find((group) => group.objectIds.includes(objectId));
  const isTogether = (group) =>
    group.objectIds.every((id) => samePoint(objects.get(id).offset, objects.get(group.objectIds[0]).offset));

  const labelFor = (ids) => {
    const group = groupOf(ids[0]);
    if (group && ids.length === group.objectIds.length) return rules.groups?.[group.id]?.label ?? group.id;
    return rules.labels?.[ids[0]] ?? ids[0];
  };

  // 決定這次拿起哪些物件：
  // - 群組成員在一起時，預設整組一起拿
  // - 群組已離開原位時，pluckable 的成員可以單獨拔下（例如草莓拿出來後拔葉子）
  // - 成員已經分開時，只拿被點到的那個
  const idsToDrag = (objectId) => {
    const group = groupOf(objectId);
    if (!group || !isTogether(group)) return [objectId];
    const awayFromHome = !samePoint(objects.get(objectId).offset, ORIGIN);
    const pluckable = rules.groups?.[group.id]?.pluckable ?? [];
    return awayFromHome && pluckable.includes(objectId) ? [objectId] : group.objectIds;
  };

  // 可以吸附的位置：原位；單獨拿著的群組成員，也可以接回其他成員所在的位置。
  const findSnapTarget = () => {
    const current = objects.get(drag.primaryId).offset;
    const candidates = [{ offset: ORIGIN, kind: "returned" }];
    const group = groupOf(drag.primaryId);
    if (group && drag.ids.length === 1) {
      for (const id of group.objectIds) {
        if (id !== drag.primaryId) candidates.push({ offset: objects.get(id).offset, kind: "attached" });
      }
    }
    const nearest = candidates
      .map((candidate) => ({ ...candidate, distance: distance(current, candidate.offset) }))
      .filter((candidate) => candidate.distance <= interaction.snapRadius)
      .sort((a, b) => a.distance - b.distance)[0];
    if (!nearest) return null;
    // 接回的位置剛好是原位時，算是放回原位。
    return { offset: nearest.offset, kind: samePoint(nearest.offset, ORIGIN) ? "returned" : nearest.kind };
  };

  // 繪製清單：照前後順序排好；拖曳接近可吸附位置時，加上半透明的提示影子。
  const getRenderItems = () => {
    const items = definition.drawSteps
      .map((step, index) => {
        const state = objects.get(step.objectId);
        return { step, offset: state.offset, layer: state.layer, alpha: 1, ghost: false, index };
      })
      .sort((a, b) => (a.layer ?? -1) - (b.layer ?? -1) || a.index - b.index);
    if (!drag?.snapTarget) return items;
    const ghosts = items
      .filter((item) => drag.ids.includes(item.step.objectId))
      .map((item) => ({ ...item, offset: drag.snapTarget.offset, alpha: interaction.ghostAlpha, ghost: true }));
    const firstDragged = items.findIndex((item) => drag.ids.includes(item.step.objectId));
    return [...items.slice(0, firstDragged), ...ghosts, ...items.slice(firstDragged)];
  };

  // 從最上層往下找第一個在該點不透明的零件。point 是食物座標。
  const hitTest = (point, masks) => {
    const items = getRenderItems().filter((item) => !item.ghost);
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const { step, offset } = items[i];
      if (step.clipRect && !insideRect(point, step.clipRect)) continue;
      const mask = masks.get(step.assetId);
      if (!mask) continue;
      const rect = layerRect(step, assetSize);
      const u = ((point.x - offset.x - rect.left) / rect.size) * mask.width;
      const v = ((point.y - offset.y - rect.top) / rect.size) * mask.height;
      if (alphaAt(mask, u, v) >= interaction.hitAlphaThreshold) return step.objectId;
    }
    return null;
  };

  const beginDrag = (objectId, point) => {
    if (drag) cancelDrag();
    const ids = idsToDrag(objectId);
    const saved = snapshot();
    layerCounter += 1;
    for (const id of ids) objects.set(id, { ...objects.get(id), layer: layerCounter });
    drag = { ids, primaryId: objectId, saved, startPoint: clampToStage(point), snapTarget: null };
    return { ids, label: labelFor(ids) };
  };

  const dragTo = (point) => {
    if (!drag) return;
    const p = clampToStage(point);
    const dx = p.x - drag.startPoint.x;
    const dy = p.y - drag.startPoint.y;
    for (const id of drag.ids) {
      const start = drag.saved.get(id).offset;
      objects.set(id, { ...objects.get(id), offset: { x: start.x + dx, y: start.y + dy } });
    }
    drag.snapTarget = findSnapTarget();
  };

  // 放開：吸附或停在放開的位置。回傳結果給畫面顯示狀態文字。
  const endDrag = () => {
    if (!drag) return null;
    const { ids, saved, snapTarget, primaryId } = drag;
    drag = null;
    const label = labelFor(ids);
    const startedHome = samePoint(saved.get(primaryId).offset, ORIGIN);

    if (snapTarget) {
      for (const id of ids) {
        const state = objects.get(id);
        objects.set(id, { offset: snapTarget.offset, layer: snapTarget.kind === "returned" ? null : state.layer });
      }
    }
    // 位置沒有實際改變時（只點一下、或拿起又放回原處），恢復原本順序，不記入復原。
    const moved = ids.some((id) => !samePoint(objects.get(id).offset, saved.get(id).offset));
    if (!moved) {
      restore(saved);
      return { ids, label, result: "unchanged" };
    }
    history.push(saved);
    const result = snapTarget?.kind ?? (startedHome ? "taken-out" : "moved");
    return { ids, label, result };
  };

  const cancelDrag = () => {
    if (!drag) return;
    restore(drag.saved);
    drag = null;
  };

  // 把所有物件設到指定位移，前後順序回到 manifest；有改變才記入復原。
  const setAll = (offsetFor) => {
    if (drag) cancelDrag();
    const saved = snapshot();
    for (const id of objects.keys()) objects.set(id, { offset: offsetFor(id), layer: null });
    if (!changedSince(saved)) return false;
    history.push(saved);
    return true;
  };

  return {
    hitTest,
    beginDrag,
    dragTo,
    endDrag,
    cancelDrag,
    getRenderItems,
    getOffset: (id) => objects.get(id).offset,
    isDragging: () => drag !== null,
    isAssembled: () => [...objects.values()].every((state) => samePoint(state.offset, ORIGIN)),
    canUndo: () => history.size() > 0,
    canExplode: () => Object.keys(rules.exploded ?? {}).length > 0,
    undo: () => {
      if (drag) cancelDrag();
      const previous = history.pop();
      if (!previous) return false;
      restore(previous);
      return true;
    },
    reset: () => setAll(() => ORIGIN),
    explode: () => setAll((id) => rules.exploded?.[id] ?? ORIGIN),
  };
};
