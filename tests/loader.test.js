import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, test } from "node:test";
import { alphaAt, buildAlphaMask, buildFoodDefinition, loadCatalog, loadFood } from "../src/loader.js";

const CATALOG_URL = "http://localhost:5173/assets/emoji-source/catalog.json";
const sourceRoot = new URL("../assets/emoji-source/", import.meta.url);

const readJson = async (relative) => JSON.parse(await readFile(new URL(relative, sourceRoot), "utf8"));

// 假的 fetch：把網址對應到專案內的真實 JSON，可另外指定失敗的網址。
const fakeFetchJson = ({ failing = [] } = {}) => async (url) => {
  if (failing.includes(url)) throw new Error(`HTTP 404：${url}`);
  const prefix = "http://localhost:5173/assets/emoji-source/";
  return readJson(url.replace(prefix, ""));
};

// 假的圖片載入：記錄呼叫次數，可指定載入失敗的檔名。
const fakeImages = ({ failingFiles = [] } = {}) => {
  const calls = [];
  return {
    calls,
    loadImage: async (url) => {
      calls.push(url);
      if (failingFiles.some((file) => url.endsWith(file))) throw new Error(`load failed: ${url}`);
      return { url, width: 256, height: 256 };
    },
    readImageData: (image) => ({ width: 2, height: 1, data: new Uint8ClampedArray([0, 0, 0, 0, 9, 9, 9, 255]), image }),
  };
};

// 珍珠奶茶的素材還在專案裡，但拆解未完成、不在 catalog 中（2026-11-30 換成煎蛋）；
// 仍用它測吸管兩次繪製、clipRect、半透明這些特殊配置，所以 catalog 找不到時直接組出項目。
const entryFor = async (id) => {
  const catalog = await loadCatalog(CATALOG_URL, { fetchJson: fakeFetchJson() });
  return (
    catalog.find((food) => food.id === id) ??
    { id, name: { "bubble-tea": "珍珠奶茶" }[id] ?? id, manifestUrl: new URL(`${id}/manifest.json`, CATALOG_URL).href }
  );
};

const loadDefinition = async (id) => buildFoodDefinition(await readJson(`${id}/manifest.json`), await entryFor(id));

describe("loadCatalog", () => {
  test("manifest 路徑相對於 catalog 的網址解析", async () => {
    const catalog = await loadCatalog(CATALOG_URL, { fetchJson: fakeFetchJson() });

    // 不寫死食物數量：匯入新食物後 catalog 會變長，這裡只驗證網址解析。
    assert.deepEqual(catalog.slice(0, 2).map((food) => [food.id, food.name]), [
      ["strawberry-shortcake", "草莓鮮奶油蛋糕"],
      ["cooking", "平底鍋煎蛋"],
    ]);
    for (const food of catalog) {
      assert.equal(food.manifestUrl, `http://localhost:5173/assets/emoji-source/${food.id}/manifest.json`);
    }
  });

  test("catalog 讀不到時，錯誤訊息寫出網址", async () => {
    await assert.rejects(
      loadCatalog(CATALOG_URL, { fetchJson: fakeFetchJson({ failing: [CATALOG_URL] }) }),
      (error) => error.message.includes("食物清單") && error.message.includes(CATALOG_URL),
    );
  });
});

describe("buildFoodDefinition：蛋糕", () => {
  test("圖片網址相對於 manifest，不會變成 assets/assets", async () => {
    const food = await loadDefinition("strawberry-shortcake");

    assert.equal(food.masterUrl, "http://localhost:5173/assets/emoji-source/strawberry-shortcake/master.png");
    assert.equal(
      food.assets.find((asset) => asset.id === "sponge-lower").url,
      "http://localhost:5173/assets/emoji-source/strawberry-shortcake/assets/sponge-lower.png",
    );
    assert.ok(food.assets.every((asset) => !asset.url.includes("assets/assets")));
  });

  test("繪製步驟依 zIndex 由下到上；6 個零件各自是一個物件", async () => {
    const food = await loadDefinition("strawberry-shortcake");

    assert.deepEqual(
      food.drawSteps.map((step) => step.id),
      ["sponge-lower", "cream-filling", "sponge-upper", "top-back-frosting", "strawberry-fruit", "strawberry-calyx"],
    );
    assert.equal(food.objects.length, 6);
  });

  test("草莓群組包含果肉與綠葉", async () => {
    const food = await loadDefinition("strawberry-shortcake");

    assert.deepEqual(food.groups, [{ id: "strawberry-topping", objectIds: ["strawberry-fruit", "strawberry-calyx"] }]);
  });
});

