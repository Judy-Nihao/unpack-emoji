// 各材質的手感參數。data/game.json 的 foods.<id>.materials 指定每個零件用哪一種。
// 彈簧參數：stiffness（越大越快）、damping（越大越不晃）。單位：秒、食物座標的像素、度。
// 數值用 tests/motion.test.js 驗證：放大不超過 1.08、傾斜不超過 ±8°、放下後 350ms 內停穩。

export const MATERIALS = {
  // 預設：沒有指定材質的零件。
  default: {
    follow: { stiffness: 2600, damping: 88 }, // 位置追指標：輕微跟隨，沒有明顯延遲
    pickupScale: 1.06,
    scaleSpring: { stiffness: 1100, damping: 36 }, // 拿起時放大、放下時回彈
    maxTilt: 7,
    tiltPerSpeed: 0.009, // 每 1 px/s 的水平速度傾斜幾度
    tiltSpring: { stiffness: 600, damping: 36 },
    squash: null, // 不擠壓
    liftSpring: { stiffness: 900, damping: 60 }, // 陰影浮起與落下
  },

  // 奶油：輕、軟，拿起時彈一下，放下時被壓扁再回彈。
  cream: {
    follow: { stiffness: 2400, damping: 84 },
    pickupScale: 1.065,
    scaleSpring: { stiffness: 1000, damping: 32 },
    maxTilt: 8,
    tiltPerSpeed: 0.011,
    tiltSpring: { stiffness: 560, damping: 32 },
    squash: {
      stretchPerSpeed: 0.00005, // 拖曳時沿移動方向拉長
      maxStretch: 0.07,
      pickupKick: 0.9, // 拿起時往上拉長的初速
      dropKick: -2.2, // 放下時壓扁的初速
      spring: { stiffness: 1000, damping: 30 },
    },
    liftSpring: { stiffness: 900, damping: 60 },
  },

  // 海綿蛋糕：軟但比較重，跟隨稍慢、傾斜較小、回彈較沉。
  sponge: {
    follow: { stiffness: 1900, damping: 80 },
    pickupScale: 1.055,
    scaleSpring: { stiffness: 1000, damping: 38 },
    maxTilt: 6,
    tiltPerSpeed: 0.007,
    tiltSpring: { stiffness: 520, damping: 36 },
    squash: {
      stretchPerSpeed: 0.00003,
      maxStretch: 0.045,
      pickupKick: 0.6,
      dropKick: -1.6,
      spring: { stiffness: 950, damping: 34 },
    },
    liftSpring: { stiffness: 800, damping: 56 },
  },

  // 草莓：小而結實，跟得快、彈得俐落，不擠壓。
  strawberry: {
    follow: { stiffness: 3200, damping: 100 },
    pickupScale: 1.07,
    scaleSpring: { stiffness: 1300, damping: 38 },
    maxTilt: 8,
    tiltPerSpeed: 0.012,
    tiltSpring: { stiffness: 700, damping: 40 },
    squash: null,
    liftSpring: { stiffness: 1000, damping: 63 },
  },
};

// 「重設」「拆開」「復原」時零件移過去的彈簧：比拖曳柔和，看得出飛過去。
export const LAYOUT_SPRING = { stiffness: 260, damping: 28 };

export const materialParams = (name) => MATERIALS[name] ?? MATERIALS.default;
