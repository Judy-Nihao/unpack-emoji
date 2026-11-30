// 音效：用 Web Audio 播放短音效，可以關閉，設定記在 localStorage。
// 互動不依賴音效：音檔載入失敗、瀏覽器不支援或設定存不了，都只是沒有聲音。
// 音效來源：snd.dev 的 SND01 "sine"（Yasuhiro Tsuchiya 設計），致謝寫在 README 與食物面板底部。

export const SOUND_MUTED_KEY = "unpack-emoji:sound-muted:v1";

/** 音效名稱 → 音檔網址。換音效只要換 assets/sounds/ 的檔案或改這裡。 */
export const SOUNDS = {
  drop: new URL("../assets/sounds/drop-sound.wav", import.meta.url).href,
};

/** 播放音量（原始音檔 = 1）。使用者 2026-11-30 覺得原音太大聲，先調成 50%，再調成 30%。 */
export const VOLUME = 0.3;

/**
 * @param {{
 *   sounds?: Record<string, string>,
 *   storage?: Pick<Storage, "getItem" | "setItem">,
 *   createContext?: () => AudioContext,
 *   fetchBytes?: (url: string) => Promise<ArrayBuffer>,
 * }} [options]
 */
export const createSound = ({
  sounds = SOUNDS,
  storage = globalThis.localStorage,
  createContext = () => new AudioContext(),
  fetchBytes = async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    return response.arrayBuffer();
  },
} = {}) => {
  const readMuted = () => {
    try {
      return storage?.getItem(SOUND_MUTED_KEY) === "1";
    } catch {
      return false;
    }
  };

  let muted = readMuted();
  let context = null;
  let output = null;
  // 每個音效只下載、解碼一次；失敗的會移除，下次放下再試。
  const buffers = new Map();

  // AudioContext 在第一次播放（使用者放下零件）時才建立，瀏覽器的自動播放限制才不會擋。
  // 所有音效都先經過同一個音量節點再送到喇叭。
  const getContext = () => {
    if (!context) {
      context = createContext();
      output = context.createGain();
      output.gain.value = VOLUME;
      output.connect(context.destination);
    }
    return context;
  };

  const loadBuffer = (name) => {
    if (!buffers.has(name)) {
      const pending = fetchBytes(sounds[name]).then((bytes) => getContext().decodeAudioData(bytes));
      pending.catch(() => buffers.delete(name));
      buffers.set(name, pending);
    }
    return buffers.get(name);
  };

  const play = async (name) => {
    if (muted || !sounds[name]) return;
    try {
      const audio = getContext();
      if (audio.state === "suspended") await audio.resume();
      const buffer = await loadBuffer(name);
      if (muted) return;
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(output);
      source.start();
    } catch {
      // 沒有聲音不影響操作。
    }
  };

  const setMuted = (value) => {
    muted = Boolean(value);
    try {
      storage?.setItem(SOUND_MUTED_KEY, muted ? "1" : "0");
    } catch {
      // 存不了只是下次重新整理會回到預設（開啟）。
    }
  };

  return { play, setMuted, isMuted: () => muted };
};
