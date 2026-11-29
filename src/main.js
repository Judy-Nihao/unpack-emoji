// 啟動頁面：讀取食物清單與遊戲規則、切換食物、拖曳、工具列、圖層面板、存成圖片，以及載入錯誤。
// 狀態文字只給螢幕閱讀器朗讀（data-status 是 sr-only），畫面上不顯示。

import { createLayerDragPreview } from "./layer-drag-preview.js";
import { downloadPng } from "./export.js";
import { cssToStage, fitViewport } from "./geometry.js";
import { attachPointerInput } from "./input.js";
import { createBrowserLoaders, loadCatalog, loadFood } from "./loader.js";
import { createMotion } from "./motion.js";
import { renderStage } from "./renderer.js";
import { createScene } from "./scene.js";

const CATALOG_URL = new URL("../assets/emoji-source/catalog.json", import.meta.url).href;
const GAME_URL = new URL("../data/game.json", import.meta.url).href;

const elements = {
  // 桌機側欄與手機抽屜各有一份食物清單、圖層清單，內容同步。
  pickers: [...document.querySelectorAll("[data-food-picker]")],
  foodTitle: document.querySelector("[data-food-title]"),
  canvas: document.querySelector("[data-stage-canvas]"),
  status: document.querySelector("[data-status]"),
  error: document.querySelector("[data-error]"),
  errorMessage: document.querySelector("[data-error-message]"),
  errorDetails: document.querySelector("[data-error-details]"),
  layerLists: [...document.querySelectorAll("[data-layer-list]")],
  hint: document.querySelector("[data-stage-hint]"),
  hintText: document.querySelector("[data-stage-hint-text]"),
  hintClose: document.querySelector("[data-stage-hint-close]"),
  actions: {
    explode: document.querySelector('[data-action="explode"]'),
    undo: document.querySelector('[data-action="undo"]'),
    reset: document.querySelector('[data-action="reset"]'),
    export: document.querySelector('[data-action="export"]'),
  },
};
const ctx = elements.canvas.getContext("2d");
const loaders = createBrowserLoaders();
const loadedFoods = new Map();

const state = {
  game: null,
  entry: null,
  food: null,
  rules: null,
  scene: null,
  motion: null,
  viewport: null,
  selectedId: null,
  requestId: 0,
  frame: 0,
  lastTime: 0,
};
const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

const isInteractive = () => Boolean(state.scene && state.rules?.interactive);

// 繪製清單加上手感：畫面上的位置、以抓取點為中心的變形、陰影。
const renderItems = () =>
  state.scene?.getRenderItems().map((item) => ({ ...item, ...state.motion.visualFor(item.step.objectId) }));

const render = () => {
  if (!state.food || !state.viewport) return;
  renderStage(ctx, state.viewport, state.food, state.game.stage, renderItems());
};

// 動畫迴圈：拖曳中或還有零件沒停穩時才要求下一幀，停穩就停止重繪。
// data-animating 讓檢查腳本知道畫面何時停穩。
const tick = (now) => {
  const elapsed = (now - state.lastTime) / 1000;
  state.lastTime = now;
  const active = state.motion ? state.motion.step(elapsed) : false;
  render();
  if (active || state.scene?.isDragging()) {
    state.frame = requestAnimationFrame(tick);
  } else {
    state.frame = 0;
    delete elements.canvas.dataset.animating;
  }
};

const animate = () => {
  if (state.frame) return;
  elements.canvas.dataset.animating = "true";
  state.lastTime = performance.now();
  state.frame = requestAnimationFrame(tick);
};

const announce = (text) => {
  elements.status.textContent = text;
};

// 料理區上的操作提示（不是狀態文字）。可拖的食物：第一次拖曳或按關閉後記住，不再出現。
const HINT_DISMISSED_KEY = "unpack-emoji:drag-hint-dismissed:v1";
const NUDGE_DELAY_MS = 500;
const NUDGE_HOLD_MS = 180;

