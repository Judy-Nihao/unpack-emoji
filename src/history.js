// 復原用的歷史紀錄：存每次改變前的狀態，超過上限時丟掉最舊的。

export const createHistory = (limit = 50) => {
  const entries = [];

  const push = (entry) => {
    entries.push(entry);
    if (entries.length > limit) entries.shift();
  };

  return {
    push,
    pop: () => entries.pop(),
    clear: () => {
      entries.length = 0;
    },
    size: () => entries.length,
  };
};
