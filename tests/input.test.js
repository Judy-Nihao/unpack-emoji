import assert from "node:assert/strict";
import { test } from "node:test";
import { attachPointerInput } from "../src/input.js";

const pointer = (target, type, x, y) => {
  const event = new Event(type, { cancelable: true });
  Object.assign(event, { pointerId: 1, button: 0, pointerType: "mouse", clientX: x, clientY: y });
  target.dispatchEvent(event);
};

test("最後位置只有 pointerup 送達時，放下位置仍等於放開座標", () => {
  const previousWindow = globalThis.window;
  globalThis.window = new EventTarget();
  const canvas = Object.assign(new EventTarget(), {
    dataset: {},
    getBoundingClientRect: () => ({ left: 10, top: 20 }),
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
  });
  let current;
  let dropped;
  let input;
  try {
    input = attachPointerInput(canvas, {
      toFood: (x, y) => ({ x, y }),
      hitTest: () => "piece",
      isEnabled: () => true,
      onDragStart: (id, point) => { current = point; },
      onDragMove: (point) => { current = point; },
      onDragEnd: () => { dropped = current; },
      onDragCancel: () => {},
    });
    pointer(canvas, "pointerdown", 100, 100);
    pointer(canvas, "pointermove", 101, 100);
    pointer(canvas, "pointerup", 102, 101);
    assert.deepEqual(dropped, { x: 92, y: 81 });
  } finally {
    input?.detach();
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

const { readFile } = await import("node:fs/promises");
const { buildFoodDefinition } = await import("../src/loader.js");
const { createScene } = await import("../src/scene.js");
const game = JSON.parse(await readFile(new URL("../data/game.json", import.meta.url), "utf8"));
const manifest = JSON.parse(await readFile(new URL("../assets/emoji-source/strawberry-shortcake/manifest.json", import.meta.url), "utf8"));
const definition = buildFoodDefinition(manifest, { id: manifest.id, name: "蛋糕", manifestUrl: "http://localhost/assets/emoji-source/strawberry-shortcake/manifest.json" });

for (const interruption of ["pointercancel", "lostpointercapture", "blur", "Escape"]) {
  test(`${interruption}：系統中斷保留最後位置，只有 Esc 還原`, () => {
    const previousWindow = globalThis.window;
    globalThis.window = new EventTarget();
    const scene = createScene(definition, game.foods[manifest.id], game);
    scene.explode();
    const initial = { ...scene.getOffset("strawberry-calyx") };
    const canvas = Object.assign(new EventTarget(), {
      dataset: {}, getBoundingClientRect: () => ({ left: 0, top: 0 }),
      setPointerCapture: () => {}, hasPointerCapture: () => false,
    });
    let input;
    try {
      input = attachPointerInput(canvas, {
        toFood: (x, y) => ({ x, y }), hitTest: () => "strawberry-calyx", isEnabled: () => true,
        onDragStart: (id, point) => scene.beginDrag(id, point),
        onDragMove: scene.dragTo, onDragEnd: scene.endDrag, onDragCancel: scene.cancelDrag,
      });
      pointer(canvas, "pointerdown", 100, 100);
      pointer(canvas, "pointermove", 101, 101);
      if (interruption === "blur") globalThis.window.dispatchEvent(new Event("blur"));
      else if (interruption === "Escape") {
        const event = new Event("keydown"); Object.assign(event, { key: "Escape" });
        globalThis.window.dispatchEvent(event);
      } else pointer(canvas, interruption, 0, 0); // 取消事件的座標不一定有效，不應拿來放置。
      pointer(canvas, "pointerup", 200, 200); // 中斷後的遲到事件不得再移動零件。
      assert.deepEqual(scene.getOffset("strawberry-calyx"), interruption === "Escape" ? initial : { x: initial.x + 1, y: initial.y + 1 });
      assert.equal(scene.isDragging(), false);
    } finally {
      input?.detach();
      if (previousWindow === undefined) delete globalThis.window;
      else globalThis.window = previousWindow;
    }
  });
}
