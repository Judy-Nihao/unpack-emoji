// 本機預覽用的零依賴靜態伺服器：npm run dev
// ES Modules 與 fetch JSON 不能在 file:// 下運作，所以需要經過 HTTP。
// 自動重新整理：監看專案檔案，CSS 改動只替換樣式（不重新整理），其他改動重新整理頁面。
// 只在這支伺服器送出的 HTML 裡加上自動重新整理的程式；部署到 Vercel 的 index.html 不受影響。
// 設定 LIVERELOAD=0 可以關閉（檢查腳本會關掉）。

import { createReadStream, existsSync, readFileSync, statSync, watch } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.PORT) || 5173;
const liveReload = process.env.LIVERELOAD !== "0";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

const LIVERELOAD_EVENTS = "/__livereload";
const LIVERELOAD_CLIENT = "/__livereload.js";
// 瀏覽器端：收到 css 事件就替換同名樣式表（加時間參數避開快取），收到 reload 就重新整理。
const CLIENT_SOURCE = `const source = new EventSource("${LIVERELOAD_EVENTS}");
source.addEventListener("css", (event) => {
  const changed = event.data;
  for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
    const url = new URL(link.href);
    if (url.origin !== location.origin || url.pathname !== changed) continue;
    url.searchParams.set("t", Date.now());
    link.href = url.href;
  }
});
source.addEventListener("reload", () => location.reload());
`;
// 不需要觸發重新整理的路徑：本機文件、測試、版本控制、檢查腳本。
const IGNORED = [/^\.git\//, /^node_modules\//, /^docs\//, /^tests\//, /^scripts\//, /\.md$/, /\.DS_Store$/, /\.importing\//];

// 把網址轉成專案內的檔案路徑；跳出專案根目錄時回傳 null。
const resolveRequestPath = (rootDir, url) => {
  const pathname = decodeURIComponent(new URL(url, "http://localhost").pathname);
  const target = path.resolve(rootDir, `.${pathname}`);
  if (target !== rootDir && !target.startsWith(`${rootDir}${path.sep}`)) return null;
  return existsSync(target) && statSync(target).isDirectory() ? path.join(target, "index.html") : target;
};

const clients = new Set();

const broadcast = (event, data = "") => {
  for (const res of clients) res.write(`event: ${event}\ndata: ${data}\n\n`);
};

const server = createServer((req, res) => {
  const pathname = new URL(req.url ?? "/", "http://localhost").pathname;

  if (liveReload && pathname === LIVERELOAD_EVENTS) {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    res.write(": connected\n\n");
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }
  if (liveReload && pathname === LIVERELOAD_CLIENT) {
    res.writeHead(200, { "content-type": MIME_TYPES[".js"], "cache-control": "no-store" });
    res.end(CLIENT_SOURCE);
    return;
  }

  const filePath = resolveRequestPath(root, req.url ?? "/");
  if (!filePath || !existsSync(filePath)) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("404 Not Found");
    return;
  }
  const extension = path.extname(filePath).toLowerCase();
  const headers = { "content-type": MIME_TYPES[extension] ?? "application/octet-stream", "cache-control": "no-store" };

  if (liveReload && extension === ".html") {
    const html = readFileSync(filePath, "utf8").replace("</body>", `  <script type="module" src="${LIVERELOAD_CLIENT}"></script>\n  </body>`);
    res.writeHead(200, headers);
    res.end(html);
    return;
  }
  res.writeHead(200, headers);
  createReadStream(filePath).pipe(res);
});

// 監看檔案；編輯器存檔常連續觸發多次，合併 100ms 內的改動再通知。
if (liveReload) {
  const pending = new Set();
  let timer = null;
  watch(root, { recursive: true }, (_event, filename) => {
    if (!filename) return;
    const relative = filename.split(path.sep).join("/");
    if (IGNORED.some((pattern) => pattern.test(relative))) return;
    pending.add(relative);
    clearTimeout(timer);
    timer = setTimeout(() => {
      const changed = [...pending];
      pending.clear();
      if (changed.every((file) => file.endsWith(".css"))) {
        for (const file of changed) broadcast("css", `/${file}`);
        console.log(`更新樣式：${changed.join("、")}`);
      } else {
        broadcast("reload");
        console.log(`重新整理：${changed.join("、")}`);
      }
    }, 100);
  });
}

server.listen(port, () =>
  console.log(`Unpack Emoji 預覽：http://localhost:${port}${liveReload ? "（存檔後自動更新）" : ""}`),
);