const hintDismissed = () => {
  try {
    return localStorage.getItem(HINT_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
};

const showHint = (text, { dismissible }) => {
  elements.hintText.textContent = text;
  elements.hint.dataset.dismissible = String(dismissible);
  elements.hint.hidden = false;
};

const hideHint = () => {
  elements.hint.hidden = true;
};

const dismissHint = () => {
  if (elements.hint.hidden || elements.hint.dataset.dismissible !== "true") return;
  hideHint();
  try {
    localStorage.setItem(HINT_DISMISSED_KEY, "1");
  } catch {
    // 無法儲存時只是下次會再顯示一次。
  }
};

// 讓一組零件自己彈一下（拿起再放下的手感，以它們的中心為準）。減少動態效果時不做；使用者正在拖曳時跳過。
const bounce = (ids, primaryId, delay) => {
  if (!state.scene || reducedMotionQuery.matches) return;
  const scene = state.scene;
  setTimeout(() => {
    if (state.scene !== scene || scene.isDragging()) return;
    const center = scene.centerOf(ids);
    state.motion.pickUp(ids, primaryId, center, center);
    animate();
    setTimeout(() => {
      if (state.scene !== scene || scene.isDragging()) return;
      state.motion.release();
      animate();
    }, NUDGE_HOLD_MS);
  }, delay);
};

// 拖曳提示：提示指到的零件（例如整顆草莓）彈一下，示範「這可以拿起來」。
const nudge = (objectId) => {
  if (!state.scene) return;
  bounce(state.scene.idsFor(objectId), objectId, NUDGE_DELAY_MS);
};

elements.hintClose.addEventListener("click", dismissHint);

// Lucide（CDN）把 <i data-lucide> 換成 SVG；CDN 沒載到時按鈕仍有文字或 aria-label。
const refreshIcons = () => window.lucide?.createIcons();

const iconButton = ({ icon, label, onClick, disabled, dataset = {} }) => {
  const button = Object.assign(document.createElement("button"), { type: "button", className: "btn", disabled });
  button.dataset.variant = "ghost";
  button.dataset.size = "icon-sm";
  Object.assign(button.dataset, dataset);
  button.setAttribute("aria-label", label);
  button.title = label;
  const glyph = document.createElement("i");
  glyph.dataset.lucide = icon;
  glyph.setAttribute("aria-hidden", "true");
  button.append(glyph);
  button.addEventListener("click", onClick);
  return button;
};

// 圖層整列可拖曳，點一下選取；六點圖示提示這列可以換位。
const layerRow = (layer, assetUrl) => {
  const row = document.createElement("li");
  row.className = "sidebar-link layer-row";
  row.dataset.layerId = layer.id;
  row.dataset.active = String(layer.id === state.selectedId);

  const select = Object.assign(document.createElement("button"), { type: "button", className: "layer-select" });
  select.setAttribute("aria-pressed", String(layer.id === state.selectedId));
  const thumb = Object.assign(document.createElement("img"), { className: "sidebar-thumb", src: assetUrl.get(layer.assetId), alt: "" });
  const name = Object.assign(document.createElement("span"), { className: "layer-name", textContent: layer.label });
  select.append(thumb, name);
  select.addEventListener("click", () => selectLayer(layer.id));

  thumb.draggable = false;
  const handle = iconButton({
    icon: "grip-vertical",
    label: `拖曳排序：${layer.label}（方向鍵移動，Home 置頂，End 置底）`,
    dataset: { layerHandle: "" },
    onClick: () => {},
  });
  handle.classList.add("layer-handle");
  row.addEventListener("pointerdown", (event) => startLayerDrag(event, row));
  row.addEventListener("keydown", (event) => {
    if (layerDrag) {
      if (event.key === "Escape") { event.preventDefault(); finishLayerDrag(false); }
      return;
    }
    const layers = state.scene.getLayers();
    const index = layers.findIndex((item) => item.id === layer.id);
    const target = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: layers.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    reorderLayer(layer.id, target);
  });
  row.append(select, handle);
  return row;
};

// 圖層清單：由上到下列出零件。重繪後把焦點放回同一份清單裡原本的按鈕。
const renderLayers = ({ focus } = {}) => {
  const activeList = elements.layerLists.findIndex((list) => list.contains(document.activeElement));
  const interactive = isInteractive();
  const assetUrl = new Map((state.food?.definition.assets ?? []).map((asset) => [asset.id, asset.url]));
  for (const list of elements.layerLists) {
    if (!state.scene) list.replaceChildren();
    else if (!interactive) list.replaceChildren(Object.assign(document.createElement("li"), { className: "layer-note", textContent: "這份食物的拆解還在製作中" }));
    else list.replaceChildren(...state.scene.getLayers().map((layer) => layerRow(layer, assetUrl)));
  }
  refreshIcons();
  if (focus && activeList >= 0) {
    const row = elements.layerLists[activeList].querySelector(`[data-layer-id="${focus.id}"]`);
    const target = row?.querySelector(focus.handle ? "[data-layer-handle]" : ".layer-select");
    target?.focus();
  }
};

const selectLayer = (objectId) => {
  state.selectedId = objectId;
  announce(`選取了${state.scene.labelOf(objectId)}`);
  renderLayers({ focus: { id: objectId } });
};

const reorderLayer = (objectId, index) => {
  state.selectedId = objectId;
  if (state.scene.reorderLayer(objectId, index)) {
    announce(`${state.scene.labelOf(objectId)}已移到第 ${index + 1} 層`);
  }
  updateControls({ focus: { id: objectId, handle: true } });
  animate();
};

// 拖曳時只預覽清單，放開才更新 scene；取消時不產生復原紀錄。
let layerDrag = null;
const finishLayerDrag = (apply) => {
  if (!layerDrag) return;
  const { row, list, pointerId, scene, preview, moved } = layerDrag;
  const index = [...list.children].indexOf(row);
  layerDrag = null;
  row.removeEventListener("pointermove", previewLayerDrag);
  row.removeEventListener("pointerup", endLayerDrag);
  row.removeEventListener("pointercancel", cancelLayerDrag);
  row.removeEventListener("lostpointercapture", cancelLayerDrag);
  window.removeEventListener("blur", cancelLayerDrag);
  if (row.hasPointerCapture(pointerId)) row.releasePointerCapture(pointerId);
  preview?.remove();
  if (apply && !moved && scene === state.scene) selectLayer(row.dataset.layerId);
  else if (apply && scene === state.scene) reorderLayer(row.dataset.layerId, index);
  else renderLayers({ focus: { id: row.dataset.layerId, handle: true } });
};
const previewLayerDrag = (event) => {
  if (!layerDrag || event.pointerId !== layerDrag.pointerId) return;
  const { row, list, startY, slots } = layerDrag;
  const deltaY = event.clientY - startY;
  if (!layerDrag.moved && deltaY === 0) return;
  if (!layerDrag.moved) {
    layerDrag.preview = createLayerDragPreview(row);
    layerDrag.moved = true;
    row.dataset.dragging = "true";
  }
  // 預覽直接跟著指標；排序使用拿起前的固定槽位，不受清單重排影響。
  layerDrag.preview.draw(deltaY);
  const centerY = layerDrag.centerY + deltaY;
  const target = Math.max(0, slots.findLastIndex((slot) => centerY >= slot.top));
  let index = [...list.children].indexOf(row);
  // 不移動持有 pointer capture 的列，改移動鄰列，避免瀏覽器中止拖曳。
  while (index < target) { list.insertBefore(row.nextElementSibling, row); index += 1; }
  while (index > target) { list.insertBefore(row.previousElementSibling, row.nextElementSibling); index -= 1; }
};
const endLayerDrag = (event) => {
  if (event.pointerId === layerDrag?.pointerId) {
    // 放開事件的座標為準，避免最後一筆 move 尚未處理或座標過時。
    if (layerDrag.moved) previewLayerDrag(event);
    const rect = layerDrag.list.getBoundingClientRect();
    finishLayerDrag(event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom);
  }
};
const cancelLayerDrag = () => finishLayerDrag(false);
const startLayerDrag = (event, row) => {
  if (!event.isPrimary || event.button !== 0 || layerDrag) return;
  event.preventDefault();
  const focusTarget = event.target.closest("button") ?? row.querySelector(".layer-select");
  focusTarget.focus({ preventScroll: true });
  const rect = row.getBoundingClientRect();
  layerDrag = {
    row, list: row.parentElement, pointerId: event.pointerId, scene: state.scene,
    startY: event.clientY, centerY: rect.top + rect.height / 2,
    slots: [...row.parentElement.children].map((item) => item.getBoundingClientRect()),
    moved: false, preview: null,
  };
  row.setPointerCapture(event.pointerId);
  row.addEventListener("pointermove", previewLayerDrag);
  row.addEventListener("pointerup", endLayerDrag);
  row.addEventListener("pointercancel", cancelLayerDrag);
  row.addEventListener("lostpointercapture", cancelLayerDrag);
  window.addEventListener("blur", cancelLayerDrag);
};
for (const list of elements.layerLists) {
  list.closest("dialog")?.addEventListener("close", cancelLayerDrag);
}

const updateControls = ({ focus } = {}) => {
  const interactive = isInteractive();
  elements.actions.explode.disabled = !interactive || !state.scene.canExplode();
  elements.actions.undo.disabled = !interactive || !state.scene.canUndo();
  elements.actions.reset.disabled = !interactive || state.scene.isAssembled();
  elements.actions.export.disabled = !state.scene;
  renderLayers({ focus });
  elements.canvas.setAttribute(
    "aria-label",
    state.entry ? `${state.entry.name}，${state.scene?.isAssembled() !== false ? "已組好" : "已拆開"}` : "料理區",
  );
};

// 依畫布目前的 CSS 尺寸與裝置像素比例調整實際像素，避免模糊。
const resize = () => {
  const { width, height } = elements.canvas.getBoundingClientRect();
  if (width === 0 || height === 0 || !state.game) return;
  state.viewport = fitViewport({
    cssWidth: width,
    cssHeight: height,
    dpr: window.devicePixelRatio || 1,
    stageWidth: state.game.stage.width,
    stageHeight: state.game.stage.height,
  });
  elements.canvas.width = state.viewport.pixelWidth;
  elements.canvas.height = state.viewport.pixelHeight;
  render();
};

const showError = (error) => {
  elements.errorMessage.textContent = error.message;
  elements.errorDetails.replaceChildren(
    ...(error.details ?? []).map((detail) => Object.assign(document.createElement("li"), { textContent: detail })),
  );
  elements.error.hidden = false;
  announce("");
};

const clearError = () => {
  elements.error.hidden = true;
};

const setPressed = (foodId) => {
  for (const button of elements.pickers.flatMap((picker) => [...picker.querySelectorAll("button")])) {
    const current = button.dataset.foodId === foodId;
    if (current) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
};

const DROP_MESSAGES = {
  "taken-out": (label) => `拿出了${label}`,
  moved: (label) => `移動了${label}`,
};

const input = attachPointerInput(elements.canvas, {
  toFood: (x, y) => {
    const point = cssToStage(state.viewport, x, y);
    return { x: point.x - state.game.stage.foodOrigin.x, y: point.y - state.game.stage.foodOrigin.y };
  },
  hitTest: (point) => state.scene.hitTest(point, state.food.masks),
  isEnabled: isInteractive,
  onDragStart: (objectId, point) => {
    const { ids, label } = state.scene.beginDrag(objectId, point);
    state.motion.pickUp(ids, objectId, point, state.scene.centerOf(ids), { deform: false });
    dismissHint();
    state.selectedId = objectId;
    renderLayers();
    announce(`拿起了${label}`);
    animate();
  },
  onDragMove: (point) => {
    state.scene.dragTo(point);
    animate();
  },
  onDragEnd: () => {
    const result = state.scene.endDrag();
    state.motion.release();
    if (result && DROP_MESSAGES[result.result]) announce(DROP_MESSAGES[result.result](result.label));
    else if (result) announce("");
    updateControls();
    animate();
  },
  onDragCancel: () => {
    state.scene?.cancelDrag();
    state.motion?.release();
    announce("已取消，零件回到原處");
    animate();
  },
});

// 存好圖片的收尾：整份食物一起彈一下（像端上桌），按鈕短暫變成打勾＋「已存好」。
const EXPORT_DONE_MS = 1600;
let exportDoneTimer = 0;

const exportImage = async () => {
  if (!state.scene) return;
  try {
    await downloadPng(state.food, state.scene.getRenderItems());
    announce("已存成圖片");
    const button = elements.actions.export;
    button.dataset.state = "done";
    clearTimeout(exportDoneTimer);
    exportDoneTimer = setTimeout(() => delete button.dataset.state, EXPORT_DONE_MS);
    const ids = state.food.definition.objects.map((object) => object.id);
    bounce(ids, state.rules?.nudge ?? ids[0], 0);
  } catch (error) {
    showError(error);
  }
};

const runAction = (action) => {
  if (action === "export") {
    exportImage();
    return;
  }
  if (!isInteractive()) return;
  const messages = {
    explode: () => state.scene.explode() && "拆開了，把零件拿起來看看",
    undo: () => state.scene.undo() && "已復原上一步",
    reset: () => state.scene.reset() && `${state.entry.name}組回去了`,
  };
  const message = messages[action]();
  // 按「拆開」代表已經開始玩了，拖曳提示一起收掉。
  if (action === "explode") dismissHint();
  if (message) {
    state.motion.layoutChanged();
    announce(message);
  }
  updateControls();
  animate();
};

for (const [action, button] of Object.entries(elements.actions)) {
  button.addEventListener("click", () => runAction(action));
}

// Ctrl／Cmd + Z 復原。
window.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "z") {
    event.preventDefault();
    runAction("undo");
  }
});

