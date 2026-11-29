// 滑鼠與觸控輸入：Pointer Events + pointer capture，一次只拖一個物件。
// 回呼會帶事件時間（event.timeStamp，毫秒），手感模組用它計算拖曳速度。
// 完整處理放開、系統取消（pointercancel）、失去 capture、視窗失焦與 Esc。

export const attachPointerInput = (canvas, { toFood, hitTest, isEnabled, onDragStart, onDragMove, onDragEnd, onDragCancel }) => {
  let activePointerId = null;

  const pointFrom = (event) => {
    const rect = canvas.getBoundingClientRect();
    return toFood(event.clientX - rect.left, event.clientY - rect.top);
  };

  // 游標樣式由 CSS 依 data-cursor 決定，不直接設定 style。
  const setCursor = (value) => {
    if (value) canvas.dataset.cursor = value;
    else delete canvas.dataset.cursor;
  };

  const release = () => {
    const pointerId = activePointerId;
    activePointerId = null;
    if (pointerId !== null && canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    setCursor(null);
  };

  const cancel = () => {
    if (activePointerId === null) return;
    release();
    onDragCancel();
  };

  const handleDown = (event) => {
    if (!isEnabled() || activePointerId !== null || event.button > 0) return;
    const point = pointFrom(event);
    const objectId = hitTest(point);
    if (!objectId) return;
    event.preventDefault();
    activePointerId = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
    setCursor("grabbing");
    onDragStart(objectId, point, event.timeStamp);
  };

  const handleMove = (event) => {
    if (event.pointerId === activePointerId) {
      onDragMove(pointFrom(event), event.timeStamp);
      return;
    }
    if (activePointerId === null && event.pointerType === "mouse") {
      setCursor(isEnabled() && hitTest(pointFrom(event)) ? "grab" : null);
    }
  };

  const handleUp = (event) => {
    if (event.pointerId !== activePointerId) return;
    release();
    onDragEnd();
  };

  const handleCancel = (event) => {
    if (event.pointerId === activePointerId) cancel();
  };

  const handleKey = (event) => {
    if (event.key === "Escape") cancel();
  };

  const listeners = [
    [canvas, "pointerdown", handleDown],
    [canvas, "pointermove", handleMove],
    [canvas, "pointerup", handleUp],
    [canvas, "pointercancel", handleCancel],
    // pointerup 之後也會觸發 lostpointercapture，那時 activePointerId 已清空，不會誤判為取消。
    [canvas, "lostpointercapture", handleCancel],
    [canvas, "pointerleave", (event) => event.pointerType === "mouse" && activePointerId === null && setCursor(null)],
    [window, "blur", cancel],
    [window, "keydown", handleKey],
  ];
  for (const [target, type, handler] of listeners) target.addEventListener(type, handler);

  return {
    cancel,
    detach: () => {
      cancel();
      for (const [target, type, handler] of listeners) target.removeEventListener(type, handler);
    },
  };
};
