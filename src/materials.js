// 各材質的手感參數。data/game.json 的 foods.<id>.materials 指定每個零件用哪一種。
// 按住時零件完全貼著指標、不搖晃（使用者決定，見 docs/PRODUCT_LOG.md）；手感集中在拿起與放下的瞬間。
// 彈簧參數：stiffness（越大越快）、damping（越大越不晃）。
// 數值用 tests/motion.test.js 驗證：拿起放大 1.05～1.08 倍、200ms 內穩住、放下後 350ms 內停穩。

export const MATERIALS = {
  // 預設：沒有指定材質的零件。
  default: {
    pickupScale: 1.06,
    pickupSpring: { stiffness: 1400, damping: 50 }, // 拿起：彈一下就穩住
    dropSpring: { stiffness: 1100, damping: 36 }, // 放下：回彈
    squash: null, // 放下時不壓扁
    liftSpring: { stiffness: 900, damping: 60 }, // 陰影浮起與落下
  },

  // 奶油：輕、軟，放下時被壓扁再回彈。
  cream: {
    pickupScale: 1.065,
    pickupSpring: { stiffness: 1300, damping: 46 },
    dropSpring: { stiffness: 1000, damping: 32 },
    squash: { dropKick: -2.2, spring: { stiffness: 1000, damping: 30 } },
    liftSpring: { stiffness: 900, damping: 60 },
  },

  // 海綿蛋糕：軟但比較重，放大較少、回彈較沉。
  sponge: {
    pickupScale: 1.055,
    pickupSpring: { stiffness: 1200, damping: 46 },
    dropSpring: { stiffness: 1000, damping: 38 },
    squash: { dropKick: -1.6, spring: { stiffness: 950, damping: 34 } },
    liftSpring: { stiffness: 800, damping: 56 },
  },

  // 草莓：小而結實，彈得俐落，不變形。
  strawberry: {
    pickupScale: 1.07,
    pickupSpring: { stiffness: 1600, damping: 52 },
    dropSpring: { stiffness: 1300, damping: 38 },
    squash: null,
    liftSpring: { stiffness: 1000, damping: 63 },
  },
};

// 「組回原樣」「拆開」「復原」時零件移過去的彈簧：柔和，看得出飛過去。
export const LAYOUT_SPRING = { stiffness: 260, damping: 28 };

export const materialParams = (name) => MATERIALS[name] ?? MATERIALS.default;
