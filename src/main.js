// 啟動頁面：讀取食物清單、切換食物、依畫布尺寸重繪，並顯示載入錯誤。

import { fitViewport } from "./geometry.js";
import { createBrowserLoaders, loadCatalog, loadFood } from "./loader.js";
import { renderStage } from "./renderer.js";

// 料理區：食物 256×256 置中，四周留空間給之後的暫放區。
const STAGE = { width: 448, height: 448, foodOrigin: { x: 96, y: 96 } };
const CATALOG_URL = new URL("../assets/emoji-source/catalog.json", import.meta.url).href;

const elements = {
  picker: document.querySelector("[data-food-picker]"),
  canvas: document.querySelector("[data-stage-canvas]"),
  status: document.querySelector("[data-status]"),
  error: document.querySelector("[data-error]"),
  errorMessage: document.querySelector("[data-error-message]"),
  errorDetails: document.querySelector("[data-error-details]"),
};
const ctx = elements.canvas.getContext("2d");
const loaders = createBrowserLoaders();
const loadedFoods = new Map();

const state = { food: null, viewport: null, requestId: 0 };

const render = () => {
  if (!state.food || !state.viewport) return;
  renderStage(ctx, state.viewport, state.food, STAGE);
};

// 依畫布目前的 CSS 尺寸與裝置像素比例調整實際像素，避免模糊。
const resize = () => {
  const { width, height } = elements.canvas.getBoundingClientRect();
  if (width === 0 || height === 0) return;
  state.viewport = fitViewport({
    cssWidth: width,
    cssHeight: height,
    dpr: window.devicePixelRatio || 1,
    stageWidth: STAGE.width,
    stageHeight: STAGE.height,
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
  elements.status.textContent = "";
};

const clearError = () => {
  elements.error.hidden = true;
};

const setPressed = (foodId) => {
  for (const button of elements.picker.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.foodId === foodId));
  }
};

// 快速連點切換時，只採用最後一次請求的結果。
const selectFood = async (entry) => {
  const requestId = ++state.requestId;
  setPressed(entry.id);
  clearError();
  elements.status.textContent = `正在準備${entry.name}…`;
  try {
    if (!loadedFoods.has(entry.id)) loadedFoods.set(entry.id, loadFood(entry, loaders));
    const food = await loadedFoods.get(entry.id);
    if (requestId !== state.requestId) return;
    state.food = food;
    elements.canvas.setAttribute("aria-label", `${entry.name}，已組好`);
    elements.status.textContent = `${entry.name}已組好`;
    render();
  } catch (error) {
    loadedFoods.delete(entry.id);
    if (requestId !== state.requestId) return;
    state.food = null;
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
  new ResizeObserver(resize).observe(elements.canvas);
  try {
    const catalog = await loadCatalog(CATALOG_URL, loaders);
    if (catalog.length === 0) throw Object.assign(new Error("食物清單是空的"), { details: [CATALOG_URL] });
    buildPicker(catalog);
    await selectFood(catalog[0]);
  } catch (error) {
    showError(error);
  }
};

start();
