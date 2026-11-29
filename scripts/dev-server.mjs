// 本機預覽用的零依賴靜態伺服器：npm run dev
// ES Modules 與 fetch JSON 不能在 file:// 下運作，所以需要經過 HTTP。

import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.PORT) || 5173;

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

// 把網址轉成專案內的檔案路徑；跳出專案根目錄時回傳 null。
const resolveRequestPath = (rootDir, url) => {
  const pathname = decodeURIComponent(new URL(url, "http://localhost").pathname);
  const target = path.resolve(rootDir, `.${pathname}`);
  if (target !== rootDir && !target.startsWith(`${rootDir}${path.sep}`)) return null;
  return existsSync(target) && statSync(target).isDirectory() ? path.join(target, "index.html") : target;
};

const server = createServer((req, res) => {
  const filePath = resolveRequestPath(root, req.url ?? "/");
  if (!filePath || !existsSync(filePath)) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("404 Not Found");
    return;
  }
  res.writeHead(200, {
    "content-type": MIME_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
    "cache-control": "no-store",
  });
  createReadStream(filePath).pipe(res);
});

server.listen(port, () => console.log(`Unpack Emoji 預覽：http://localhost:${port}`));
