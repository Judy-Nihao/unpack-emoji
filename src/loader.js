// 讀取食物清單與素材配置，轉成遊戲用的資料模型，並預載圖片與透明像素點擊資料。
// 瀏覽器限定的動作（fetch、載入圖片、讀像素）由外部注入，測試時可換成假的。

const createLoadError = (message, details = []) => Object.assign(new Error(message), { name: "FoodLoadError", details });

// 相對路徑一律用 URL 解析，避免字串拼接造成 assets/assets 或依賴工作目錄。
const resolveUrl = (relative, base) => new URL(relative, base).href;

// catalog 的 manifest 路徑相對於 catalog 本身的網址。
export const loadCatalog = async (catalogUrl, { fetchJson }) => {
  let catalog;
  try {
    catalog = await fetchJson(catalogUrl);
  } catch (error) {
    throw createLoadError(`無法讀取食物清單：${catalogUrl}`, [error.message]);
  }
  if (!Array.isArray(catalog?.foods)) throw createLoadError(`食物清單格式錯誤，缺少 foods：${catalogUrl}`);
  return catalog.foods.map(({ id, name, manifest }) => ({
    id,
    name: name ?? id,
    manifestUrl: resolveUrl(manifest, catalogUrl),
  }));
};

// manifest → 遊戲資料模型：
// - drawSteps：繪製步驟，依 zIndex 由下到上，每一步記錄它屬於哪個物件
// - objects：可拖曳的單位；同一個 logicalObjectId 的多次繪製（例如吸管）合成一個物件
// - groups：一起移動的物件（例如草莓的果肉與綠葉）
export const buildFoodDefinition = (manifest, { id, name, manifestUrl }) => {
  const errors = [];
  const assetIds = new Set(manifest.assets.map((asset) => asset.id));
  const layerIds = new Set(manifest.layers.map((layer) => layer.id));

  const drawSteps = manifest.layers
    .map((layer) => {
      if (!assetIds.has(layer.assetId)) errors.push(`圖層 ${layer.id} 引用不存在的圖片：${layer.assetId}`);
      if (layer.logicalObjectId && !layerIds.has(layer.logicalObjectId))
        errors.push(`圖層 ${layer.id} 的 logicalObjectId 指向不存在的圖層：${layer.logicalObjectId}`);
      return {
        id: layer.id,
        assetId: layer.assetId,
        objectId: layer.logicalObjectId ?? layer.id,
        x: layer.x,
        y: layer.y,
        scale: layer.scale ?? 1,
        rotation: layer.rotation ?? 0,
        opacity: layer.opacity ?? 1,
        zIndex: layer.zIndex ?? 0,
        anchor: layer.anchor ?? [0.5, 0.5],
        clipRect: layer.clipRect ?? null,
      };
    })
    .sort((a, b) => a.zIndex - b.zIndex);

  // 物件順序依 manifest 圖層順序；第二次繪製併入原物件，不另外產生物件。
  const objects = manifest.layers
    .filter((layer) => !layer.logicalObjectId)
    .map((layer) => ({
      id: layer.id,
      drawStepIds: manifest.layers
        .filter((other) => (other.logicalObjectId ?? other.id) === layer.id)
        .map((other) => other.id),
    }));
  const objectIds = new Set(objects.map((object) => object.id));

  const groups = (manifest.groups ?? []).map((group) => {
    const memberIds = (group.children ?? []).map((child) => {
      const layer = manifest.layers.find((l) => l.id === child);
      if (!layer) errors.push(`群組 ${group.id} 的成員不存在：${child}`);
      return layer?.logicalObjectId ?? child;
    });
    return { id: group.id, objectIds: [...new Set(memberIds)].filter((objectId) => objectIds.has(objectId)) };
  });

  if (errors.length > 0) throw createLoadError(`${name} 的素材配置有誤`, errors);

  return {
    id,
    name,
    canvas: { width: manifest.canvas.width, height: manifest.canvas.height },
    masterUrl: resolveUrl(manifest.master, manifestUrl),
    assets: manifest.assets.map((asset) => ({
      id: asset.id,
      src: asset.src,
      url: resolveUrl(asset.src, manifestUrl),
      bounds: asset.bounds ?? null,
    })),
    drawSteps,
    objects,
    groups,
  };
};

// 只保留每個像素的透明度，點擊判斷時查表，不在拖曳中重新讀圖。
export const buildAlphaMask = ({ width, height, data }) => {
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i += 1) alpha[i] = data[i * 4 + 3];
  return { width, height, alpha };
};

// x、y 是圖片自己的像素座標；超出範圍視為透明。
export const alphaAt = (mask, x, y) => {
  const px = Math.floor(x);
  const py = Math.floor(y);
  if (px < 0 || py < 0 || px >= mask.width || py >= mask.height) return 0;
  return mask.alpha[py * mask.width + px];
};

// 讀 manifest、預載所有圖片並建立點擊資料。任何圖片失敗都會列在 error.details。
export const loadFood = async (entry, { fetchJson, loadImage, readImageData }) => {
  let manifest;
  try {
    manifest = await fetchJson(entry.manifestUrl);
  } catch (error) {
    throw createLoadError(`無法讀取「${entry.name}」的素材配置：${entry.manifestUrl}`, [error.message]);
  }

  const definition = buildFoodDefinition(manifest, entry);
  const failures = [];
  const loadOrRecord = async (url, label) => {
    try {
      return await loadImage(url);
    } catch {
      failures.push(`${label} 載入失敗：${url}`);
      return null;
    }
  };

  const [masterImage, ...assetImages] = await Promise.all([
    loadOrRecord(definition.masterUrl, "master.png"),
    ...definition.assets.map((asset) => loadOrRecord(asset.url, asset.src)),
  ]);
  if (failures.length > 0) throw createLoadError(`「${entry.name}」有 ${failures.length} 張圖片載入失敗`, failures);

  const images = new Map(definition.assets.map((asset, index) => [asset.id, assetImages[index]]));
  const masks = new Map([...images].map(([assetId, image]) => [assetId, buildAlphaMask(readImageData(image))]));

  return { definition, masterImage, images, masks };
};

// 瀏覽器用的實作，交給 loadCatalog / loadFood。
export const createBrowserLoaders = () => {
  const fetchJson = async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}：${url}`);
    return response.json();
  };

  const loadImage = async (url) => {
    const image = new Image();
    image.decoding = "async";
    image.src = url;
    await image.decode();
    return image;
  };

  // 用一張共用的離屏畫布讀像素；只在載入時執行一次。
  const scratch = document.createElement("canvas");
  const context = scratch.getContext("2d", { willReadFrequently: true });
  const readImageData = (image) => {
    scratch.width = image.naturalWidth;
    scratch.height = image.naturalHeight;
    context.clearRect(0, 0, scratch.width, scratch.height);
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, scratch.width, scratch.height);
  };

  return { fetchJson, loadImage, readImageData };
};
