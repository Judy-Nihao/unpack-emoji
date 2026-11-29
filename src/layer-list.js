// 桌機面板與手機抽屜共用的圖層清單；只管理 UI，排序由呼叫端套用。
import { createLayerDragPreview } from "./layer-drag-preview.js";
import { createSidebarItem, refreshIcons } from "./ui.js";

/**
 * @typedef {Object} LayerListModel
 * @property {Array<{id: string, label: string, assetId: string}> | null} layers
 * @property {Array<{id: string, url: string}>} assets
 * @property {string | null} selectedId
 * @property {boolean} interactive
 * @property {{id: string, handle?: boolean}} [focus]
 */

/**
 * @param {{lists: HTMLElement[], onSelect: (id: string) => void, onReorder: (id: string, index: number) => void}} options
 * @returns {{render: (model: LayerListModel) => void, cancel: () => void}}
 */
export const createLayerList = ({ lists, onSelect, onReorder }) => {
  let model = { layers: null, assets: [], selectedId: null, interactive: false };
  let layerDrag = null;

  // 圖層整列可拖曳，點一下選取；六點圖示提示這列可以換位。
  const layerRow = (layer, assetUrl) => {
    const row = document.createElement("li");
    row.className = "sidebar-link layer-row";
    row.dataset.layerId = layer.id;
    row.dataset.active = String(layer.id === model.selectedId);

    const select = createSidebarItem({
      label: layer.label, imageUrl: assetUrl.get(layer.assetId), className: "layer-select",
      onSelect: () => onSelect(layer.id),
    });
    select.lastElementChild.className = "layer-name";
    select.setAttribute("aria-pressed", String(layer.id === model.selectedId));
    const label = `拖曳排序：${layer.label}（方向鍵移動，Home 置頂，End 置底）`;
    const handle = Object.assign(document.createElement("button"), { type: "button", className: "btn", title: label });
    Object.assign(handle.dataset, { variant: "ghost", size: "icon-sm", layerHandle: "" });
    handle.setAttribute("aria-label", label);
    const icon = document.createElement("i");
    icon.dataset.lucide = "grip-vertical";
    icon.setAttribute("aria-hidden", "true");
    handle.append(icon);
    handle.classList.add("layer-handle");
    row.addEventListener("pointerdown", (event) => startLayerDrag(event, row));
    row.addEventListener("keydown", (event) => {
      if (layerDrag) {
        if (event.key === "Escape") { event.preventDefault(); finishLayerDrag(false); }
        return;
      }
      const layers = model.layers;
      const index = layers.findIndex((item) => item.id === layer.id);
      const target = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: layers.length - 1 }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      onReorder(layer.id, target);
    });
    row.append(select, handle);
    return row;
  };

  // 拿起的列不直接換 DOM 位置，避免失去 pointer capture。
  const clearDrag = () => {
    if (!layerDrag) return;
    const { row, pointerId, preview } = layerDrag;
    layerDrag = null;
    row.removeEventListener("pointermove", previewLayerDrag);
    row.removeEventListener("pointerup", endLayerDrag);
    row.removeEventListener("pointercancel", cancelLayerDrag);
    row.removeEventListener("lostpointercapture", cancelLayerDrag);
    window.removeEventListener("blur", cancelLayerDrag);
    if (row.hasPointerCapture(pointerId)) row.releasePointerCapture(pointerId);
    preview?.remove();
  };

  // 外部更新模型時一併清掉拖曳預覽，避免留下舊列與事件監聽器。
  const render = (next = model) => {
    clearDrag();
    model = next;
    const activeList = lists.findIndex((list) => list.contains(document.activeElement));
    const assetUrl = new Map(model.assets.map((asset) => [asset.id, asset.url]));
    for (const list of lists) {
      if (!model.layers) list.replaceChildren();
      else if (!model.interactive) list.replaceChildren(Object.assign(document.createElement("li"), { className: "layer-note", textContent: "這份食物的拆解還在製作中" }));
      else list.replaceChildren(...model.layers.map((layer) => layerRow(layer, assetUrl)));
    }
    refreshIcons();
    if (model.focus && activeList >= 0) {
      const row = lists[activeList].querySelector(`[data-layer-id="${model.focus.id}"]`);
      row?.querySelector(model.focus.handle ? "[data-layer-handle]" : ".layer-select")?.focus();
    }
  };

  const finishLayerDrag = (apply) => {
    if (!layerDrag) return;
    const { row, list, moved } = layerDrag;
    const id = row.dataset.layerId;
    const index = [...list.children].indexOf(row);
    clearDrag();
    if (!apply) render({ ...model, focus: { id, handle: true } });
    else if (moved) onReorder(id, index);
    else onSelect(id);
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
      row, list: row.parentElement, pointerId: event.pointerId,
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
  for (const list of lists) {
    list.closest("dialog")?.addEventListener("close", cancelLayerDrag);
  }

  return { render, cancel: cancelLayerDrag };
};
