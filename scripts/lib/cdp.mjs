// 檢查腳本共用：啟動本機預覽伺服器與 headless Chrome，透過 DevTools Protocol 操作頁面。

import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export const VIEWPORTS = {
  mobile: { name: "mobile", width: 390, height: 844, deviceScaleFactor: 3, mobile: true },
  desktop: { name: "desktop", width: 1280, height: 860, deviceScaleFactor: 2, mobile: false },
};

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 啟動伺服器與 Chrome，連上第一個分頁。problems 收集 console 錯誤、例外與失敗的請求。
export const launchBrowser = async ({ profileDir, port = 5199, cdpPort = 9333 }) => {
  const server = spawn("node", [path.join(projectDir, "scripts/dev-server.mjs")], {
    env: { ...process.env, PORT: String(port), LIVERELOAD: "0" },
    stdio: "ignore",
  });
  // --mute-audio：headless Chrome 仍會從喇叭出聲，檢查時拖曳幾十次會一直播放放下音效。
  const chrome = spawn(
    CHROME,
    ["--headless=new", "--mute-audio", `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`, "--no-first-run", "--hide-scrollbars", "about:blank"],
    { stdio: "ignore" },
  );
  const close = async () => {
    chrome.kill();
    server.kill();
    await sleep(300);
    await rm(profileDir, { recursive: true, force: true });
  };

  try {
    let targets;
    for (let i = 0; i < 50 && !targets; i += 1) {
      try {
        targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      } catch {
        await sleep(200);
      }
    }
    if (!targets) throw new Error("無法連上 Chrome DevTools");
    const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
    await new Promise((resolve) => ws.addEventListener("open", resolve));

    const problems = [];
    let nextId = 1;
    const pending = new Map();
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
      const p = msg.params;
      if (msg.method === "Runtime.exceptionThrown")
        problems.push(`exception: ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`);
      if (msg.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(p.type))
        problems.push(`console.${p.type}: ${p.args.map((a) => a.value ?? a.description).join(" ")}`);
      if (msg.method === "Network.loadingFailed") problems.push(`request failed: ${p.errorText}`);
      if (msg.method === "Network.responseReceived" && p.response.status >= 400)
        problems.push(`HTTP ${p.response.status}: ${p.response.url}`);
    });

    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
        ws.send(JSON.stringify({ id, method, params }));
      });
    const evaluate = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    const waitFor = async (expression, label) => {
      for (let i = 0; i < 80; i += 1) {
        if (await evaluate(expression)) return;
        await sleep(100);
      }
      throw new Error(`等待逾時：${label}`);
    };
    const screenshot = async () => Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64");

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Network.enable");
    await send("Network.setCacheDisabled", { cacheDisabled: true });

    return {
      url: `http://localhost:${port}/`,
      problems,
      send,
      evaluate,
      waitFor,
      screenshot,
      close: async () => {
        ws.close();
        await close();
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
};
