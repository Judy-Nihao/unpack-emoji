// 場景狀態：每個物件的實際位置、前後順序、拖曳、復原與重設。
// 不吸附：零件放在哪裡就停在哪裡（使用者決定，見 docs/PRODUCT_LOG.md）。
// 不碰 DOM 與 Canvas。位置以「相對於組裝位置的位移」記錄，(0,0) 就是在原位。
// 只有這個模組能改狀態；renderer 透過 getRenderItems 讀取。

import { layerRect } from "./geometry.js";
import { createHistory } from "./history.js";
import { alphaAt } from "./loader.js";
import { MATERIALS } from "./materials.js";

const ORIGIN = Object.freeze({ x: 0, y: 0 });
const samePoint = (a, b) => a.x === b.x && a.y === b.y;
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
  for (const [id, material] of Object.entries(rules.materials ?? {})) {
    if (!objectIds.has(id)) errors.push(`materials 有不存在的零件：${id}`);
    if (!MATERIALS[material]) errors.push(`零件 ${id} 的材質不存在：${material}（可用：${Object.keys(MATERIALS).join("、")}）`);
  }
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

  // 繪製清單：照前後順序排好（layer 為 null 的照 manifest 順序，其餘依 layer 疊在上面）。
  const getRenderItems = () =>
    definition.drawSteps
      .map((step, index) => {
        const state = objects.get(step.objectId);
        return { step, offset: state.offset, layer: state.layer, alpha: 1, index };
      })
      .sort((a, b) => (a.layer ?? -1) - (b.layer ?? -1) || a.index - b.index);

  // 從最上層往下找第一個在該點不透明的零件。point 是食物座標。
  const hitTest = (point, masks) => {
    const items = getRenderItems();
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
    drag = { ids, primaryId: objectId, saved, startPoint: clampToStage(point) };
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
  };

  // 放開：停在放開的位置。回傳結果給畫面顯示狀態文字。
  const endDrag = () => {
    if (!drag) return null;
    const { ids, saved, primaryId } = drag;
    drag = null;
    const label = labelFor(ids);
    const startedHome = samePoint(saved.get(primaryId).offset, ORIGIN);

    // 剛好放回原位時，恢復 manifest 的前後順序，畫面和組好時一樣。
    for (const id of ids) {
      if (samePoint(objects.get(id).offset, ORIGIN)) objects.set(id, { ...objects.get(id), layer: null });
    }
    // 位置沒有實際改變時（只點一下），恢復原本順序，不記入復原。
    const moved = ids.some((id) => !samePoint(objects.get(id).offset, saved.get(id).offset));
    if (!moved) {
      restore(saved);
      return { ids, label, result: "unchanged" };
    }
    history.push(saved);
    const result = startedHome ? "taken-out" : "moved";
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
