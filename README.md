# Unpack Emoji

把 Emoji 食物拆開、重組的網頁小遊戲。拿起草莓、掀開奶油、抽出吸管，再把零件放回去。

純 HTML、JavaScript、Canvas 2D 與原生 CSS，沒有框架，也沒有任何 npm 依賴。

## 需求

- Node.js 20 以上（只用來跑本機預覽、測試與素材匯入，網站本身不需要 Node）

## 本機預覽

```sh
npm run dev
```

開啟 http://localhost:5173。不能直接雙擊 `index.html`，因為瀏覽器不允許在 `file://` 下載入 ES Modules 和讀取 JSON。

## 測試

```sh
npm test
```

## 匯入新食物素材

```sh
npm run import -- "<素材包資料夾，或包含多個素材包的資料夾>"
```

腳本會找出含有 `manifest.json` 的資料夾，檢查圖片和配置，只把 `manifest.json`、`master.png` 與 manifest 用到的 PNG 複製到 `assets/emoji-source/<id>/`，並更新 `assets/emoji-source/catalog.json`。內容沒有改變的素材包會跳過。

## 檢查畫面

```sh
npm run check:render -- "<素材包 output 資料夾>"
```

用本機 Google Chrome（無畫面模式）在手機與桌機尺寸打開頁面並截圖，再把每份食物的畫面和素材包的 `validation/reassembled.png` 比對。

## 部署

部署到 Vercel，當成靜態網站，不需要設定建置指令。

## 專案結構

```text
index.html
styles/               原生 CSS
src/                  遊戲程式（ES Modules）
data/game.json        遊戲規則：群組、放回位置、材質
assets/emoji-source/  食物素材與 catalog.json
scripts/              本機預覽伺服器、素材匯入
tests/                node --test
```
