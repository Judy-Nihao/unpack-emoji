// 場景狀態：每個物件的實際位置、圖層順序、拖曳、復原與重設。
// 不吸附：零件放在哪裡就停在哪裡（使用者決定，見 docs/PRODUCT_LOG.md）。
// 圖層順序只能用 moveLayer／reorderLayer 調整；拖曳時零件暫時畫在最上層，放下後回到原本的圖層。
// 不碰 DOM 與 Canvas。位置以「相對於組裝位置的位移」記錄，(0,0) 就是在原位。
// 只有這個模組能改狀態；renderer 透過 getRenderItems 讀取。

import { layerRect } from "./geometry.js";
import { createHistory } from "./history.js";
import { alphaAt } from "./loader.js";
import { MATERIALS } from "./materials.js";

const ORIGIN = Object.freeze({ x: 0, y: 0 });
const samePoint = (a, b) => a.x === b.x && a.y === b.y;
const sameList = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const insideRect = (point, rect) =>
  point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height;

// 檢查 game.json 裡這份食物的規則有沒有引用不存在的零件或群組。
const validateRules = (definition, rules) => {
  const objectIds = new Set(definition.objects.map((object) => object.id));
  const errors = [];
  for (const id of Object.keys(rules.labels ?? {}))
    if (!objectIds.has(id)) errors.push(`labels 有不存在的零件：${id}`);
  if (rules.nudge && !objectIds.has(rules.nudge)) errors.push(`nudge 指到不存在的零件：${rules.nudge}`);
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
  // 初始圖層順序（由下到上）：依每個物件第一個繪製步驟的 zIndex。
  const initialOrder = definition.objects
    .map((object) => ({ id: object.id, z: Math.min(...definition.drawSteps.filter((s) => s.objectId === object.id).map((s) => s.zIndex)) }))
    .sort((a, b) => a.z - b.z)
    .map((entry) => entry.id);
  // 可以復原的狀態：每個物件的位移，以及圖層順序。
  let offsets = new Map(definition.objects.map((object) => [object.id, ORIGIN]));
  let order = [...initialOrder];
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

  const snapshot = () => ({ offsets: new Map(offsets), order: [...order] });
  const restore = (saved) => {
    offsets = new Map(saved.offsets);
    order = [...saved.order];
  };
  const changedSince = (saved) =>
    !sameList(order, saved.order) || [...offsets].some(([id, offset]) => !samePoint(offset, saved.offsets.get(id)));

  const groupOf = (objectId) => definition.groups.find((group) => group.objectIds.includes(objectId));
  const isTogether = (group) =>
    group.objectIds.every((id) => samePoint(offsets.get(id), offsets.get(group.objectIds[0])));

  const labelOf = (id) => rules.labels?.[id] ?? id;
  const labelFor = (ids) => {
    const group = groupOf(ids[0]);
    if (group && ids.length === group.objectIds.length) return rules.groups?.[group.id]?.label ?? group.id;
    return labelOf(ids[0]);
  };

  // 決定這次拿起哪些物件：
  // - 群組成員在一起時，預設整組一起拿
  // - 群組已離開原位時，pluckable 的成員可以單獨拔下（例如草莓拿出來後拔葉子）
  // - 成員已經分開時，只拿被點到的那個
  const idsToDrag = (objectId) => {
    const group = groupOf(objectId);
    if (!group || !isTogether(group)) return [objectId];
    const awayFromHome = !samePoint(offsets.get(objectId), ORIGIN);
    const pluckable = rules.groups?.[group.id]?.pluckable ?? [];
    return awayFromHome && pluckable.includes(objectId) ? [objectId] : group.objectIds;
  };

  // 繪製清單（由下到上）。
  // - 圖層順序沒被調整過時，照 manifest 的 zIndex（保留奶茶吸管這類「同一物件畫兩次」的穿插順序）
  // - 調整過之後，依圖層順序逐一畫出每個物件的繪製步驟
  // - 拖曳中的物件暫時畫在最上層
  const getRenderItems = () => {
    const rank = new Map(order.map((id, index) => [id, index]));
    const dragged = new Set(drag?.ids ?? []);
    const reordered = !sameList(order, initialOrder);
    return definition.drawSteps
      .map((step, index) => ({ step, offset: offsets.get(step.objectId), alpha: 1, index }))
      .sort((a, b) => {
        const lift = Number(dragged.has(a.step.objectId)) - Number(dragged.has(b.step.objectId));
        if (lift !== 0) return lift;
        if (reordered) {
          const byLayer = rank.get(a.step.objectId) - rank.get(b.step.objectId);
          if (byLayer !== 0) return byLayer;
        }
        return a.index - b.index;
      });
  };

  // 一組零件看得到的範圍的中心（食物座標，實際位置）。手感的放大與回彈以它為中心，放下時零件不會往抓取點縮回。
  const centerOf = (ids) => {
    const assets = new Map(definition.assets.map((asset) => [asset.id, asset]));
    const box = definition.drawSteps
      .filter((step) => ids.includes(step.objectId))
      .reduce(
        (acc, step) => {
          const rect = layerRect(step, assetSize);
          const visible = assets.get(step.assetId)?.bounds ?? { left: 0, top: 0, width: assetSize, height: assetSize };
          const k = rect.size / assetSize;
          const offset = offsets.get(step.objectId);
          const left = offset.x + rect.left + visible.left * k;
          const top = offset.y + rect.top + visible.top * k;
          return {
            left: Math.min(acc.left, left),
            top: Math.min(acc.top, top),
            right: Math.max(acc.right, left + visible.width * k),
            bottom: Math.max(acc.bottom, top + visible.height * k),
          };
        },
        { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
      );
    return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
  };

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
    drag = { ids, primaryId: objectId, saved: snapshot(), startPoint: clampToStage(point) };
    return { ids, label: labelFor(ids) };
  };

  const dragTo = (point) => {
    if (!drag) return;
    const p = clampToStage(point);
    const dx = p.x - drag.startPoint.x;
    const dy = p.y - drag.startPoint.y;
    for (const id of drag.ids) {
      const start = drag.saved.offsets.get(id);
      offsets.set(id, { x: start.x + dx, y: start.y + dy });
    }
  };

  // 放開：停在放開的位置，圖層順序不變。回傳結果給畫面（螢幕閱讀器）使用。
  const endDrag = () => {
    if (!drag) return null;
    const { ids, saved, primaryId } = drag;
    drag = null;
    const label = labelFor(ids);
    // 位置沒有實際改變時（只點一下），不記入復原。
    if (!changedSince(saved)) return { ids, label, result: "unchanged" };
    history.push(saved);
    return { ids, label, result: samePoint(saved.offsets.get(primaryId), ORIGIN) ? "taken-out" : "moved" };
  };

  const cancelDrag = () => {
    if (!drag) return;
    restore(drag.saved);
    drag = null;
  };

  // 記入復原後套用改變；沒有實際改變就不記。
  const commit = (apply) => {
    if (drag) cancelDrag();
    const saved = snapshot();
    apply();
    if (!changedSince(saved)) return false;
    history.push(saved);
    return true;
  };

  // 上移（往上層）或下移一層。
  const moveLayer = (objectId, direction) =>
    commit(() => {
      const index = order.indexOf(objectId);
      const target = direction === "up" ? index + 1 : index - 1;
      if (index < 0 || target < 0 || target >= order.length) return;
      [order[index], order[target]] = [order[target], order[index]];
    });

  // 面板位置由上到下；跨多層拖曳只建立一次復原紀錄。
  const reorderLayer = (objectId, targetIndex) => {
    if (!order.includes(objectId) || !Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= order.length) return false;
    return commit(() => {
      const from = order.indexOf(objectId);
      order.splice(from, 1);
      order.splice(order.length - targetIndex, 0, objectId);
    });
  };

  // 圖層面板用：由上到下。
  const getLayers = () =>
    [...order].reverse().map((id, index, list) => ({
      id,
      label: labelOf(id),
      assetId: definition.drawSteps.find((step) => step.objectId === id).assetId,
      canMoveUp: index > 0,
      canMoveDown: index < list.length - 1,
    }));

  return {
    hitTest,
    beginDrag,
    dragTo,
    endDrag,
    cancelDrag,
    getRenderItems,
    getLayers,
    centerOf,
    // 點這個零件會一起拿起哪些零件（不改變狀態）；拖曳提示用它讓整顆草莓一起彈一下。
    idsFor: idsToDrag,
    moveLayer,
    reorderLayer,
    labelOf,
    getOffset: (id) => offsets.get(id),
    isDragging: () => drag !== null,
    isAssembled: () => sameList(order, initialOrder) && [...offsets.values()].every((offset) => samePoint(offset, ORIGIN)),
    canUndo: () => history.size() > 0,
    canExplode: () => Object.keys(rules.exploded ?? {}).length > 0,
    undo: () => {
      if (drag) cancelDrag();
      const previous = history.pop();
      if (!previous) return false;
      restore(previous);
      return true;
    },
    // 重設：位置與圖層順序都回到組好的樣子。
    reset: () =>
      commit(() => {
        offsets = new Map([...offsets.keys()].map((id) => [id, ORIGIN]));
        order = [...initialOrder];
      }),
    // 拆開：只改位置，保留目前的圖層順序。
    explode: () =>
      commit(() => {
        offsets = new Map([...offsets.keys()].map((id) => [id, rules.exploded?.[id] ?? ORIGIN]));
      }),
  };
};
