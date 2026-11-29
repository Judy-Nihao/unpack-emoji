import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { importFoods, readPngSize } from "../scripts/import-food.mjs";

// 只含 PNG 檔頭與 IHDR 寬高的假圖片，足夠驗證尺寸讀取。
const fakePng = (width, height) => {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
};

const baseManifest = (id) => ({
  id,
  canvas: { width: 256, height: 256 },
  master: "master.png",
  assets: [{ id: "part-a", src: "assets/part-a.png" }],
  layers: [{ id: "part-a", assetId: "part-a", x: 128, y: 128, scale: 1, zIndex: 0, opacity: 1 }],
  groups: [],
});

const writePack = async (dir, { manifest, readmeTitle, extraFiles = {}, pngSize = 256 } = {}) => {
  await mkdir(path.join(dir, "assets"), { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  await writeFile(path.join(dir, "master.png"), fakePng(256, 256));
  for (const asset of manifest.assets) await writeFile(path.join(dir, asset.src), fakePng(pngSize, pngSize));
  if (readmeTitle) await writeFile(path.join(dir, "README.md"), `# ${readmeTitle}\n\n內容`);
  for (const [rel, content] of Object.entries(extraFiles)) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), content);
  }
};

const listTree = async (dir, prefix = "") => {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((e) => (e.isDirectory() ? listTree(path.join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`])),
  );
  return nested.flat().sort();
};

let workDir;
let sourceDir;
let destDir;

beforeEach(async () => {
  workDir = await mkdtemp(path.join(os.tmpdir(), "import-food-"));
  sourceDir = path.join(workDir, "output");
  destDir = path.join(workDir, "emoji-source");
  await mkdir(sourceDir, { recursive: true });
});

afterEach(async () => {
  if (workDir) await rm(workDir, { recursive: true, force: true });
});

describe("readPngSize", () => {
  test("讀出 PNG 寬高，非 PNG 回傳 null", () => {
    assert.deepEqual(readPngSize(fakePng(256, 128)), { width: 256, height: 128 });
    assert.equal(readPngSize(Buffer.from("not a png at all, just text....")), null);
  });
});

describe("importFoods", () => {
  test("只複製網頁需要的檔案，略過驗證工具、zip 與本機路徑紀錄", async () => {
    await writePack(path.join(sourceDir, "cake"), {
      manifest: baseManifest("cake"),
      readmeTitle: "草莓鮮奶油蛋糕 Strawberry Shortcake — Unpack Emoji",
      extraFiles: {
        "package.json": "{}",
        "tools/reassemble.mjs": "",
        "validation/reassembled.png": "x",
        "generation-prompts.json": "{}",
        "source-paths.json": '{"master":"/Users/someone/secret.png"}',
      },
    });
    await writeFile(path.join(sourceDir, "cake.zip"), "zip");

    const { results } = await importFoods(sourceDir, destDir);

    assert.equal(results[0].status, "imported");
    assert.deepEqual(await listTree(destDir), [
      "cake/assets/part-a.png",
      "cake/manifest.json",
      "cake/master.png",
      "catalog.json",
    ]);
  });

  test("catalog 使用 README 標題的中文名稱，manifest 路徑相對於 catalog", async () => {
    await writePack(path.join(sourceDir, "tea"), {
      manifest: baseManifest("bubble-tea"),
      readmeTitle: "珍珠奶茶 Bubble Tea — Unpack Emoji",
    });

    await importFoods(sourceDir, destDir);
    const catalog = JSON.parse(await readFile(path.join(destDir, "catalog.json"), "utf8"));

    assert.deepEqual(catalog.foods, [{ id: "bubble-tea", name: "珍珠奶茶", manifest: "./bubble-tea/manifest.json" }]);
  });

  test("直接給單一素材包路徑也能匯入", async () => {
    const packDir = path.join(sourceDir, "cake");
    await writePack(packDir, { manifest: baseManifest("cake") });

    const { results } = await importFoods(packDir, destDir);

    assert.equal(results[0].status, "imported");
    assert.ok(existsSync(path.join(destDir, "cake", "manifest.json")));
  });

  test("重跑時內容沒變就標記未變更；改過就更新並移除舊版多出的圖片", async () => {
    const packDir = path.join(sourceDir, "cake");
    const manifest = baseManifest("cake");
    manifest.assets.push({ id: "part-b", src: "assets/part-b.png" });
    manifest.layers.push({ id: "part-b", assetId: "part-b", x: 0, y: 0, scale: 1, zIndex: 1 });
    await writePack(packDir, { manifest });
    await importFoods(sourceDir, destDir);

    const second = await importFoods(sourceDir, destDir);
    assert.equal(second.results[0].status, "unchanged");

    await rm(path.join(packDir, "assets", "part-b.png"));
    await writePack(packDir, { manifest: baseManifest("cake") });
    const third = await importFoods(sourceDir, destDir);

    assert.equal(third.results[0].status, "updated");
    assert.equal(existsSync(path.join(destDir, "cake", "assets", "part-b.png")), false);
  });

  test("已存在的 catalog 項目保留手動改過的名稱與順序", async () => {
    await mkdir(destDir, { recursive: true });
    await writeFile(
      path.join(destDir, "catalog.json"),
      JSON.stringify({ foods: [{ id: "cake", name: "我的蛋糕", manifest: "./cake/manifest.json" }, { id: "other", name: "其他", manifest: "./other/manifest.json" }] }),
    );
    await writePack(path.join(sourceDir, "cake"), { manifest: baseManifest("cake"), readmeTitle: "草莓蛋糕 Cake — x" });

    await importFoods(sourceDir, destDir);
    const catalog = JSON.parse(await readFile(path.join(destDir, "catalog.json"), "utf8"));

    assert.deepEqual(catalog.foods.map((f) => [f.id, f.name]), [["cake", "我的蛋糕"], ["other", "其他"]]);
  });

  test("圖片缺檔、尺寸不符、引用不存在的 asset 時匯入失敗且不寫入", async () => {
    const manifest = baseManifest("broken");
    manifest.assets.push({ id: "missing", src: "assets/missing.png" });
    manifest.layers.push({ id: "ghost", assetId: "nope", x: 0, y: 0, scale: 1, zIndex: 2 });
    const packDir = path.join(sourceDir, "broken");
    await writePack(packDir, { manifest: baseManifest("broken"), pngSize: 128 });
    await writeFile(path.join(packDir, "manifest.json"), JSON.stringify(manifest));

    const { results } = await importFoods(sourceDir, destDir);

    assert.equal(results[0].status, "failed");
    const text = results[0].errors.join("\n");
    assert.match(text, /找不到檔案：assets\/missing\.png/);
    assert.match(text, /尺寸 128×128/);
    assert.match(text, /不存在的 asset：nope/);
    assert.equal(existsSync(path.join(destDir, "broken")), false);
  });

  test("拒絕跳出素材包的路徑", async () => {
    const manifest = baseManifest("escape");
    manifest.assets[0].src = "../outside.png";
    const packDir = path.join(sourceDir, "escape");
    await mkdir(packDir, { recursive: true });
    await writeFile(path.join(sourceDir, "outside.png"), fakePng(256, 256));
    await writeFile(path.join(packDir, "master.png"), fakePng(256, 256));
    await writeFile(path.join(packDir, "manifest.json"), JSON.stringify(manifest));

    const { results } = await importFoods(sourceDir, destDir);

    assert.equal(results[0].status, "failed");
    assert.match(results[0].errors.join("\n"), /路徑不合法/);
  });

  test("列出需要在 game.json 人工設定的特殊規則", async () => {
    const manifest = baseManifest("tea");
    manifest.layers.push({ id: "part-a-upper", assetId: "part-a", logicalObjectId: "part-a", clipRect: { x: 0, y: 0, width: 256, height: 64 }, opacity: 0.23 });
    manifest.groups = [{ id: "topping", children: ["part-a", "part-a-upper"] }];
    await writePack(path.join(sourceDir, "tea"), { manifest });

    const { results } = await importFoods(sourceDir, destDir);
    const notices = results[0].notices.join("\n");

    assert.match(notices, /群組 topping/);
    assert.match(notices, /part-a-upper 是 part-a 的第二次繪製/);
    assert.match(notices, /part-a-upper 有 clipRect/);
    assert.match(notices, /透明度 0\.23/);
  });
});