// 快速連點切換時，只採用最後一次請求的結果。每次切換都重建場景，不沿用上一份食物的狀態。
const selectFood = async (entry) => {
  const requestId = ++state.requestId;
  cancelLayerDrag();
  input.cancel();
  setPressed(entry.id);
  clearError();
  announce(`正在準備${entry.name}…`);
  try {
    if (!loadedFoods.has(entry.id)) loadedFoods.set(entry.id, loadFood(entry, loaders));
    const food = await loadedFoods.get(entry.id);
    if (requestId !== state.requestId) return;
    const rules = state.game.foods[entry.id] ?? { interactive: false };
    state.entry = entry;
    state.food = food;
    elements.foodTitle.textContent = entry.name;
    state.rules = rules;
    state.scene = createScene(food.definition, rules, state.game);
    state.selectedId = null;
    state.motion = createMotion({
      objectIds: food.definition.objects.map((object) => object.id),
      getOffset: state.scene.getOffset,
      materialOf: (objectId) => rules.materials?.[objectId] ?? "default",
      reducedMotion: reducedMotionQuery.matches,
    });
    announce(rules.hint ?? `${entry.name}已組好`);
    if (!rules.interactive && rules.hint) showHint(rules.hint, { dismissible: false });
    else if (rules.interactive && rules.hint && !hintDismissed()) {
      showHint(rules.hint, { dismissible: true });
      if (rules.nudge) nudge(rules.nudge);
    } else hideHint();
    updateControls();
    render();
  } catch (error) {
    loadedFoods.delete(entry.id);
    if (requestId !== state.requestId) return;
    state.food = null;
    state.scene = null;
    state.motion = null;
    updateControls();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, elements.canvas.width, elements.canvas.height);
    showError(error);
  }
};

