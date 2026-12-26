/*
 * 훈련 코스 정의 (단위: m, y축이 위쪽)
 * 물리(sim.js)와 화면(view.js)이 같은 목록을 읽으므로, 여기만 고치면 양쪽에 함께 반영된다.
 *
 *   A 구간: z =   0, x  0 → 64   방지턱, 엇갈린 턱, 연석, 옆경사
 *   B 구간: z = -16, x 64 →  0   언덕, 자갈밭, 잔해
 *   C 구간: z = -32, x  0 → 64   계단, 콘 슬라럼, 젖은 노면, 병원
 */
(function (root) {
  'use strict';

  const LANE = { A: 0, B: -16, C: -32 };
  const parts = [];

  // 고정·동적 상자
  const box = (o) => parts.push({ kind: 'box', rot: 0, mu: 0.9, ...o });
  // 볼록 다면체
  const hull = (o) => parts.push({ kind: 'hull', mu: 0.9, ...o });

  // 단면이 사다리꼴인 방지턱. x는 중심, w는 바닥 폭
  function bump(x, z, halfZ, h, w) {
    const a = w / 2, b = w * 0.16, p = [];
    for (const s of [-1, 1]) {
      p.push([x - a, 0, z + s * halfZ], [x + a, 0, z + s * halfZ]);
      p.push([x - b, h, z + s * halfZ], [x + b, h, z + s * halfZ]);
    }
    hull({ pts: p, mat: 'bump' });
  }

  box({ size: [200, 1, 140], pos: [30, -0.5, -16], mat: 'ground', hidden: true });

  // ---- A 구간 ----
  bump(9, LANE.A, 2.4, 0.08, 0.6);
  bump(13, LANE.A, 2.4, 0.08, 0.6);
  for (let i = 0; i < 6; i++) bump(19 + i * 1.5, LANE.A + (i % 2 ? 0.95 : -0.95), 0.9, 0.11, 0.6);
  box({ size: [8, 0.15, 5], pos: [36, 0.075, LANE.A], mat: 'curb' });
  // 옆으로 기운 노면(약 8도)
  {
    const z0 = LANE.A - 2.5, z1 = LANE.A + 2.5, h = 0.7;
    hull({
      mat: 'asphalt',
      pts: [[45, 0, z0], [45, 0, z1], [59, 0, z0], [59, 0, z1], [49, h, z1], [55, h, z1], [49, 0.01, z0], [55, 0.01, z0]],
    });
  }

  // ---- B 구간 ----
  {
    const z0 = LANE.B - 2.6, z1 = LANE.B + 2.6, h = 2.1, p = [];
    for (const z of [z0, z1]) p.push([60, 0, z], [50, h, z], [45, h, z], [35, 0, z]);
    hull({ pts: p, mat: 'asphalt', tag: 'hill' });
  }
  // 자갈밭: 높이장
  {
    const nx = 96, nz = 40, sx = 15, sz = 6, cx = 23, cz = LANE.B;
    const heights = new Float32Array((nx + 1) * (nz + 1));
    const hash = (i, j) => { const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453; return s - Math.floor(s); };
    const smooth = (t) => t * t * (3 - 2 * t);
    const noise = (x, y) => {
      const i = Math.floor(x), j = Math.floor(y), u = smooth(x - i), v = smooth(y - j);
      return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v;
    };
    for (let j = 0; j <= nx; j++) for (let i = 0; i <= nz; i++) {
      const x = (j / nx) * sx, z = (i / nz) * sz;
      const edge = Math.min(1, x / 1.2, (sx - x) / 1.2, z / 0.5, (sz - z) / 0.5);
      const h = 0.15 * noise(x * 1.1, z * 1.1) + 0.07 * noise(x * 3.1 + 9, z * 3.1);
      heights[i + j * (nz + 1)] = 0.004 + Math.max(0, edge) * h; // Rapier는 열 우선 순서
    }
    parts.push({ kind: 'field', nx, nz, size: [sx, 1, sz], pos: [cx, 0, cz], heights, mat: 'gravel', mu: 0.85 });
  }
  // 움직이는 잔해
  {
    let s = 7;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 16; i++) {
      const brick = i % 3 !== 0;
      box({
        size: brick ? [0.2, 0.06, 0.1] : [0.9 + rnd() * 0.5, 0.035, 0.14],
        pos: [5 + rnd() * 8, 0.08 + (i % 4) * 0.05, LANE.B + (rnd() - 0.5) * 3.2],
        rot: rnd() * 6.28, mat: brick ? 'brick' : 'wood', dynamic: brick ? 1.9 : 2.6, mu: 0.7,
      });
    }
  }

  // ---- C 구간 ----
  const STAIR = { x: 6, n: 6, rise: 0.15, tread: 0.38, top: 4 };
  {
    const H = STAIR.n * STAIR.rise, end = STAIR.x + STAIR.n * STAIR.tread + STAIR.top;
    for (let i = 0; i < STAIR.n; i++) {
      const x0 = STAIR.x + i * STAIR.tread, y = (i + 1) * STAIR.rise;
      const x1 = i === STAIR.n - 1 ? end : x0 + STAIR.tread;
      box({ size: [x1 - x0, y, 4], pos: [(x0 + x1) / 2, y / 2, LANE.C], mat: 'stair' });
    }
    const p = [];
    for (const z of [LANE.C - 2, LANE.C + 2]) p.push([end, 0, z], [end, H, z], [end + 6.4, 0, z]);
    hull({ pts: p, mat: 'asphalt' });
  }
  const cones = [];
  for (let i = 0; i < 5; i++) {
    const c = { x: 25 + i * 4, z: LANE.C };
    cones.push(c);
    parts.push({ kind: 'cone', r: 0.17, h: 0.5, pos: [c.x, 0.27, c.z], mat: 'cone', dynamic: 1.6, mu: 0.8 });
  }
  // 무너진 슬래브: 아래 높이 78 cm. 저상 자세로만 지난다
  const GATE = { x: 57.5, len: 2.6, clear: 0.78 };
  box({ size: [GATE.len, 0.28, 4.4], pos: [GATE.x, GATE.clear + 0.14, LANE.C], mat: 'slab' });
  for (const s of [-1, 1]) box({ size: [GATE.len, GATE.clear, 0.6], pos: [GATE.x, GATE.clear / 2, LANE.C + s * 1.9], mat: 'slab' });
  box({ size: [7, 0.01, 5], pos: [48.5, 0.005, LANE.C], mat: 'wet', mu: 0.28 });

  // 구급차: 뒷문이 +x를 본다. edge는 환자실 바닥 끝의 x, deck은 바닥 높이, end는 다 실렸을 때 로봇 원점
  const amb = { z: 0, edge: -2.6, deck: 0.68, end: -4.1, front: -5.32 };
  {
    const a = amb, L = a.edge - a.front, cx = (a.edge + a.front) / 2;
    box({ size: [L, 0.12, 1.6], pos: [cx, a.deck - 0.06, a.z], mat: 'amb', hidden: true, mu: 0.8 });
    box({ size: [L - 0.15, 0.3, 1.7], pos: [cx - 0.08, a.deck - 0.27, a.z], mat: 'amb', hidden: true });
    // 바닥 끝의 경사판: 보조 바퀴가 걸리지 않고 올라탄다
    const lip = [];
    for (const z of [-0.8, 0.8]) lip.push([a.edge, a.deck, a.z + z], [a.edge + 0.05, a.deck - 0.015, a.z + z], [a.edge, a.deck - 0.1, a.z + z], [a.edge + 0.05, a.deck - 0.05, a.z + z]);
    hull({ pts: lip, mat: 'amb', hidden: true, mu: 0.8 });
    for (const s of [-1, 1]) box({ size: [L, 1.6, 0.06], pos: [cx, a.deck + 0.8, a.z + s * 0.83], mat: 'amb', hidden: true });
    box({ size: [0.06, 1.6, 1.7], pos: [a.front - 0.03, a.deck + 0.8, a.z], mat: 'amb', hidden: true });
    box({ size: [2.5, 1.5, 1.8], pos: [a.front - 1.3, 1, a.z], mat: 'amb', hidden: true });
  }
  // 승강기: 안쪽 폭 1.6 m, 깊이 1.7 m. 들것 자세로는 문이 닫히지 않는다
  const lift = { x: 23, z: 5.6, w: 1.6, d: 1.7, h: 2.3 };
  {
    const { x, z, w, d, h } = lift, t = 0.08;
    for (const s of [-1, 1]) box({ size: [t, h, d], pos: [x + s * (w + t) / 2, h / 2, z + d / 2], mat: 'lift' });
    box({ size: [w + 2 * t, h, t], pos: [x, h / 2, z + d + t / 2], mat: 'lift' });
  }
  const liftPath = [[23, 3.6, 0.6, 'chair'], [23, lift.z + 0.78, 0.4, 'chair']];

  // 자율주행 경유점 [x, z, 최고속도 m/s, 자세]. 속도와 자세는 그 점으로 향하는 동안 적용된다.
  const path = [
    [6, 0, 2.2], [15, 0, 1.6], [29, 0, 1.3], [31, 0, 1.0], [41, 0, 0.9], [44, 0, 1.4], [60, 0, 1.6],
    [66, 0, 1.8], [70, -4, 1.4], [70, -12, 1.4], [66, -16, 1.4], [61, -16, 1.4],
    [34, -16, 1.5], [31, -16, 1.6], [15, -16, 1.2], [4, -16, 1.2],
    [-1, -16, 1.4], [-5, -20, 1.4], [-5, -28, 1.4], [-1, -32, 1.3], [5, -32, 1.0],
    [9.4, -32, 0.55], [12, -32, 1.0], [20, -32, 1.4], [22, -32, 1.6],
    [25, -33.5, 1.5], [29, -30.5, 1.4], [33, -33.5, 1.4], [37, -30.5, 1.4], [41, -33.5, 1.4],
    [45, -32, 1.5], [54.2, -32, 1.3], [60.8, -32, 0.6, 'low'], [64, -32, 1.4],
  ];

  // 구간 바로가기: heading은 y축 회전(라디안), next는 자율주행이 이어서 향할 경유점
  const stations = [
    { id: 'start', name: '구급차', x: 0, z: 0, yaw: 0, next: 0, loaded: true },
    { id: 'lift', name: '승강기', x: 23, z: 2.4, yaw: -Math.PI / 2, next: 0, form: 'chair', path: liftPath },
    { id: 'bumps', name: '엇갈린 턱', x: 16, z: 0, yaw: 0, next: 2 },
    { id: 'curb', name: '연석', x: 29.5, z: 0, yaw: 0, next: 4 },
    { id: 'side', name: '옆경사', x: 42.5, z: 0, yaw: 0, next: 6 },
    { id: 'hill', name: '언덕', x: 62.5, z: -16, yaw: Math.PI, next: 12 },
    { id: 'gravel', name: '자갈밭', x: 32.5, z: -16, yaw: Math.PI, next: 14 },
    { id: 'stairs', name: '계단', x: 3, z: -32, yaw: 0, next: 21 },
    { id: 'slalom', name: '슬라럼', x: 21.5, z: -32, yaw: 0, next: 25 },
    { id: 'gate', name: '낮은 틈', x: 52.5, z: -32, yaw: 0, next: 31 },
  ];

  // 화면에 현재 구간 이름을 띄우기 위한 영역
  const zones = [
    ['A', 7.5, 14.5, '방지턱 8 cm'], ['A', 17.5, 28, '엇갈린 턱 11 cm'], ['A', 31, 41, '연석 15 cm'], ['A', 44, 60, '옆경사 8도'],
    ['B', 34, 61, '언덕 12도'], ['B', 15, 31, '자갈밭'], ['B', 3, 14, '잔해'],
    ['C', 5, 12.5, '계단 15 cm, 6단'], ['C', 12.5, 19.5, '내리막 8도'], ['C', 23, 43, '콘 슬라럼'], ['C', 45, 52, '젖은 노면'], ['C', 54, 61, '무너진 슬래브 아래 78 cm'],
  ].map(([l, x0, x1, name]) => ({ z: LANE[l], x0, x1, name }));

  root.COURSE = { LANE, STAIR, parts, path, stations, zones, cones, amb, lift, liftPath, GATE, finish: { x: 63, z: LANE.C } };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.COURSE;
})(typeof globalThis !== 'undefined' ? globalThis : this);
