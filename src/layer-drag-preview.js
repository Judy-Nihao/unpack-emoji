// 整列拖曳的浮動預覽。依專案規則，動態位置畫在 Canvas，不寫 DOM inline style。
export const createLayerDragPreview = (row) => {
  const rect = row.getBoundingClientRect();
  const text = row.querySelector('.layer-name');
  const thumb = row.querySelector('img');
  const handle = row.querySelector('[data-layer-handle]');
  const textRect = text.getBoundingClientRect();
  const thumbRect = thumb.getBoundingClientRect();
  const textStyle = getComputedStyle(text);
  const rowStyle = getComputedStyle(row);
  const svg = handle.querySelector('svg');
  const iconRect = svg?.getBoundingClientRect();
  const canvas = document.createElement('canvas');
  canvas.className = 'layer-drag-preview';
  canvas.dataset.layerDragPreview = '';
  canvas.setAttribute('aria-hidden', 'true');
  const dpr = window.devicePixelRatio || 1;
  // 手機預覽必須在 dialog 的 top layer 裡，才不會被抽屜蓋住。
  (row.closest('dialog') ?? document.body).append(canvas);
  const overlayRect = canvas.getBoundingClientRect();
  canvas.width = Math.round(overlayRect.width * dpr);
  canvas.height = Math.round(overlayRect.height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.translate(-overlayRect.left, -overlayRect.top);
  const color = rowStyle.getPropertyValue('--sidebar-accent-foreground').trim();
  const background = rowStyle.getPropertyValue('--sidebar-accent').trim();
  const draw = (deltaY) => {
    ctx.clearRect(overlayRect.left, overlayRect.top, overlayRect.width, overlayRect.height);
    ctx.save();
    ctx.translate(rect.left, rect.top + deltaY);
    ctx.fillStyle = background;
    ctx.beginPath();
    ctx.roundRect(0, 0, rect.width, rect.height, parseFloat(rowStyle.borderRadius) || 0);
    ctx.fill();
    if (thumb.complete && thumb.naturalWidth) {
      ctx.drawImage(thumb, thumbRect.left - rect.left, thumbRect.top - rect.top, thumbRect.width, thumbRect.height);
    }
    ctx.fillStyle = color;
    ctx.font = `${textStyle.fontWeight} ${textStyle.fontSize} ${textStyle.fontFamily}`;
    ctx.textBaseline = 'middle';
    ctx.save();
    ctx.beginPath();
    ctx.rect(textRect.left - rect.left, 0, textRect.width, rect.height);
    ctx.clip();
    ctx.fillText(text.textContent, textRect.left - rect.left, textRect.top - rect.top + textRect.height / 2);
    ctx.restore();
    // 沿用 Lucide 圖示的實際幾何與尺寸，不另設一組把手尺寸。
    if (svg) {
      const viewBox = svg.viewBox.baseVal;
      ctx.translate(iconRect.left - rect.left, iconRect.top - rect.top);
      ctx.scale(iconRect.width / viewBox.width, iconRect.height / viewBox.height);
      ctx.strokeStyle = color;
      ctx.lineWidth = Number(svg.getAttribute('stroke-width'));
      for (const dot of svg.querySelectorAll('circle')) {
        ctx.beginPath();
        ctx.arc(Number(dot.getAttribute('cx')), Number(dot.getAttribute('cy')), Number(dot.getAttribute('r')), 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();
  };
  return { draw, remove: () => canvas.remove() };
};