describe("buildFoodDefinition：珍珠奶茶", () => {
  test("吸管兩次繪製屬於同一個物件，第二次保留 clipRect", async () => {
    const food = await loadDefinition("bubble-tea");
    const straw = food.objects.find((object) => object.id === "straw");
    const upper = food.drawSteps.find((step) => step.id === "straw-upper-render-pass");

    assert.deepEqual(straw.drawStepIds, ["straw", "straw-upper-render-pass"]);
    assert.equal(upper.objectId, "straw");
    assert.deepEqual(upper.clipRect, { x: 0, y: 0, width: 256, height: 64 });
    assert.equal(food.objects.filter((object) => object.id === "straw-upper-render-pass").length, 0);
  });

  test("16 顆珍珠各自是一個物件，共 20 個物件、21 個繪製步驟", async () => {
    const food = await loadDefinition("bubble-tea");

    assert.equal(food.objects.filter((object) => object.id.startsWith("pearl-instance-")).length, 16);
    assert.equal(food.objects.length, 20);
    assert.equal(food.drawSteps.length, 21);
  });

  test("保留 manifest 的透明度：珍珠 0.86、杯子 0.23", async () => {
    const food = await loadDefinition("bubble-tea");
    const opacityOf = (id) => food.drawSteps.find((step) => step.id === id).opacity;

    assert.equal(opacityOf("pearl-instance-01"), 0.86);
    assert.equal(opacityOf("cup"), 0.23);
    assert.equal(opacityOf("lid"), 1);
  });
});

describe("buildFoodDefinition：配置錯誤", () => {
  test("引用不存在的 asset、layer 時一次列出所有問題", () => {
    const manifest = {
      id: "broken",
      canvas: { width: 256, height: 256 },
      master: "master.png",
      assets: [{ id: "a", src: "assets/a.png" }],
      layers: [
        { id: "one", assetId: "missing-asset", x: 0, y: 0, scale: 1, zIndex: 0 },
        { id: "two", assetId: "a", x: 0, y: 0, scale: 1, zIndex: 1, logicalObjectId: "ghost" },
      ],
      groups: [{ id: "g", children: ["nobody"] }],
    };
    const entry = { id: "broken", name: "壞掉", manifestUrl: "http://localhost/broken/manifest.json" };

    assert.throws(
      () => buildFoodDefinition(manifest, entry),
      (error) =>
        error.details.length === 3 &&
        error.details.some((d) => d.includes("missing-asset")) &&
        error.details.some((d) => d.includes("ghost")) &&
        error.details.some((d) => d.includes("nobody")),
    );
  });
});

describe("loadFood", () => {
  test("每張圖片只載入一次，並建立透明像素點擊資料", async () => {
    const images = fakeImages();

    const food = await loadFood(await entryFor("bubble-tea"), { fetchJson: fakeFetchJson(), ...images });

    // 7 張零件 + master；16 顆珍珠共用 3 張圖，吸管兩次繪製共用 1 張圖。
    assert.equal(images.calls.length, 8);
    assert.equal(food.images.size, 7);
    assert.equal(food.masks.size, 7);
    assert.equal(food.masterImage.url, food.definition.masterUrl);
  });

  test("圖片缺檔時，錯誤訊息列出每個失敗的檔名", async () => {
    const images = fakeImages({ failingFiles: ["straw.png", "lid.png"] });

    await assert.rejects(
      loadFood(await entryFor("bubble-tea"), { fetchJson: fakeFetchJson(), ...images }),
      (error) =>
        error.message.includes("珍珠奶茶") &&
        error.details.some((d) => d.includes("assets/straw.png")) &&
        error.details.some((d) => d.includes("assets/lid.png")),
    );
  });

  test("manifest 讀不到時，錯誤訊息寫出食物名稱與網址", async () => {
    const catalog = await loadCatalog(CATALOG_URL, { fetchJson: fakeFetchJson() });
    const entry = catalog.find((f) => f.id === "strawberry-shortcake");

    await assert.rejects(
      loadFood(entry, { fetchJson: fakeFetchJson({ failing: [entry.manifestUrl] }), ...fakeImages() }),
      (error) => error.message.includes("草莓鮮奶油蛋糕") && error.message.includes(entry.manifestUrl),
    );
  });
});

describe("透明像素點擊資料", () => {
  test("讀出每個像素的透明度，超出圖片範圍回傳 0", () => {
    const mask = buildAlphaMask({ width: 2, height: 1, data: new Uint8ClampedArray([0, 0, 0, 0, 9, 9, 9, 255]) });

    assert.equal(alphaAt(mask, 0, 0), 0);
    assert.equal(alphaAt(mask, 1.7, 0.2), 255);
    assert.equal(alphaAt(mask, -1, 0), 0);
    assert.equal(alphaAt(mask, 2, 0), 0);
    assert.equal(alphaAt(mask, 0, 1), 0);
  });
});
