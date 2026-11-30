import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, test } from "node:test";
import { buildFoodDefinition } from "../src/loader.js";
import { createScene } from "../src/scene.js";

// 每份匯入的食物都要能用 game.json 的規則建立場景；可拖的食物每個零件都要有名稱、材質與拆開位置。
// 匯入新食物後忘了設定 game.json 時，這裡會擋下來。
const root = new URL("../", import.meta.url);
const readJson = async (relative) => JSON.parse(await readFile(new URL(relative, root), "utf8"));
const game = await readJson("data/game.json");
const catalog = await readJson("assets/emoji-source/catalog.json");

describe("game.json 涵蓋 catalog 裡的每份食物", () => {
  for (const entry of catalog.foods) {
    test(`${entry.name}（${entry.id}）有遊戲規則，而且能建立場景`, async () => {
      const rules = game.foods[entry.id];
      assert.ok(rules, `game.json 缺少 foods.${entry.id}`);
      const manifest = await readJson(`assets/emoji-source/${entry.manifest.replace("./", "")}`);
      const definition = buildFoodDefinition(manifest, { ...entry, manifestUrl: `http://localhost/assets/emoji-source/${entry.id}/manifest.json` });

      assert.doesNotThrow(() => createScene(definition, rules, game));
      assert.ok(rules.hint, "要有提示文字（可拖：教怎麼開始；不可拖：說明原因）");
      if (!rules.interactive) return;
      for (const object of definition.objects) {
        assert.ok(rules.labels?.[object.id], `${object.id} 缺少 labels`);
        assert.ok(rules.materials?.[object.id], `${object.id} 缺少 materials`);
        assert.ok(rules.exploded?.[object.id], `${object.id} 缺少 exploded`);
      }
    });
  }
});
