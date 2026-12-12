/* 手机顶部向左转成横屏，因此从横屏逻辑盘到竖屏显示顺时针转 90°。存档和重排保持横屏坐标。 */
(function (root) {
  'use strict';
  const L = root.LLK;

  function layout(cols, rows, portrait) {
    const width = portrait ? rows : cols;
    const height = portrait ? cols : rows;
    function project(x, y) {
      return portrait ? [rows - 1 - y, x] : [x, y];
    }
    function point(i) {
      return project(i % cols, Math.floor(i / cols));
    }
    function cell(x, y) {
      if (x < 0 || x >= width || y < 0 || y >= height) return -1;
      return portrait ? (rows - 1 - x) * cols + y : y * cols + x;
    }
    function path(points, w, h, gutter) {
      const scale = (n, count, length) => n === 0 ? -gutter :
        n === count + 1 ? length + gutter : (n - 0.5) * length / count;
      return points.map(p => {
        // 连线坐标从 1 起算，连同外圈一起按牌格的映射旋转。
        const [x,y] = project(p.x - 1, p.y - 1);
        return [scale(x + 1, width, w), scale(y + 1, height, h)];
      });
    }
    const names = ['不变化', '向下', '向左', '上下分离', '左右分离', '上下集中',
      '左右集中', '上左下右', '左下右上', '向外扩散', '向内集中'];
    const rotated = ['不变化', '向左', '向上', '左右分离', '上下分离', '左右集中',
      '上下集中', '左下右上', '上左下右', '向外扩散', '向内集中'];
    return {width, height, point, cell, path, names: portrait ? rotated : names};
  }

  // 同时移动的牌不能互相覆盖。第 10、11 关先走横轴，再走纵轴。
  function destinations(cols, moves) {
    const across = [], down = [];
    moves.forEach(m => {
      const axis = m.from % cols === m.to % cols ? down : across;
      axis[m.from] = m.to;
    });
    return i => {
      const x = across[i] === undefined ? i : across[i];
      return down[x] === undefined ? x : down[x];
    };
  }

  function swap(a, i, j) {
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }

  // 所有活牌参与 Fisher–Yates，保留空位。
  function shuffled(grid, cols, rows, random) {
    const live = [];
    grid.forEach((v, i) => { if (v) live.push(i); });
    const order = live.slice(), next = new Int8Array(grid.length);
    if (!live.length) return next;
    function fill() {
      live.forEach((at, i) => { next[at] = grid[order[i]]; });
    }
    for (let n = 0; n < 24; n++) {
      for (let j = order.length - 1; j > 0; j--) swap(order, j, Math.floor(random() * (j + 1)));
      fill();
      if (L.firstPair(next, cols, rows) && live.some(i => L.kindOf(grid[i]) !== L.kindOf(next[i]))) return next;
    }
    // 有界兜底。行优先的前两张之间总可以从上方绕，或沿同行直连。
    const partner = order.findIndex((i, j) => j > 0 && L.kindOf(grid[i]) === L.kindOf(grid[order[0]]));
    if (partner < 0) throw Error('牌组缺少配对');
    swap(order, 1, partner);
    fill();
    return next;
  }

  root.TouchBoard = {layout, destinations, shuffled};
})(window);
