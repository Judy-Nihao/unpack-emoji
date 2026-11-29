// 啟動頁面：讀取食物清單與遊戲規則、切換食物、拖曳、按鈕，以及載入錯誤。

import { cssToStage, fitViewport } from "./geometry.js";
import { attachPointerInput } from "./input.js";
import { createBrowserLoaders, loadCatalog, loadFood } from "./loader.js";
import { createMotion } from "./motion.js";
import { renderStage } from "./renderer.js";
import { createScene } from "./scene.js";

const CATALOG_URL = new URL("../assets/emoji-source/catalog.json", import.meta.url).href;
const GAME_URL = new URL("../data/game.json", import.meta.url).href;

const elements = {
  picker: document.querySelector("[data-food-picker]"),
  canvas: document.querySelector("[data-stage-canvas]"),
  status: document.querySelector("[data-status]"),
  error: document.querySelector("[data-error]"),
  errorMessage: document.querySelector("[data-error-message]"),
  errorDetails: document.querySelector("[data-error-details]"),
  actions: {
    explode: document.querySelector('[data-action="explode"]'),
    undo: document.querySelector('[data-action="undo"]'),
    reset: document.querySelector('[data-action="reset"]'),
  },
};
const ctx = elements.canvas.getContext("2d");
const loaders = createBrowserLoaders();
const loadedFoods = new Map();

const state = { game: null, entry: null, food: null, rules: null, scene: null, motion: null, viewport: null, requestId: 0, frame: 0, lastTime: 0 };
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

const updateControls = () => {
  const interactive = isInteractive();
  elements.actions.explode.disabled = !interactive || !state.scene.canExplode();
  elements.actions.undo.disabled = !interactive || !state.scene.canUndo();
  elements.actions.reset.disabled = !interactive || state.scene.isAssembled();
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
  for (const button of elements.picker.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.foodId === foodId));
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
  onDragStart: (objectId, point, time) => {
    const { ids, label } = state.scene.beginDrag(objectId, point);
    state.motion.pickUp(ids, objectId, point, time);
    announce(`拿起了${label}`);
    animate();
  },
  onDragMove: (point, time) => {
    state.scene.dragTo(point);
    state.motion.dragMove(point, time);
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

const runAction = (action) => {
  if (!isInteractive()) return;
  const messages = {
    explode: () => state.scene.explode() && "拆開了，把零件拿起來看看",
    undo: () => state.scene.undo() && "已復原上一步",
    reset: () => state.scene.reset() && `${state.entry.name}組回去了`,
  };
  const message = messages[action]();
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
    state.rules = rules;
    state.scene = createScene(food.definition, rules, state.game);
    state.motion = createMotion({
      objectIds: food.definition.objects.map((object) => object.id),
      getOffset: state.scene.getOffset,
      materialOf: (objectId) => rules.materials?.[objectId] ?? "default",
      reducedMotion: reducedMotionQuery.matches,
    });
    announce(rules.hint ?? `${entry.name}已組好`);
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

const buildPicker = (catalog) => {
  elements.picker.replaceChildren(
    ...catalog.map((entry) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "food-option";
      button.dataset.foodId = entry.id;
      button.setAttribute("aria-pressed", "false");
      const thumbnail = Object.assign(document.createElement("img"), {
        src: new URL("master.png", entry.manifestUrl).href,
        alt: "",
        width: 64,
        height: 64,
      });
      const label = Object.assign(document.createElement("span"), { textContent: entry.name });
      button.append(thumbnail, label);
      button.addEventListener("click", () => selectFood(entry));
      return button;
    }),
  );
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

updateControls();
start();