// 食物清單：shadcn 的 sidebar-link，目前的食物以 aria-current 標示。選了之後關掉手機抽屜。
const buildPicker = (catalog) => {
  for (const picker of elements.pickers) {
    picker.replaceChildren(
      ...catalog.map((entry) => {
        const button = Object.assign(document.createElement("button"), { type: "button", className: "sidebar-link" });
        button.dataset.foodId = entry.id;
        const thumbnail = Object.assign(document.createElement("img"), {
          className: "sidebar-thumb",
          src: new URL("master.png", entry.manifestUrl).href,
          alt: "",
        });
        const label = Object.assign(document.createElement("span"), { textContent: entry.name });
        button.append(thumbnail, label);
        button.addEventListener("click", () => {
          button.closest("dialog")?.close();
          selectFood(entry);
        });
        return button;
      }),
    );
  }
};

const start = async () => {
  try {
    const [catalog, game] = await Promise.all([
      loadCatalog(CATALOG_URL, loaders),
      loaders.fetchJson(GAME_URL).catch((error) => {
        throw Object.assign(new Error(`無法讀取遊戲規則：${GAME_URL}`), { details: [error.message] });
      }),
    ]);
    if (catalog.length === 0) throw Object.assign(new Error("食物清單是空的"), { details: [CATALOG_URL] });
    state.game = game;
    new ResizeObserver(resize).observe(elements.canvas);
    buildPicker(catalog);
    await selectFood(catalog[0]);
  } catch (error) {
    showError(error);
  }
};

// 系統的「減少動態效果」設定改變時立即套用：保留位置移動，不放大、傾斜或彈跳。
reducedMotionQuery.addEventListener("change", (event) => {
  state.motion?.setReducedMotion(event.matches);
  animate();
});

refreshIcons();
updateControls();
start();
