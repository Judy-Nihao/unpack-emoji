// 匯入 ChatGPT 產生的食物素材包到 assets/emoji-source/，並更新 catalog.json。
// 用法：npm run import -- "<素材包資料夾或其上層 output 資料夾>"
// 只複製網頁會讀的檔案：manifest.json、master.png、manifest 引用的 assets/*.png。

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_DEST = path.join(projectRoot, "assets", "emoji-source");

// 讀 PNG 檔頭的 IHDR 取得寬高；不是 PNG 時回傳 null。
export const readPngSize = (buffer) => {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (buffer.toString("ascii", 12, 16) !== "IHDR") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
};

// 素材包內的相對路徑不可跳出素材包，也不可是絕對路徑。
const isSafeRelative = (p) =>
  typeof p === "string" && p.length > 0 && !path.isAbsolute(p) && !p.split(/[\\/]/).includes("..");

// 找出要匯入的素材包：本身有 manifest.json，或是它底下一層含 manifest.json 的資料夾。
export const findPacks = async (inputDir) => {
  if (existsSync(path.join(inputDir, "manifest.json"))) return [inputDir];
  const entries = await readdir(inputDir, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory() && existsSync(path.join(inputDir, e.name, "manifest.json")))
    .map((e) => path.join(inputDir, e.name))
    .sort();
};

// 檢查 manifest 與它引用的檔案；回傳要複製的相對路徑清單與錯誤。
export const validatePack = async (packDir) => {
  const errors = [];
  let manifest;
  try {
    manifest = JSON.parse(await readFile(path.join(packDir, "manifest.json"), "utf8"));
  } catch (error) {
    return { errors: [`manifest.json 無法讀取或不是合法 JSON：${error.message}`] };
  }

  const { id, canvas, master, assets = [], layers = [], groups = [] } = manifest;
  if (!ID_PATTERN.test(id ?? "")) errors.push(`id 必須是小寫英數與連字號：${JSON.stringify(id)}`);
  if (!canvas?.width || !canvas?.height) errors.push("缺少 canvas.width / canvas.height");

  const files = ["manifest.json"];

  const checkPng = async (relPath, label) => {
    if (!isSafeRelative(relPath)) {
      errors.push(`${label} 路徑不合法：${JSON.stringify(relPath)}`);
      return;
    }
    const abs = path.join(packDir, relPath);
    if (!existsSync(abs)) {
      errors.push(`${label} 找不到檔案：${relPath}`);
      return;
    }
    const size = readPngSize(await readFile(abs));
    if (!size) errors.push(`${label} 不是 PNG：${relPath}`);
    else if (canvas && (size.width !== canvas.width || size.height !== canvas.height))
      errors.push(`${label} 尺寸 ${size.width}×${size.height}，manifest 要求 ${canvas.width}×${canvas.height}：${relPath}`);
    files.push(relPath);
  };

  if (master) await checkPng(master, "master");
  else errors.push("缺少 master");

  const assetIds = new Set();
  for (const asset of assets) {
    if (assetIds.has(asset.id)) errors.push(`asset id 重複：${asset.id}`);
    assetIds.add(asset.id);
    await checkPng(asset.src, `asset ${asset.id}`);
  }
  if (assets.length === 0) errors.push("assets 是空的");

  const layerIds = new Set();
  for (const layer of layers) {
    if (layerIds.has(layer.id)) errors.push(`layer id 重複：${layer.id}`);
    layerIds.add(layer.id);
    if (!assetIds.has(layer.assetId)) errors.push(`layer ${layer.id} 引用不存在的 asset：${layer.assetId}`);
  }
  for (const layer of layers) {
    if (layer.logicalObjectId && !layerIds.has(layer.logicalObjectId))
      errors.push(`layer ${layer.id} 的 logicalObjectId 指向不存在的 layer：${layer.logicalObjectId}`);
  }
  if (layers.length === 0) errors.push("layers 是空的");

  for (const group of groups) {
    for (const child of group.children ?? []) {
      if (!layerIds.has(child)) errors.push(`group ${group.id} 的成員不存在：${child}`);
    }
  }

  // 同一個透明度的圖層合併成一行，例如 16 顆珍珠。
  const layersByOpacity = Map.groupBy(
    layers.filter((l) => l.opacity !== undefined && l.opacity < 1),
    (l) => l.opacity,
  );
  const describeLayers = (ids) => (ids.length > 3 ? `${ids[0]} 等 ${ids.length} 個圖層` : ids.join("、"));

  // 需要人工在 game.json 設定的特殊規則，提醒讀 README。
  const notices = [
    ...groups.map((g) => `群組 ${g.id}（${(g.children ?? []).join("、")}）`),
    ...layers.filter((l) => l.logicalObjectId).map((l) => `${l.id} 是 ${l.logicalObjectId} 的第二次繪製`),
    ...layers.filter((l) => l.clipRect).map((l) => `${l.id} 有 clipRect`),
    ...[...layersByOpacity].map(([opacity, ls]) => `${describeLayers(ls.map((l) => l.id))} 透明度 ${opacity}`),
  ];

  return { manifest, files: [...new Set(files)], errors, notices };
};

