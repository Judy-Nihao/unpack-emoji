import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createSound, SOUND_MUTED_KEY } from "../src/sound.js";

// 假的 Web Audio：記錄實際播出的聲音（start 被呼叫幾次、用哪個 buffer），以及送到喇叭前經過的音量。
const fakeAudio = () => {
  const played = [];
  const volumes = [];
  const context = {
    state: "suspended",
    destination: {},
    resume: async () => {
      context.state = "running";
    },
    decodeAudioData: async (bytes) => ({ decodedFrom: bytes }),
    createGain: () => {
      const gain = { gain: { value: 1 }, output: null, connect: (node) => (gain.output = node) };
      return gain;
    },
    createBufferSource: () => {
      const source = {
        buffer: null,
        output: null,
        connect: (node) => (source.output = node),
        start: () => {
          played.push(source.buffer);
          // 沿著連線走到喇叭，把途中每個音量節點相乘，得到實際聽到的音量。
          let volume = 1;
          let node = source.output;
          while (node && node !== context.destination) {
            volume *= node.gain?.value ?? 1;
            node = node.output;
          }
          volumes.push(node === context.destination ? volume : null);
        },
      };
      return source;
    },
  };
  return { context, played, volumes, createContext: () => context };
};

const memoryStorage = (initial = {}) => {
  const data = new Map(Object.entries(initial));
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
};

const setup = ({ storage = memoryStorage(), fetchBytes = async (url) => `bytes:${url}` } = {}) => {
  const audio = fakeAudio();
  const sound = createSound({
    sounds: { drop: "drop.wav" },
    storage,
    createContext: audio.createContext,
    fetchBytes,
  });
  return { sound, storage, ...audio };
};

describe("音效", () => {
  test("沒有設定時預設開啟，放下會播出 drop 音效", async () => {
    const { sound, played } = setup();
    assert.equal(sound.isMuted(), false);
    await sound.play("drop");
    assert.deepEqual(played, [{ decodedFrom: "bytes:drop.wav" }]);
  });

  test("播放音量是原始音檔的 30%", async () => {
    const { sound, volumes } = setup();
    await sound.play("drop");
    await sound.play("drop");
    assert.deepEqual(volumes, [0.3, 0.3]);
  });

  test("靜音時不播放，也不下載音檔", async () => {
    let fetched = 0;
    const { sound, played } = setup({ fetchBytes: async () => (fetched += 1) });
    sound.setMuted(true);
    await sound.play("drop");
    assert.deepEqual(played, []);
    assert.equal(fetched, 0);
  });

  test("關掉的設定重新整理後還在", async () => {
    const storage = memoryStorage();
    setup({ storage }).sound.setMuted(true);
    const { sound, played } = setup({ storage });
    assert.equal(sound.isMuted(), true);
    await sound.play("drop");
    assert.deepEqual(played, []);
  });

  test("再打開後恢復播放", async () => {
    const { sound, played } = setup({ storage: memoryStorage({ [SOUND_MUTED_KEY]: "1" }) });
    sound.setMuted(false);
    await sound.play("drop");
    assert.equal(played.length, 1);
  });

  test("連續放下只下載一次音檔，每次都有聲音", async () => {
    let fetched = 0;
    const { sound, played } = setup({ fetchBytes: async (url) => ((fetched += 1), url) });
    await Promise.all([sound.play("drop"), sound.play("drop"), sound.play("drop")]);
    assert.equal(fetched, 1);
    assert.equal(played.length, 3);
  });

  test("音檔載入失敗或無法儲存設定時不影響操作", async () => {
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    const { sound, played } = setup({ storage: broken, fetchBytes: async () => { throw new Error("404"); } });
    assert.equal(sound.isMuted(), false);
    await assert.doesNotReject(sound.play("drop"));
    assert.deepEqual(played, []);
    assert.doesNotThrow(() => sound.setMuted(true));
    assert.equal(sound.isMuted(), true);
  });

  test("沒有定義的音效名稱不播放", async () => {
    const { sound, played } = setup();
    await sound.play("missing");
    assert.deepEqual(played, []);
  });
});
