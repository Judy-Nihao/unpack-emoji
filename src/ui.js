// shadcn-html 的共用 UI 結構；食物與圖層清單在面板、抽屜都用同一份建構方式。

/**
 * 建立縮圖＋文字的清單選取按鈕；呼叫端補上 foodId、aria-current 或 aria-pressed。
 * @param {{label: string, imageUrl: string, className?: string, onSelect: () => void}} options
 * @returns {HTMLButtonElement}
 */
export const createSidebarItem = ({ label, imageUrl, className = "sidebar-link", onSelect }) => {
  const button = Object.assign(document.createElement("button"), { type: "button", className });
  const thumbnail = Object.assign(document.createElement("img"), {
    className: "sidebar-thumb", src: imageUrl, alt: "", draggable: false,
  });
  const name = Object.assign(document.createElement("span"), { textContent: label });
  button.append(thumbnail, name);
  button.addEventListener("click", onSelect);
  return button;
};

// Lucide（CDN）把 <i data-lucide> 換成 SVG；CDN 未載入時仍保留文字或 aria-label。
export const refreshIcons = () => window.lucide?.createIcons();