// 從素材包 README 第一行標題取中文名稱，例如「# 珍珠奶茶 Bubble Tea — Unpack Emoji」→「珍珠奶茶」。
export const readDisplayName = async (packDir, fallback) => {
  try {
    const firstHeading = (await readFile(path.join(packDir, "README.md"), "utf8")).match(/^#\s+(.+)$/m)?.[1] ?? "";
    const name = firstHeading.split(/\s+[—-]\s+/)[0].match(/^[^A-Za-z]+/)?.[0].trim();
    return name || fallback;
  } catch {
    return fallback;
  }
};

const hashFiles = async (baseDir, files) => {
  const hash = createHash("sha256");
  for (const rel of [...files].sort()) {
    const abs = path.join(baseDir, rel);
    if (!existsSync(abs)) return null;
    hash.update(rel).update(await readFile(abs));
  }
  return hash.digest("hex");
};

const listFiles = async (dir, prefix = "") => {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((e) =>
      e.isDirectory() ? listFiles(path.join(dir, e.name), path.join(prefix, e.name)) : [path.join(prefix, e.name)],
    ),
  );
  return nested.flat();
};

// 目的地的檔案集合與內容都和來源相同時，視為未變更。
const isUnchanged = async (packDir, destDir, files) => {
  if (!existsSync(destDir)) return false;
  const destFiles = (await listFiles(destDir)).filter((f) => path.basename(f) !== ".DS_Store");
  if (destFiles.length !== files.length) return false;
  return (await hashFiles(packDir, files)) === (await hashFiles(destDir, files));
};

// 先複製到暫存資料夾再整個換上，舊版多出的檔案不會殘留。
const copyPack = async (packDir, destDir, files) => {
  const tempDir = `${destDir}.importing`;
  await rm(tempDir, { recursive: true, force: true });
  for (const rel of files) {
    await mkdir(path.dirname(path.join(tempDir, rel)), { recursive: true });
    await cp(path.join(packDir, rel), path.join(tempDir, rel));
  }
  await rm(destDir, { recursive: true, force: true });
  await rename(tempDir, destDir);
};

const readCatalog = async (catalogPath) =>
  existsSync(catalogPath) ? JSON.parse(await readFile(catalogPath, "utf8")) : { foods: [] };

// 已存在的項目保留原名稱與順序（可能被手動改過），新的接在最後。
export const upsertCatalogEntry = (catalog, entry) => {
  const exists = catalog.foods.some((f) => f.id === entry.id);
  return {
    ...catalog,
    foods: exists
      ? catalog.foods.map((f) => (f.id === entry.id ? { ...entry, name: f.name } : f))
      : [...catalog.foods, entry],
  };
};

export const importFoods = async (inputDir, destRoot = DEFAULT_DEST) => {
  const packs = await findPacks(inputDir);
  const results = [];
  const catalogPath = path.join(destRoot, "catalog.json");
  let catalog = await readCatalog(catalogPath);

  for (const packDir of packs) {
    const { manifest, files, errors, notices } = await validatePack(packDir);
    if (errors.length > 0) {
      results.push({ pack: path.basename(packDir), status: "failed", errors });
      continue;
    }
    const destDir = path.join(destRoot, manifest.id);
    const existed = existsSync(destDir);
    const unchanged = await isUnchanged(packDir, destDir, files);
    if (!unchanged) await copyPack(packDir, destDir, files);

    const name = await readDisplayName(packDir, manifest.id);
    catalog = upsertCatalogEntry(catalog, { id: manifest.id, name, manifest: `./${manifest.id}/manifest.json` });
    results.push({
      pack: path.basename(packDir),
      id: manifest.id,
      status: unchanged ? "unchanged" : existed ? "updated" : "imported",
      files,
      notices,
    });
  }

  await mkdir(destRoot, { recursive: true });
  await writeFile(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`);
  return { packs, results };
};

const STATUS_LABEL = { imported: "新增", updated: "更新", unchanged: "未變更", failed: "失敗" };

const main = async () => {
  const inputDir = process.argv[2];
  if (!inputDir) {
    console.error('用法：npm run import -- "<素材包資料夾或 output 資料夾>"');
    process.exit(1);
  }
  const { packs, results } = await importFoods(path.resolve(inputDir));
  if (packs.length === 0) {
    console.error(`找不到含 manifest.json 的素材包：${inputDir}`);
    process.exit(1);
  }
  for (const r of results) {
    console.log(`\n[${STATUS_LABEL[r.status]}] ${r.pack}${r.id ? ` → assets/emoji-source/${r.id}/` : ""}`);
    if (r.errors) r.errors.forEach((e) => console.log(`  ✗ ${e}`));
    if (r.files) console.log(`  檔案 ${r.files.length} 個`);
    if (r.notices?.length) {
      console.log("  需要在 data/game.json 設定（先讀素材包 README）：");
      r.notices.forEach((n) => console.log(`  - ${n}`));
    }
  }
  if (results.some((r) => r.status === "failed")) process.exit(1);
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
