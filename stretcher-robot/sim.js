/*
 * 들것 이송 로봇 물리 시뮬레이션 (화면 코드 없음, 브라우저와 Node 양쪽에서 동작)
 *
 * 좌표: +x 전방, +y 위, +z 오른쪽. 단위는 m, kg, s, N.
 *
 * 로봇은 관절로 이어진 강체들이고, 매 스텝(240 Hz) 다음 순서로 관절 토크를 계산한다.
 *   1) 차체를 띄우고 수평으로 유지하는 데 필요한 힘과 모멘트를 구한다.
 *   2) 그 힘을 네 바퀴의 수직 지지력으로 나눈다.
 *   3) 자코비안 전치(축 · (팔 × 힘))로 각 관절 토크를 만든다.
 * 차체 위치를 직접 옮기는 코드는 없다. 움직임은 모두 관절 토크와 바퀴 마찰에서 나온다.
 */
(function (root) {
  'use strict';

  const DT = 1 / 240;
  const G = 9.81;

  // ---------- 작은 벡터 도구 ----------
  const V = (x, y, z) => ({ x, y, z });
  const add = (a, b) => V(a.x + b.x, a.y + b.y, a.z + b.z);
  const sub = (a, b) => V(a.x - b.x, a.y - b.y, a.z - b.z);
  const mul = (a, s) => V(a.x * s, a.y * s, a.z * s);
  const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
  const cross = (a, b) => V(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
  const len = (a) => Math.sqrt(dot(a, a));
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  function rotate(q, v) {
    const tx = 2 * (q.y * v.z - q.z * v.y), ty = 2 * (q.z * v.x - q.x * v.z), tz = 2 * (q.x * v.y - q.y * v.x);
    return V(v.x + q.w * tx + q.y * tz - q.z * ty, v.y + q.w * ty + q.z * tx - q.x * tz, v.z + q.w * tz + q.x * ty - q.y * tx);
  }
  const qmul = (a, b) => ({
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  });
  const qaxis = (ax, a) => { const s = Math.sin(a / 2); return { x: ax.x * s, y: ax.y * s, z: ax.z * s, w: Math.cos(a / 2) }; };
  const X = V(1, 0, 0), Y = V(0, 1, 0), Z = V(0, 0, 1);

  // ---------- 로봇 제원 ----------
  // 다리는 모두 가운데 마디에 달려 있어 앞뒤 마디가 자유롭게 접힌다. 바퀴는 종아리 끝 바깥쪽에 바로 달리고, 다리와 바퀴가 모두 매트리스 폭 안에 든다.
  const ROBOTS = {
    unitree: { // 유니트리 B2-W 형식을 키운 구성
      name: '유니트리형', L1: 0.45, L2: 0.4, wheelR: 0.16, wheelW: 0.085,
      mass: { base: 66, back: 13, foot: 8, thigh: 8, calf: 3.5, knuckle: 1.2, steer: 1.2, wheel: 5 },
      tauWheel: 260, tauLeg: 900, height: 0.5,
    },
    atlas: { // 아틀라스의 회전 관절 다리를 네 개 단 구성
      name: '아틀라스형', L1: 0.45, L2: 0.4, wheelR: 0.16, wheelW: 0.085,
      mass: { base: 72, back: 13, foot: 8, thigh: 9, calf: 4, knuckle: 1.3, steer: 1.3, wheel: 5 },
      tauWheel: 280, tauLeg: 1000, height: 0.5,
    },
  };
  const LEGS = ['앞왼쪽', '앞오른쪽', '뒤왼쪽', '뒤오른쪽'];
  const HIP = { front: 0.42, rear: -0.34, z: 0.16 };
  const TRACK = 0.255; // 차체 가운데에서 바퀴 가운데까지. 바퀴 바깥 면이 들것 프레임(반폭 0.307) 안에 든다
  const STEER = 0.38;  // 바퀴가 꺾이는 한계(약 22도). 더 꺾으면 종아리에 닿는다
  const DECK = 0.2; // 차체 원점(고관절 높이)에서 매트리스 윗면까지
  // 세 마디를 잇는 두 관절. 매트리스 높이의 옆면에 있어 환자의 허리와 무릎이 접히는 자리와 맞는다
  const PIVOT = { back: [-0.22, DECK + 0.07], foot: [0.46, DECK + 0.05] };
  const KNEE_X = [0.46, DECK + 0.07], WAIST = [-0.22, DECK + 0.09];
  const RAD = Math.PI / 180;

  // 자세. H는 바퀴 축에서 고관절까지 높이, half는 앞뒤 바퀴 간격의 절반, cx는 그 중심
  const FORMS = {
    bed: { name: '들것', half: 0.58, cx: 0, back: 0, foot: 0, vmax: 9 },
    chair: { name: '의자', H: 0.2, rough: 0.42, half: 0.42, cx: -0.115, stride: [0.475, -0.13], back: 70 * RAD, foot: 72 * RAD, vmax: 1.5 },
    low: { name: '저상', H: 0.05, half: 0.4, cx: -0.02, back: 0, foot: 0, vmax: 0.7 },
  };

  // 환자 분절: 매트리스 위에 다리를 앞으로 두고 눕는다. frac은 체중 비율, on은 분절이 놓이는 마디
  const BODY = [
    { id: 'pelvis', on: 'base', frac: 0.18, half: [0.14, 0.09, 0.16], at: [-0.08, 0.09, 0], strap: 1 },
    { id: 'chest', on: 'back', frac: 0.32, half: [0.2, 0.1, 0.17], at: [-0.42, 0.1, 0], strap: 1, to: 'pelvis', joint: [-0.22, 0.09, 0], lim: [-1.45, 0.3] },
    { id: 'head', on: 'back', frac: 0.08, ball: 0.1, at: [-0.77, 0.11, 0], strap: 0.5, to: 'chest', joint: [-0.64, 0.1, 0], lim: [-0.2, 0.35] },
    { id: 'thighL', on: 'base', frac: 0.1, cap: [0.16, 0.07], at: [0.26, 0.075, -0.095], to: 'pelvis', joint: [0.04, 0.08, -0.095], lim: [-0.1, 0.6] },
    { id: 'thighR', on: 'base', frac: 0.1, cap: [0.16, 0.07], at: [0.26, 0.075, 0.095], to: 'pelvis', joint: [0.04, 0.08, 0.095], lim: [-0.1, 0.6] },
    { id: 'shinL', on: 'foot', frac: 0.06, cap: [0.16, 0.05], at: [0.67, 0.06, -0.095], strap: 0.5, to: 'thighL', joint: [0.46, 0.07, -0.095], lim: [-1.6, 0.1] },
    { id: 'shinR', on: 'foot', frac: 0.06, cap: [0.16, 0.05], at: [0.67, 0.06, 0.095], strap: 0.5, to: 'thighR', joint: [0.46, 0.07, 0.095], lim: [-1.6, 0.1] },
    { id: 'armL', on: 'back', frac: 0.05, cap: [0.24, 0.042], at: [-0.28, 0.06, -0.225], strap: 0.3, to: 'chest', joint: [-0.55, 0.08, -0.215], lim: [-0.1, 0.9] },
    { id: 'armR', on: 'back', frac: 0.05, cap: [0.24, 0.042], at: [-0.28, 0.06, 0.225], strap: 0.3, to: 'chest', joint: [-0.55, 0.08, 0.215], lim: [-0.1, 0.9] },
  ];
  // 마디가 접힌 각도에 맞춘 분절의 자리(차체 좌표)
  function bodyPlace(s, back, foot) {
    const p = V(s.at[0], DECK + s.at[1], s.at[2]);
    if (s.on === 'base') return { p, a: 0 };
    const [cx, cy] = s.on === 'back' ? WAIST : KNEE_X, a = s.on === 'back' ? -back : -foot;
    const c = V(cx, cy, 0);
    const turn = (v) => add(c, rotate(qaxis(Z, a), sub(v, c)));
    if (!s.id.startsWith('arm')) return { p: turn(p), a };
    // 팔은 어깨에서 내려와 손이 좌판 위에 놓인다. 등과 함께 다 돌리면 손이 좌판을 뚫는다
    const j = V(s.joint[0], DECK + s.joint[1], s.joint[2]), sh = turn(j);
    const b = Math.max(a, -Math.asin(clamp((sh.y - DECK - 0.07) / 0.53, 0, 1)));
    return { p: add(sh, rotate(qaxis(Z, b), sub(p, j))), a: b };
  }

  // 충돌 그룹: 상위 16비트는 소속, 하위 16비트는 상대
  const GRP = { world: 1, wheel: 2, link: 4, base: 8, patient: 16 };
  const groups = (own, hit) => ((own << 16) | hit) >>> 0;

  // 고관절에서 본 바퀴 축 위치(x, y)에 맞는 허벅지 각과 무릎 각. bend가 1이면 무릎이 뒤로, -1이면 앞으로 간다
  function legIK(cfg, x, y, bend) {
    const { L1, L2 } = cfg, d = clamp(Math.hypot(x, y), Math.abs(L1 - L2) + 0.004, L1 + L2 - 0.004);
    const a = Math.acos(clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1)), c = Math.acos(clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1));
    return [Math.atan2(x, -y) - bend * a, bend * (Math.PI - c)];
  }

  // 구급차 바닥 끝(edge)과 높이(deck)에 맞춘 적재 순서. x는 차체 원점, y는 고관절 높이(절대값)
  // r은 머리 쪽 바퀴, f는 발 쪽 바퀴의 [차체에서 본 x, 절대 높이]. {q}로 적은 다리는 관절각을 바로 준다
  const ROLLER = 0.125; // 실을 때 보조 바퀴가 내려오는 길이. 접은 바퀴가 들어갈 틈을 만든다
  function loadPlan({ edge: E, deck: D, end }) {
    const g = 0.16, y = D + 0.208, up = y - 0.03, dk = D + g, F = HIP.front + 0.06, B = HIP.rear - 0.06;
    const keys = [
      { x: E + 1.3, y: y + 0.04, r: [-0.52, g], f: [0.58, g] },
      { x: E + 0.88, y: y + 0.04, r: [-0.44, g], f: [0.62, g] },
      { x: E + 0.88, y, r: [-0.44, g], f: [0.62, g] },
      { x: E + 0.88, y, r: [B, up], f: [0.62, g] },
      { x: E + 0.2, y, r: [B, up], f: [0.62, g] },
      { x: E + 0.2, y, r: [B, dk], f: [0.62, g] },
      { x: E - 0.2, y, r: [B, dk], f: [0.62, g] },
      { x: E - 0.2, y, r: [B, dk], f: { q: [-0.35, 1.6] } },
      { x: E - 0.36, y, r: [B, dk], f: { q: [0.95, 0.55] } },
      { x: E - 0.36, y, r: [B, dk], f: { q: [1.0, -0.6] } }, // 다리를 뻗은 채 무릎이 접히는 방향을 앞으로 바꾼다
      { x: E - 0.36, y, r: [B, dk], f: [F, up, -1] },
      { x: end, y, r: [B, dk], f: [F, up, -1] },
      { x: end, y, r: [B, dk], f: [F, dk, -1] },
    ];
    const H = 'hold', P = 'press', A = 'air';
    const on = [[H, H], [H, H], [A, H], [A, H], [A, H], [P, H], [P, A], [P, A], [P, A], [P, A], [P, A], [P, A]];
    // [실을 때, 내릴 때] 안내 문구
    const names = [['차 뒤에 맞추기', '차에서 물러나기'], ['보조 바퀴를 차 바닥에 얹기', '네 바퀴로 서기'], ['머리 쪽 다리 접기', '머리 쪽 다리 펴기'],
      ['밀어 넣기', '끌어내기'], ['머리 쪽 바퀴를 차 바닥에 딛기', '머리 쪽 바퀴 들기'], ['발 쪽 다리로 밀어 넣기', '발 쪽 다리로 받치며 나오기'], ['발 쪽 다리 들기', '발 쪽 다리 딛기'], ['발 쪽 다리 들기', '발 쪽 다리 딛기'], ['발 쪽 다리 접기', '발 쪽 다리 펴기'], ['발 쪽 다리 접기', '발 쪽 다리 펴기'],
      ['안으로 굴러가기', '밖으로 굴러가기'], ['바닥에 고정', '고정 풀기']];
    return { keys, on, names };
  }

  function createSim(RAPIER, COURSE, options) {
    const world = new RAPIER.World(V(0, -G, 0));
    world.timestep = DT;
    world.numSolverIterations = 8;

    const settings = {
      robot: 'unitree', form: 'bed', patientMass: 75, strapped: true, active: true, lean: true, skid: false,
      height: 0.5, mu: 1, vmax: 2, ...options,
    };

    // ---------- 코스 ----------
    const props = [];
    for (const p of COURSE.parts) {
      let d;
      if (p.kind === 'box') d = RAPIER.ColliderDesc.cuboid(p.size[0] / 2, p.size[1] / 2, p.size[2] / 2);
      else if (p.kind === 'cone') d = RAPIER.ColliderDesc.cone(p.h / 2, p.r);
      else if (p.kind === 'hull') d = RAPIER.ColliderDesc.convexHull(new Float32Array(p.pts.flat()));
      else d = RAPIER.ColliderDesc.heightfield(p.nz, p.nx, p.heights, V(...p.size));
      d.setFriction(p.mu).setCollisionGroups(groups(GRP.world, 0xffff));
      const pos = p.pos || [0, 0, 0];
      if (p.dynamic) {
        const b = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(...pos)
          .setRotation(qaxis(Y, p.rot || 0)).setAngularDamping(0.4));
        world.createCollider(d.setMass(p.dynamic), b);
        props.push({ part: p, body: b, home: { p: V(...pos), q: qaxis(Y, p.rot || 0) } });
      } else {
        d.setTranslation(...pos);
        if (p.rot) d.setRotation(qaxis(Y, p.rot));
        world.createCollider(d);
      }
    }

    const LOAD = loadPlan(COURSE.amb);
    let R = null;       // 로봇
    let patient = null; // 환자
    const st = {};      // 상태와 계측값

    // ---------- 로봇 조립 ----------
    // pose: {x, y, z, yaw}, stance: {H, front, rear, back, foot, hubY}
    function buildRobot(cfg, pose, stance) {
      const q0 = qaxis(Y, pose.yaw);
      const origin = V(pose.x, pose.hipY ?? (pose.y || 0) + stance.H + cfg.wheelR + 0.01, pose.z);
      const at = (v) => add(origin, rotate(q0, v));
      const bodies = [];
      const make = (local, q, name) => {
        const p = at(local);
        const b = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(p.x, p.y, p.z)
          .setRotation(qmul(q0, q)).setCanSleep(false).setAngularDamping(0.02));
        b.name = name;
        bodies.push(b);
        return b;
      };
      const I = { x: 0, y: 0, z: 0, w: 1 }, O = V(0, 0, 0);
      const solid = (d, m, grp, hit, mu) => d.setMass(m).setFriction(mu).setCollisionGroups(groups(grp, hit));
      const M = cfg.mass;
      const revolute = (a, b, pa, pb, axis) => {
        const j = world.createImpulseJoint(RAPIER.JointData.revolute(pa, pb, axis), a, b, true);
        j.setContactsEnabled(false);
        j.configureMotorModel(RAPIER.MotorModel.ForceBased);
        return j;
      };

      // 동체 세 마디: 등(머리 쪽), 가운데(좌판, 배터리), 다리(발 쪽)
      const base = make(O, I, 'base');
      const [bx, by] = PIVOT.back, [lx, ly] = PIVOT.foot;
      const back = make(V(bx, by, 0), qaxis(Z, -stance.back), 'back');
      const foot = make(V(lx, ly, 0), qaxis(Z, -stance.foot), 'foot');
      const hit = GRP.world | GRP.patient;
      const part = (body, ox, oy) => (hx, hy, hz, x, y, z, m, mu) => world.createCollider(
        solid(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x - ox, y - oy, z), m, GRP.base, hit, mu), body);
      const onBase = part(base, 0, 0), onBack = part(back, bx, by), onFoot = part(foot, lx, ly);
      onBase(0.42, 0.07, 0.105, 0.05, 0.0, 0, M.base - 8, 0.4);
      onBase(0.33, 0.03, 0.3, 0.115, DECK - 0.03, 0, 6, 0.9);
      onBack(0.365, 0.03, 0.3, -0.615, DECK - 0.03, 0, M.back - 3, 0.9);
      onFoot(0.265, 0.03, 0.3, 0.725, DECK - 0.03, 0, M.foot - 2, 0.9);
      onFoot(0.012, 0.07, 0.28, 0.99, DECK + 0.05, 0, 1, 0.4);   // 발판
      onBack(0.012, 0.035, 0.28, -0.99, DECK + 0.005, 0, 1, 0.4);  // 머리판
      for (const s of [-1, 1]) {                                 // 옆 난간
        onBase(0.2, 0.06, 0.012, 0.08, DECK + 0.07, s * 0.312, 1, 0.4);
        onBack(0.2, 0.06, 0.012, -0.5, DECK + 0.07, s * 0.312, 0.5, 0.4);
      }
      // 구급차 바닥에 얹혀 굴러 들어가는 보조 바퀴. 거의 마찰이 없는 원통으로 다룬다
      const roller = (body, ox, oy, x, y, rad) => {
        const c = world.createCollider(
          solid(RAPIER.ColliderDesc.capsule(0.09, rad).setRotation(qaxis(X, Math.PI / 2)).setTranslation(x - ox, y - oy, 0), 0.5, GRP.base, GRP.world, 0.02)
            .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply), body);
        return { c, x: x - ox, y: y - oy };
      };
      const rollers = [roller(back, bx, by, -0.93, -0.035, 0.05), roller(base, 0, 0, -0.18, -0.032, 0.04), roller(base, 0, 0, 0.1, -0.032, 0.04), roller(base, 0, 0, 0.31, -0.018, 0.04)];
      const backJoint = revolute(base, back, V(bx, by, 0), O, Z), footJoint = revolute(base, foot, V(lx, ly, 0), O, Z);
      backJoint.setLimits(-1.4, 0.004); footJoint.setLimits(-1.5, 0.004);

      const legs = [];
      for (let i = 0; i < 4; i++) {
        const front = i < 2, side = i % 2 ? 1 : -1, bend = front && stance.kneeFwd ? -1 : 1; // 무릎은 뒤로 접힌다. 구급차에 실린 앞다리만 앞으로
        const hip = V(front ? HIP.front : HIP.rear, 0, side * HIP.z);
        const hx = (front ? stance.front : stance.rear) - hip.x, hy = stance.hubY ?? -stance.H;
        const [q1, knee] = legIK(cfg, hx, hy, bend);
        const kneeAt = add(hip, rotate(qaxis(Z, q1), V(0, -cfg.L1, 0)));
        const topAt = add(kneeAt, rotate(qaxis(Z, q1 + knee), V(0, -cfg.L2, 0)));
        const leg = { i, side, front, bend, hip, joints: [], links: [], steer: 0, tx: hx, integ: null, hubV: O, load: 0, f: 0 };
        let parent = base, pa = hip;
        const link = (name, pos, q, axis, mass, com, desc, hitting) => {
          const b = make(pos, q, name);
          world.createCollider(solid(desc.setTranslation(com.x, com.y, com.z), mass, GRP.link, hitting, 0.4), b);
          const joint = revolute(parent, b, pa, O, axis);
          if (hitting === 0) b.setAdditionalMassProperties(0.001, O, V(0.03, 0.03, 0.03), I, true); // 감속기와 모터 회전자의 관성
          leg.links.push({ body: b, mass, com });
          leg.joints.push({ joint, parent, child: b, axis, kind: name });
          parent = leg[name] = b;
          return joint;
        };
        link('thigh', hip, qaxis(Z, q1), Z, M.thigh, V(0, -cfg.L1 * 0.42, 0), RAPIER.ColliderDesc.capsule(cfg.L1 / 2 - 0.09, 0.045), GRP.world);
        pa = V(0, -cfg.L1, 0);
        const kj = link('calf', kneeAt, qaxis(Z, q1 + knee), Z, M.calf, V(0, -cfg.L2 * 0.4, 0), RAPIER.ColliderDesc.capsule(cfg.L2 / 2 - 0.08, 0.035), GRP.world);
        if (!front) kj.setLimits(0.15, 3.08); // 앞무릎은 양쪽으로 접히므로 한계를 두지 않는다
        pa = V(0, -cfg.L2, side * (TRACK - HIP.z));
        topAt.z = side * TRACK;
        // 바퀴 안의 받침: 종아리가 기울어도 조향축을 곧게 세운다
        leg.ankleJoint = link('knuckle', topAt, I, Z, M.knuckle, O, RAPIER.ColliderDesc.ball(0.05), 0);
        pa = O;
        leg.steerJoint = link('fork', topAt, I, Y, M.steer, O, RAPIER.ColliderDesc.ball(0.05), 0);
        const b = make(topAt, I, 'wheel'), edge = 0.03;
        leg.tire = world.createCollider(solid(
          RAPIER.ColliderDesc.roundCylinder(cfg.wheelW / 2 - edge, cfg.wheelR - edge, edge).setRotation(qaxis(X, Math.PI / 2)),
          M.wheel, GRP.wheel, GRP.world, settings.mu)
          .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply), b);
        leg.wheelJoint = revolute(parent, b, O, O, Z);
        leg.links.push({ body: b, mass: M.wheel, com: O });
        leg.wheel = b;
        legs.push(leg);
      }
      return { cfg, base, back, foot, backJoint, footJoint, legs, bodies, rollers };
    }

    // ---------- 환자 조립 ----------
    function buildPatient(mass, stance) {
      const bp = R.base.translation(), bq = R.base.rotation();
      const segs = {}, list = [];
      for (const s of BODY) {
        const place = bodyPlace(s, stance.back, stance.foot);
        const p = add(bp, rotate(bq, add(place.p, V(0, 0.004, 0))));
        const b = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(p.x, p.y, p.z).setRotation(qmul(bq, qaxis(Z, place.a)))
          .setCanSleep(false).setAngularDamping(0.6).setLinearDamping(0.02));
        let d;
        if (s.half) d = RAPIER.ColliderDesc.roundCuboid(s.half[0] - 0.03, s.half[1] - 0.03, s.half[2] - 0.03, 0.03);
        else if (s.ball) d = RAPIER.ColliderDesc.ball(s.ball);
        else d = RAPIER.ColliderDesc.capsule(s.cap[0], s.cap[1]).setRotation(qaxis(Z, Math.PI / 2));
        const m = mass * s.frac;
        const col = world.createCollider(d.setMass(m).setFriction(0.7).setCollisionGroups(groups(GRP.patient, GRP.world | GRP.base)), b);
        const seg = { ...s, body: b, col, m };
        segs[s.id] = seg;
        list.push(seg);
        if (s.to) {
          const o = segs[s.to], jw = V(...s.joint);
          const j = world.createImpulseJoint(RAPIER.JointData.revolute(
            sub(jw, V(...o.at)), sub(jw, V(...s.at)), Z), o.body, b, true);
          j.setContactsEnabled(false);
          j.setLimits(s.lim[0], s.lim[1]);
          j.configureMotorVelocity(0, 1.5); // 근육과 인대의 감쇠
        }
      }
      return { mass, list, segs };
    }

    function clearRobot() {
      if (patient) patient.list.forEach((s) => world.removeRigidBody(s.body));
      if (R) R.bodies.forEach((b) => world.removeRigidBody(b));
      R = patient = null;
    }

    function reset(pose) {
      clearRobot();
      st.pose = pose = pose || st.pose || { x: 0, z: 0, yaw: 0 };
      const cfg = ROBOTS[settings.robot];
      if (pose.loaded || pose.approach) settings.form = 'bed';
      const F = FORMS[settings.form], H = F.H ?? settings.height;
      let stance = { H, front: F.cx + F.half, rear: F.cx - F.half, back: F.back, foot: F.foot };
      let at = pose;
      st.load = null; st.dock = false;
      if (pose.loaded || pose.approach) { // 구급차 안 또는 구급차 바로 뒤
        const K = LOAD.keys, k = pose.loaded ? K.length - 1 : 0, q = K[k];
        at = { x: q.x, z: COURSE.amb.z, yaw: 0, hipY: q.y + 0.005 };
        stance = { ...stance, H: q.y - cfg.wheelR, front: q.f[0], rear: q.r[0], hubY: q.r[1] - q.y, kneeFwd: !!pose.loaded };
        st.load = { k, u: 0, dir: 0 };
      }
      R = buildRobot(cfg, at, stance);
      const drop0 = st.load ? 1 : 0;
      patient = buildPatient(settings.patientMass, stance);
      Object.assign(st, { H: stance.H, half: (stance.front - stance.rear) / 2, cx: (stance.front + stance.rear) / 2, back: stance.back, foot: stance.foot });
      pose = at;
      Object.assign(st, {
        t: 0, vx: 0, vz: 0, wz: 0, ax: 0, az: 0, aw: 0, posErr: 0, headRef: pose.yaw,
        hubYv: 0, comShift: V(0, 0, 0), pitch: 0, roll: 0, speed: 0, fallen: false, patientOff: false,
        prev: null, chestA: V(0, 0, 0), chestA2: V(0, 0, 0), acc: 0, accRms: 0, rms2: 0, hubA2: 0, hubRms: 0, slope: 0, yaw: pose.yaw,
        power: 0, save: 0, saveV: 0, legF: 0, pushF: 0, rough: 0, lead: 0, drop: 0, cap: 9, turnIn: 0, gnd: null,
      });
      extend(drop0);
      resetTrip();
    }
    // 구급차용 보조 바퀴를 내리고(1) 올린다(0)
    function extend(u) {
      if (u === st.drop) return;
      st.drop = u;
      for (const o of R.rollers) o.c.setTranslationWrtParent(V(o.x, o.y - ROLLER * u, 0));
    }
    function resetProps() {
      for (const o of props) {
        o.body.setTranslation(o.home.p, true); o.body.setRotation(o.home.q, true);
        o.body.setLinvel(V(0, 0, 0), true); o.body.setAngvel(V(0, 0, 0), true);
      }
    }
    function resetTrip() {
      st.trip = { t: 0, dist: 0, sum2: 0, n: 0, peak: 0, maxTilt: 0, cones: 0 };
    }

    // ---------- 수직 지지력 분배 ----------
    // 합력 Fy와 수평축 모멘트 Mx, Mz를 만드는 네 힘 중 제곱합이 가장 작은 해. 범위를 벗어난 다리는 고정하고 다시 푼다.
    function distribute(arms, Fy, Mx, Mz, lo, hi) {
      const f = [0, 0, 0, 0], fixed = [false, false, false, false];
      for (let pass = 0; pass < 4; pass++) {
        let b0 = Fy, b1 = Mx, b2 = Mz;
        const a = [[1e-6, 0, 0], [0, 1e-6, 0], [0, 0, 1e-6]];
        let free = 0;
        for (let i = 0; i < 4; i++) {
          const r = [1, -arms[i].z, arms[i].x];
          if (fixed[i]) { b0 -= f[i]; b1 -= r[1] * f[i]; b2 -= r[2] * f[i]; continue; }
          free++;
          for (let m = 0; m < 3; m++) for (let n = 0; n < 3; n++) a[m][n] += r[m] * r[n];
        }
        if (!free) break;
        if (free < 3) { a[1][1] += 1e-3; a[2][2] += 1e-3; }
        const l = solve3(a, [b0, b1, b2]);
        let changed = false;
        for (let i = 0; i < 4; i++) {
          if (fixed[i]) continue;
          f[i] = l[0] - arms[i].z * l[1] + arms[i].x * l[2];
          if (f[i] < lo || f[i] > hi) { f[i] = clamp(f[i], lo, hi); fixed[i] = changed = true; }
        }
        if (!changed) break;
      }
      return f;
    }
    function solve3(a, b) {
      const [p, q, r] = a;
      const c0 = q[1] * r[2] - q[2] * r[1], c1 = q[2] * r[0] - q[0] * r[2], c2 = q[0] * r[1] - q[1] * r[0];
      const d = p[0] * c0 + p[1] * c1 + p[2] * c2 || 1e-9;
      return [
        (b[0] * c0 + p[1] * (q[2] * b[2] - b[1] * r[2]) + p[2] * (b[1] * r[1] - q[1] * b[2])) / d,
        (p[0] * (b[1] * r[2] - q[2] * b[2]) + b[0] * c1 + p[2] * (q[0] * b[2] - b[1] * r[0])) / d,
        (p[0] * (q[1] * b[2] - b[1] * r[1]) + p[1] * (b[1] * r[0] - q[0] * b[2]) + b[0] * c2) / d,
      ];
    }

    // 가속도와 저크를 제한해 명령 속도를 따라간다
    function ease(v, a, target, amax, jmax) {
      const want = clamp((target - v) * 3.5, -amax, amax);
      a += clamp(want - a, -jmax * DT, jmax * DT);
      return [v + a * DT, a];
    }

    // ---------- 제어기 ----------
    function control(cmd) {
      const cfg = R.cfg, base = R.base, legs = R.legs;
      const bq = base.rotation(), bp = base.translation();
      const up = rotate(bq, Y), bx = rotate(bq, X), w = base.angvel();
      const n = Math.hypot(bx.x, bx.z) || 1;
      const fwd = V(bx.x / n, 0, bx.z / n), right = V(-fwd.z, 0, fwd.x);
      const yaw = Math.atan2(-fwd.z, fwd.x);
      const vb = base.linvel();
      const vf = dot(vb, fwd), vr = dot(vb, right);

      // 속도 명령 다듬기
      const form = FORMS[settings.form], vmax = Math.min(settings.vmax, form.vmax), skid = settings.skid;
      shape(cfg, form);
      terrain(fwd, vf);
      const turnMax = 0.8;
      const cap = Math.min(vmax, st.cap);
      let tx = clamp(cmd.vx, -cap, cap), tz = skid ? 0 : clamp(cmd.vz || 0, -0.36 * Math.abs(st.vx), 0.36 * Math.abs(st.vx)), // 옆으로는 구르면서 비스듬히만 간다
        tw = clamp(cmd.wz, -turnMax, turnMax);
      tw = clamp(tw, -1.3 / Math.max(0.5, Math.abs(st.vx)), 1.3 / Math.max(0.5, Math.abs(st.vx))); // 횡가속도 제한
      const amax = cmd.brake ? 2.6 : 1.3, jmax = cmd.brake ? 14 : 5;
      if (cmd.brake) tx = tz = tw = 0;
      [st.vx, st.ax] = ease(st.vx, st.ax, tx, amax, jmax);
      [st.vz, st.az] = ease(st.vz, st.az, tz, amax, jmax);
      [st.wz, st.aw] = ease(st.wz, st.aw, tw, 1.3, 6);
      st.headRef += st.wz * DT;
      let headErr = wrap(st.headRef - yaw);
      if (Math.abs(headErr) > 0.35) { headErr = Math.sign(headErr) * 0.35; st.headRef = yaw + headErr; }
      // 빠를수록 앞바퀴가 먼저 꺾여 앞이 이끌고, 제자리에서는 발을 모아 좌우 속도 차로 돈다
      st.turnIn += ((skid || Math.abs(st.vx) < 0.45 && Math.abs(st.wz) > 0.12 ? 1 : 0) - st.turnIn) * DT * 3;
      const wUse = st.wz * (1 + 0.35 * st.turnIn) + (2.5 + 1.5 * st.turnIn) * headErr;
      const axis = -0.25 * clamp(Math.abs(st.vx) - 0.3, 0, 1); // 도는 중심의 앞뒤 위치
      st.posErr = clamp(st.posErr + (st.vx - vf) * DT, st.rough > 0 ? -0.05 : -0.12, st.rough > 0 ? 0.05 : 0.12);
      const vUse = st.vx + 2 * st.posErr;

      // 전체 무게중심과 바퀴 위치
      let mass = 0, com = V(0, 0, 0);
      const put = (b, m) => { com = add(com, mul(b.worldCom(), m)); mass += m; };
      for (const b of R.bodies) put(b, b.mass());
      if (!st.patientOff) for (const s of patient.list) put(s.body, s.m);
      com = mul(com, 1 / mass);
      let meanY = 0, meanVy = 0;
      for (const L of legs) {
        L.hub = L.wheel.translation();
        L.hubV = L.wheel.linvel();
        L.hipW = add(bp, rotate(bq, L.hip));
        meanY += L.hub.y / 4; meanVy += L.hubV.y / 4;
      }
      st.hubYv += (meanVy - st.hubYv) * Math.min(1, DT * 2 * Math.PI * 1.2);

      // 바퀴 중심이 무게중심을 둘러싸도록 발 위치를 조금 옮긴다
      const off = sub(com, bp);
      const k = DT * 2;
      st.comShift.x += (clamp(dot(off, fwd), -0.12, 0.12) - st.comShift.x) * k;
      st.comShift.z += (clamp(dot(off, right), -0.08, 0.08) - st.comShift.z) * k;

      const H = st.H;

      // 옆으로 밀려 무게중심이 바퀴 폭 밖으로 나가려 하면 바퀴를 그쪽으로 꺾어 몸 밑으로 다시 넣고, 몸을 낮춘다
      let cv = V(0, 0, 0), wv = 0;
      for (const b of R.bodies) cv = add(cv, mul(b.linvel(), b.mass()));
      if (!st.patientOff) for (const s of patient.list) cv = add(cv, mul(s.body.linvel(), s.m));
      for (const L of legs) wv += dot(L.hubV, right) / 4;
      const drift = dot(cv, right) / mass - wv, mid = legs.reduce((a, L) => a + dot(L.hub, right) / 4, 0);
      const lean0 = settings.lean ? Math.asin(clamp((-st.vx * st.wz) / G, -0.14, 0.14)) : 0;
      const fall = dot(com, right) - mid - lean0 * (com.y - meanY) + drift * Math.sqrt((com.y - meanY) / G); // 이대로 두면 무게중심이 멈출 자리
      const away = Math.sign(fall) * Math.max(0, Math.abs(fall) - 0.07);
      st.save += clamp(Math.min(1, Math.abs(away) / 0.1) - st.save, -DT * 1.2, DT * 12);
      st.saveV += (clamp(away * 9, -0.9, 0.9) - st.saveV) * Math.min(1, DT * 25);

      // 1) 필요한 힘과 모멘트
      let loads;
      const hc = com.y - (meanY - cfg.wheelR);
      if (settings.active) {
        // 급한 경사에서는 다리가 끝까지 접히거나 펴지지 않도록 차체가 경사를 일부 따라간다
        const fr = [0, 0, 0];
        for (const L of legs) { const s = L.front ? 0.5 : -0.5; fr[0] += s * L.hub.y; fr[1] += s * dot(L.hub, fwd); }
        st.slope += (clamp(fr[0] / Math.max(0.4, fr[1]), -0.5, 0.5) - st.slope) * Math.min(1, DT * 4);
        const steep = Math.sign(st.slope) * Math.max(0, Math.abs(st.slope) - 0.15);
        const ay = 30 * (meanY + H - bp.y) + 10 * (st.hubYv - vb.y);
        const Fy = mass * (G + clamp(ay, -5, 7));
        // 가감속과 선회 때 두 바퀴 탈것처럼 안쪽으로 기울인다. 무게중심이 안으로 옮겨가 좁은 바퀴 폭으로도 버티고, 환자도 옆으로 밀리지 않는다
        const lean = settings.lean ? 1 : 0;
        const ux = clamp(lean * st.ax / G, -0.07, 0.07), uz = clamp(lean * (-st.vx * st.wz + st.az) / G, -0.14, 0.14);
        const want = add(add(Y, mul(fwd, ux - 0.3 * steep)), mul(right, uz));
        const e = cross(up, want);
        const eRoll = dot(e, fwd), ePitch = dot(e, right), wRoll = dot(w, fwd), wPitch = dot(w, right);
        const Ir = 30, Ip = 40 + 35 * clamp((st.half - 0.4) / 0.28, 0, 1.4);
        let mRoll = Ir * (110 * eRoll - 19 * wRoll), mPitch = Ip * (90 * ePitch - 17 * wPitch);
        // 바퀴 구동력이 무게중심 아래에 작용해 생기는 모멘트 상쇄
        // 명령 가속도가 아니라 다리가 실제로 몸을 미는 힘을 쓴다. 턱에 부딪히거나 넘어서는 순간에도 몸이 들리지 않는다
        st.pushF += (st.legF - st.pushF) * Math.min(1, DT * 60);
        const Kf = 0.3 * mass * st.ax * hc + 0.7 * clamp(st.pushF, -1200, 1200), Fr = mass * (st.az - st.vx * st.wz);
        const want3 = add(mul(fwd, mRoll), mul(right, mPitch));
        const F = add(mul(fwd, Kf / hc), mul(right, Fr));
        const Mx = want3.x + hc * F.z, Mz = want3.z - hc * F.x;
        const arms = legs.map((L) => sub(L.hub, com));
        loads = distribute(arms, Fy, Mx, Mz, 25, 2200);
      }

      // 2) 다리마다 바퀴 축에 줄 힘 3) 관절 토크
      let power = 0, legF = 0;
      for (const L of legs) {
        const rel = sub(L.hub, L.hipW);
        const hipV = add(vb, cross(w, sub(L.hipW, base.worldCom())));
        const relV = sub(L.hubV, hipV);
        let down, len0;
        if (settings.active) {
          down = V(0, -1, 0); len0 = -rel.y;
        } else {
          down = mul(up, -1); len0 = dot(rel, down); // 수동 모드: 다리마다 따로 노는 단단한 스프링
        }
        let f;
        if (settings.active) {
          f = loads[L.i];
          const reach = Math.hypot(dot(rel, fwd), len0), full = (cfg.L1 + cfg.L2) * 0.96, vd = dot(relV, down);
          if (reach > full) f = Math.max(0, f - 25000 * (reach - full) - 300 * vd);
          f += 350 * clamp(L.hubV.y - vb.y - 0.35, 0, 1.2); // 턱을 올라선 바퀴가 튀어 오르지 않게 누른다
          if (len0 < 0.035) f += 20000 * (0.035 - len0) - 600 * Math.min(0, vd);
        } else {
          f = clamp(mass * G / 4 + 60000 * (H - len0) - 1100 * dot(relV, down), 0, 9000);
        }
        L.f = f;

        // 앞뒤 발 자리. 다리가 다 펴지면 닿는 데까지만 벌린다
        const lim = Math.sqrt(Math.max(0.0025, ((cfg.L1 + cfg.L2) * 0.95) ** 2 - len0 ** 2));
        const goal = clamp((L.front ? 1 : -1) * st.half + st.cx + (settings.form === 'bed' ? st.comShift.x : 0) + st.lead - L.hip.x, -lim, lim);
        const outV = clamp((goal - L.tx) * 6, -0.3, 0.3);
        L.tx += outV * DT;
        const ex = L.tx - dot(rel, fwd);
        const Fx = clamp((settings.active ? 5000 : 16000) * ex - 600 * (dot(relV, fwd) - outV), -2600, 2600); // 앞뒤는 무르게 두어 턱 충격을 거른다
        legF -= Fx * (com.y - L.hub.y);
        const F = add(mul(fwd, Fx), mul(down, f));

        // 바퀴 속도 목표
        const arm = sub(L.hub, bp);
        const vx = vUse + outV + wUse * dot(arm, right), vz = st.vz + st.saveV - wUse * (dot(arm, fwd) - axis);
        let roll = vx;
        if (skid) {
          // 조향축 잠금: 좌우 바퀴 속도 차로만 돌고, 바퀴는 옆으로 끌린다
          L.steer += clamp(-wrap(L.steer), -5 * DT, 5 * DT);
        } else {
          const go = Math.hypot(st.vx, st.vz) + Math.abs(st.wz) * 0.7;
          if (go < 0.04 && Math.abs(outV) > 0.02) L.steer += clamp(-wrap(L.steer), -3 * DT, 3 * DT); // 발을 벌리거나 모을 때는 똑바로
          if (go > 0.04) {
            // 조향각은 y축 회전이라 옆 방향 속도와 부호가 반대다. 90도를 넘으면 바퀴를 거꾸로 굴린다
            let a = Math.atan2(-vz, vx);
            if (Math.abs(a) > Math.PI / 2) a = wrap(a + Math.PI);
            // 멈춰 서서 돌 때는 네 바퀴를 원둘레 쪽으로 꺾을 수 있는 만큼만 꺾고 나머지는 미끄러뜨린다
            L.steer += clamp(clamp(a, -STEER, STEER) - L.steer, -(1.8 + 6 * st.save) * DT, (1.8 + 6 * st.save) * DT);
          }
          roll = vx * Math.cos(L.steer) - vz * Math.sin(L.steer);
        }
        power += drive(L, F, roll, fwd);
      }
      st.power += (power - st.power) * 0.01;
      st.legF = legF;
      st.yaw = yaw;
      observe(bq, vf, vr, w, up, bx);
      st.com = com; st.mass = mass;
    }

    // 바퀴와 조향을 돌리고, 바퀴 축에 줄 힘 F를 관절 토크로 바꾼다. roll은 바퀴가 굴러갈 속도
    function drive(L, F, roll, fwd) {
      const cfg = R.cfg;
      let power = 0;
      L.steerJoint.configureMotor(L.steer, 0, 2600, 110);
      const axle = rotate(L.fork.rotation(), Z);
      if (L.pd) {
        const ang = (b) => { const u = rotate(b.rotation(), X), o = rotate(R.base.rotation(), X), v = rotate(R.base.rotation(), Y); return Math.atan2(dot(u, v), dot(u, o)); };
        L.hipA = ang(L.thigh); L.knee = wrap(ang(L.calf) - L.hipA);
      }
      const spin = dot(sub(L.wheel.angvel(), L.fork.angvel()), axle);
      const Kv = 60, target = -roll / cfg.wheelR;
      const tau = clamp(Kv * (target - spin), -cfg.tauWheel, cfg.tauWheel);
      L.wheelJoint.configureMotorVelocity(spin + tau / Kv, Kv);
      power += Math.abs(tau * spin);
      for (let j = 0; j < 3; j++) { // 고관절, 무릎, 발목
        const J = L.joints[j], o = J.child.translation(), axis = rotate(J.child.rotation(), J.axis);
        let t = dot(axis, cross(sub(L.hub, o), F)) + tau * dot(axis, axle);
        for (let m = j; m < L.links.length; m++) { // 다리 자체 무게 보상
          const K = L.links[m];
          t += dot(axis, cross(sub(K.body.worldCom(), o), V(0, K.mass * G, 0)));
        }
        if (j < 2) { // 공중에 뜬 다리는 관절각을 따라가게 한다. 쭉 편 자세에서도 떨리지 않도록 엔진의 모터를 쓴다
          const k = L.pd ? L.pd.k : 0;
          L.joints[j].joint.configureMotor(L.pd ? L.pd.q[j] : 0, 0, (j ? 1500 : 3000) * k, (j ? 110 : 260) * k + 0.5);
        }
        t = clamp(t, -cfg.tauLeg, cfg.tauLeg);
        if (j === 2) {
          // 발목은 종아리 기울기를 되돌려 포크를 곧게 세운다. 부품이 가벼워 토크를 직접 주면 떨리므로 모터 목표각에 실어 보낸다
          const cx = rotate(L.calf.rotation(), X), k = 2400;
          L.ankleJoint.configureMotor(-Math.atan2(cx.y, dot(cx, fwd)) + t / k, 0, k, 90);
          break;
        }
        const T = mul(axis, t);
        J.child.addTorque(T, true);
        J.parent.addTorque(mul(T, -1), true);
        power += Math.abs(t * dot(axis, sub(J.child.angvel(), J.parent.angvel())));
      }
      return power;
    }

    // 자세 변형: 높이, 발 간격, 등받이, 다리받침을 정해진 속도로 바꾼다
    function shape(cfg, form) {
      const go = (v, target, rate) => v + clamp(target - v, -rate * DT, rate * DT);
      // 다리받침이 내려와 있는 동안에는 발판이 바닥에 닿지 않는 높이를 지킨다
      const under = 0.53 * Math.sin(st.foot) - PIVOT.foot[1] + 0.09 - cfg.wheelR;
      const rough = st.rough > 0, fast = 0.05 * clamp((Math.abs(st.vx) - 0.9) / 1.2, 0, 1);
      const high = form.H != null ? (rough && form.rough || form.H) : settings.height + (rough ? 0.05 : -fast) - 0.12 * st.save; // 평지에서는 빠를수록 몸을 낮춘다
      const want = st.dock ? LOAD.keys[0].y - cfg.wheelR : high, H = Math.max(want, under);
      st.H = go(st.H, H, st.save > 0.3 ? 0.5 : st.dock || st.moving ? 0.14 : 0.2);
      const ready = st.H + 0.02 > 0.53 * Math.sin(form.foot) - PIVOT.foot[1] + 0.09 - cfg.wheelR;
      st.back = go(st.back, form.back, 0.42);
      st.foot = go(st.foot, ready ? form.foot : 0, 0.5);
      // 등을 세우거나 다리를 내리는 동안에는 넓게 디딘다
      const folding = Math.abs(st.back - form.back) > 0.25, gather = form.half - (form.half - 0.4) * clamp(st.turnIn * 1.2, 0, 1) * (form.half > 0.4 ? 1 : 0);
      const half = folding ? Math.max(0.5, form.half) : settings.form === 'bed' ? (rough ? 0.5 : gather) : rough && form.stride ? form.stride[0] : form.half;
      st.half = go(st.half, st.H < 0.13 ? 0.4 : half, 0.25);
      st.cx = go(st.cx, rough && form.stride ? form.stride[1] : form.cx, 0.1);
      st.moving = (form.H == null && !st.dock ? st.H < settings.height - 0.2 : form.rough && !st.dock ? st.H < form.H - 0.02 || st.H > form.rough + 0.02 : Math.abs(st.H - want) > 0.02) || Math.abs(st.back - form.back) > 0.02 || Math.abs(st.foot - form.foot) > 0.02 || (settings.form === 'low' && Math.abs(st.half - form.half) > 0.03);
      extend(clamp(st.drop + (st.dock ? 1 : -1) * DT / 1.2, 0, 1));
      fold();
    }
    // 앞 지형 읽기(30 Hz): 바퀴 앞쪽 높이를 광선으로 재어 턱이 보이면 미리 몸을 높이고 늦춘다
    let tick = 0;
    function terrain(fwd, vf) {
      if (tick++ % 8) { st.rough = Math.max(0, st.rough - DT); return; }
      const probe = (p, d, h) => {
        const o = V(p.x + fwd.x * d, p.y + h, p.z + fwd.z * d);
        const hitAt = world.castRay(new RAPIER.Ray(o, V(0, -1, 0)), 3, true, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC, groups(GRP.base, GRP.world));
        return hitAt ? o.y - hitAt.timeOfImpact : null;
      };
      const dir = (Math.abs(st.vx) > 0.03 ? st.vx : vf) < 0 ? -1 : 1, r = R.cfg.wheelR;
      let near = [0, 0], far = 0, wall = 9;
      for (const L of R.legs) {
        const h = L.wheel.translation(), g0 = h.y - r;
        for (const d of [0.1, 0.18, 0.26]) { const y = probe(h, dir * d, 0.3); if (y != null && y - g0 > 0.09 && y - g0 < 0.28) near[L.front ? 0 : 1] = 1; }
        const reach = 0.3 + Math.abs(st.vx) * 0.9;
        if (Math.abs(st.vx) > 0.03) for (let d = 0.12; d <= reach; d += 0.11) { const y = probe(h, dir * d, 0.3), y0 = probe(h, dir * (d - 0.11), 0.3); if (y != null && y0 != null) { far = Math.max(far, Math.abs(y - y0)); if (Math.abs(y - y0) > 0.09) wall = Math.min(wall, d); } }
      }
      if (far > (settings.form === 'chair' ? 0.03 : 0.055)) st.rough = 1.6; else st.rough = Math.max(0, st.rough - DT);
      // 턱을 오르는 쪽 바퀴의 짐을 덜도록 몸을 반대쪽으로 옮긴다
      st.gnd = near;
      const lead = (near[0] ? 0.09 : 0) - (near[1] ? 0.09 : 0);
      st.lead += clamp(lead - st.lead, -0.02, 0.02);
      st.cap += clamp((st.rough > 0 ? (settings.form === 'chair' ? 0.7 : 0.9) * (wall < 0.6 || near[0] || near[1] ? 0.4 : 1) : 9) - st.cap, -9, 0.1);
    }
    function fold() {
      R.backJoint.configureMotor(-st.back, 0, 9000, 500);
      R.footJoint.configureMotor(-st.foot, 0, 5000, 250);
    }

    // ---------- 구급차에 싣고 내리기 ----------
    // 열쇠 자세를 차례로 잇는다. 거꾸로 따라가면 내리기가 된다.
    // on: 각 구간에서 뒷다리(머리 쪽)와 앞다리(발 쪽)의 역할. hold는 높이를 떠받침, press는 바퀴를 눌러 굴림, air는 접어서 듦
    const span = (p, q) => p.q || q.q ? 1.3 : Math.hypot(q[0] - p[0], q[1] - p[1]) / 0.32;
    function loading() {
      const L = st.load, K = LOAD.keys;
      const base = R.base, bq = base.rotation(), bp = base.translation(), bx = rotate(bq, X), up = rotate(bq, Y), w = base.angvel(), vb = base.linvel();
      const n = Math.hypot(bx.x, bx.z) || 1, fwd = V(bx.x / n, 0, bx.z / n), right = V(-fwd.z, 0, fwd.x), yaw = Math.atan2(-fwd.z, fwd.x);
      const vf = dot(vb, fwd), vr = dot(vb, right);
      // 진행: 몸이 목표를 잘 따라올 때만 다음으로 간다
      let i = Math.min(L.k, K.length - 2);
      if (L.dir) {
        const a = K[i], b = K[i + 1];
        const T = Math.max(0.7, Math.abs(b.x - a.x) / 0.3, Math.abs(b.y - a.y) / 0.08, span(a.r, b.r), span(a.f, b.f));
        if ((L.err || 0) < 0.07) L.u += L.dir * DT / T;
        if (L.u >= 1) { if (L.k < K.length - 2) { L.k++; L.u = 0; } else { L.k = K.length - 2; L.u = 1; L.dir = 0; L.done = 'in'; } }
        if (L.u < 0) { if (L.k > 0) { L.k--; L.u = 1; } else { L.k = 0; L.u = 0; L.dir = 0; L.done = 'out'; } }
        i = Math.min(L.k, K.length - 2);
      } else if (L.k > K.length - 2) { L.k = K.length - 2; L.u = 1; }
      const a = K[i], b = K[i + 1], s = L.u * L.u * (3 - 2 * L.u), mix = (p, q) => p + (q - p) * s;
      const x = mix(a.x, b.x), y = mix(a.y, b.y), on = LOAD.on[i];
      const vGoal = L.x == null ? 0 : (x - L.x) / DT; L.x = x;
      L.name = LOAD.names[i][L.dir < 0 ? 1 : 0];
      st.H = y - R.cfg.wheelR; st.back = st.foot = 0; extend(1); fold();

      const dz = COURSE.amb.z - bp.z;
      const v = clamp(vGoal + 2.5 * (x - bp.x), -0.5, 0.5), wz = clamp(-1.6 * yaw, -0.3, 0.3), vz = clamp(1.2 * dz, -0.12, 0.12);
      let err = Math.abs(x - bp.x), power = 0;
      for (const g of R.legs) {
        g.hub = g.wheel.translation(); g.hubV = g.wheel.linvel(); g.hipW = add(bp, rotate(bq, g.hip));
        const m = on[g.front ? 1 : 0], A = g.front ? a.f : a.r, B = g.front ? b.f : b.r;
        const ang = (P) => P.q || legIK(R.cfg, P[0] - g.hip.x, P[1] - y, P[2] || 1), qa = ang(A), qb = ang(B);
        const free = m === 'air', qt = [mix(qa[0], qb[0]), mix(qa[1], qb[1])];
        let tx = free ? R.cfg.L1 * Math.sin(qt[0]) + R.cfg.L2 * Math.sin(qt[0] + qt[1]) : mix(A[0], B[0]) - g.hip.x;
        const ty = free ? y - R.cfg.L1 * Math.cos(qt[0]) - R.cfg.L2 * Math.cos(qt[0] + qt[1]) : mix(A[1], B[1]);
        g.pd = null;
        const hipV = add(vb, cross(w, sub(g.hipW, base.worldCom()))), relV = sub(g.hubV, hipV), rel = sub(g.hub, g.hipW);
        // 주행에서 넘어온 순간의 발 자리와 하중에서 시작해 부드럽게 잇는다
        if (g.txl == null) { g.shift = dot(rel, fwd) - tx; g.integ = g.f || null; }
        g.shift *= 1 - 4 * DT; tx += g.shift;
        const outV = g.txl == null ? 0 : (tx - g.txl) / DT; g.txl = g.tx = tx;
        let Fx = clamp(20000 * (tx - dot(rel, fwd)) - 1300 * (dot(relV, fwd) - outV), -2600, 2600);
        if (g.integ == null) g.integ = L.k === 0 ? (R.bodies.reduce((a, o) => a + o.mass(), 0) - 60 + patient.mass) * G / 4 : 0;
        let Fy;
        if (m === 'air') {
          g.integ *= 1 - 3.5 * DT; // 받치던 하중을 서서히 넘긴 뒤 접는다
          Fx = 0; Fy = -g.integ; g.air = Math.min(1, (g.air || 0) + DT / 0.4); g.pd = { q: qt, k: g.air };
          err = Math.max(err, 0.3 * Math.abs(wrap(qt[0] - (g.hipA ?? qt[0]))), 0.3 * Math.abs(wrap(qt[1] - (g.knee ?? qt[1]))));
        } else if (m === 'press') { g.air = 0; g.integ += ((i > 5 && i < 10 ? 60 : 190) - g.integ) * 3.5 * DT; // 앞다리가 떠 있으면 꽁무니를 들지 않게 살짝만 누른다
          Fy = -g.integ + clamp(-1500 * (g.hub.y - ty), -200, 0); }
        else {
          g.air = 0;
          const e = y - g.hipW.y; g.integ = clamp(g.integ + 9000 * e * DT, 0, 1700);
          Fy = -clamp(g.integ + 14000 * e - 1100 * hipV.y, 0, 2400);
        }
        g.f = Math.max(0, -Fy);
        let roll = 0;
        if (m !== 'air') {
          const arm = sub(g.hub, bp), vx = v + outV + wz * dot(arm, right), vs = vz - wz * dot(arm, fwd);
          const want = Math.abs(vx) > 0.04 ? clamp(Math.atan2(-vs * Math.sign(vx), Math.abs(vx)), -0.45, 0.45) : 0;
          g.steer += clamp(want - g.steer, -1.5 * DT, 1.5 * DT); roll = vx;
        } else g.steer += clamp(-wrap(g.steer), -2 * DT, 2 * DT);
        power += drive(g, add(mul(fwd, Fx), V(0, Fy, 0)), roll, fwd);
      }
      L.err = err;
      st.power += (power - st.power) * 0.01; st.yaw = yaw; st.vx = st.vz = st.wz = st.ax = st.az = st.aw = 0;
      observe(bq, vf, vr, w, up, bx);
      if (L.done === 'out') {
        for (const g of R.legs) g.pd = null; // 땅에 완전히 내려섰으면 보통 주행으로 넘긴다
        st.load = null; st.headRef = yaw; st.posErr = 0; st.half = (K[0].f[0] - K[0].r[0]) / 2; st.cx = (K[0].f[0] + K[0].r[0]) / 2; st.hubYv = 0;
        resetTrip();
      }
    }
    // 구급차 뒤로 스스로 다가가 줄을 맞춘다. 멀거나 비스듬하면 false
    function dock() {
      const p = R.base.translation(), a = COURSE.amb;
      if (st.load || Math.abs(p.z - a.z) > 2.4 || p.x < a.edge + 0.6 || p.x > a.edge + 12 || Math.abs(st.yaw) > 1.2) return false;
      settings.form = 'bed'; st.dock = st.moving = true; st.calm = 0;
      return true;
    }
    function docking() {
      const p = R.base.translation(), k = LOAD.keys[0], dx = k.x - p.x, dz = COURSE.amb.z - p.z, yaw = st.yaw;
      if (Math.hypot(dx, dz) < 0.04 && Math.abs(yaw) < 0.03 && Math.abs(st.speed) < 0.05 && !st.moving) {
        if ((st.calm += DT) < 0.6) return { vx: 0, wz: 0, vz: 0 }; // 자세가 가라앉을 때까지 잠깐 기다린다
        st.dock = false; for (const L of R.legs) L.txl = null;
        st.load = { k: 0, u: 0, dir: 1 }; resetTrip();
        return { vx: 0, wz: 0, vz: 0 };
      }
      if (st.moving && p.x < k.x + 0.6) return { vx: 0, wz: 0, vz: 0 };
      // 바퀴가 옆으로는 구르지 않으므로, 어긋난 만큼 앞으로 나가 거리를 번 뒤 비스듬히 물러난다
      const room = p.x - k.x, need = Math.abs(dz) < 0.04 && Math.abs(yaw) < 0.04 ? 0 : 0.35 + 3.6 * Math.abs(dz) + 1.2 * Math.abs(yaw);
      if (st.out == null) st.out = false;
      if (room < need * 0.45) st.out = true; else if (room > need) st.out = false;
      const vx = st.out ? 0.5 : clamp(0.9 * dx, -0.8, 0.4);
      const slide = clamp(dz * 1.4, -0.34, 0.34) * Math.abs(st.vx);
      return { vx, vz: slide, wz: clamp(-1.4 * yaw, -0.4, 0.4) * (Math.abs(st.vx) > 0.05 || Math.abs(yaw) > 0.2 ? 1 : 0.4) };
    }
    function load(dir) { if (st.load && !st.load.dir) { st.load.dir = dir; st.load.done = null; } }

    function observe(bq, vf, vr, w, up, bx) {
      st.speed = vf; st.side = vr; st.yawRate = w.y;
      st.pitch = Math.asin(clamp(bx.y, -1, 1));
      st.roll = Math.asin(clamp(-rotate(bq, Z).y, -1, 1));
      st.tilt = Math.acos(clamp(up.y, -1, 1));
      if (st.tilt > 1.0) st.fallen = true;
    }

    // ---------- 안전벨트 ----------
    function straps() {
      if (!settings.strapped || st.patientOff) return;
      const bp = R.base.translation(), bq = R.base.rotation(), ax = rotate(bq, Z);
      const turn = (b) => { const x = rotate(b.rotation(), X), u = rotate(bq, X); return -Math.atan2(dot(cross(u, x), ax), dot(u, x)); };
      const back = turn(R.back), foot = turn(R.foot);
      for (const s of patient.list) {
        if (!s.strap) continue;
        const own = R[s.on], dn = mul(rotate(own.rotation(), Y), -1);
        const p = s.body.translation(), goal = add(bp, rotate(bq, bodyPlace(s, back, foot).p));
        const rv = sub(s.body.linvel(), add(own.linvel(), cross(own.angvel(), sub(p, own.worldCom()))));
        const kk = 420 * s.m, cc = 14 * s.m; // 분절 질량에 비례시켜 체중이 바뀌어도 같은 느낌
        const F = add(add(mul(sub(goal, p), kk), mul(rv, -cc)), mul(dn, s.m * 5));
        s.body.addForce(F, true);
        own.addForceAtPoint(mul(F, -1), p, true);
      }
    }

    // ---------- 계측 ----------
    // 가슴 가속도를 25 Hz 저역통과한 뒤 2초 실효값을 낸다
    function measure() {
      const cv = patient.segs.chest.body.linvel(), hubs = R.legs.map((L) => L.wheel.linvel().y);
      if (st.prev) {
        const a = mul(sub(cv, st.prev.cv), 1 / DT), k = DT * 2 * Math.PI * 25 / (1 + DT * 2 * Math.PI * 25);
        st.chestA = add(st.chestA, mul(sub(a, st.chestA), k));
        st.chestA2 = add(st.chestA2, mul(sub(st.chestA, st.chestA2), k));
        st.acc = len(st.chestA2);
        const e = DT / 2;
        // 처음 태울 때 자리 잡는 충격은 뺀다
        st.rms2 += ((st.t < 0.7 ? 0 : st.acc * st.acc) - st.rms2) * e;
        st.accRms = Math.sqrt(st.rms2);
        let h2 = 0;
        st.hubF = st.hubF || [0, 0, 0, 0]; st.hubG = st.hubG || [0, 0, 0, 0];
        hubs.forEach((v, i) => {
          const ha = (v - st.prev.hubs[i]) / DT;
          st.hubF[i] += (ha - st.hubF[i]) * k; st.hubG[i] += (st.hubF[i] - st.hubG[i]) * k;
          h2 += st.hubG[i] ** 2 / 4;
        });
        st.hubA2 += (h2 - st.hubA2) * e;
        st.hubRms = Math.sqrt(st.hubA2);
        if (st.t > 1) {
          const T = st.trip;
          T.t += DT; T.dist += Math.hypot(st.speed, st.side) * DT;
          T.sum2 += st.acc * st.acc; T.n++;
          T.peak = Math.max(T.peak, st.acc); T.maxTilt = Math.max(T.maxTilt, st.tilt);
        }
      }
      st.prev = { cv, hubs };
      const pel = patient.segs.pelvis, d = sub(pel.body.translation(), R.base.translation());
      if (!st.patientOff && (len(d) > 0.9 || dot(d, rotate(R.base.rotation(), Y)) < 0.1)) st.patientOff = true;
    }

    function step(cmd) {
      for (const b of R.bodies) { b.resetForces(true); b.resetTorques(true); }
      for (const s of patient.list) s.body.resetForces(true);
      if (st.fallen) {
        for (const L of R.legs) L.wheelJoint.configureMotorVelocity(0, 20);
        st.speed = dot(R.base.linvel(), rotate(R.base.rotation(), X));
      } else if (st.load) loading();
      else control(st.dock ? docking() : cmd);
      straps();
      world.step();
      st.t += DT;
      measure();
    }

    // 바퀴와 지면 사이의 실제 접촉력. 화면 갱신 때만 부른다
    function contacts() {
      for (const L of R.legs) {
        let sum = 0;
        world.contactPairsWith(L.tire, (other) => {
          world.contactPair(L.tire, other, (m) => {
            for (let i = 0; i < m.numContacts(); i++) sum += m.contactImpulse(i);
          });
        });
        L.load = sum / DT;
      }
    }

    function push(dv) { // 옆에서 미는 외란 (N·s)
      const r = rotate(R.base.rotation(), Z);
      R.base.applyImpulse(mul(r, dv), true);
    }
    function set(key, value) {
      settings[key] = value;
      if (key === 'mu') R.legs.forEach((L) => L.tire.setFriction(value));
      if (key === 'patientMass') {
        patient.mass = value;
        patient.list.forEach((s) => { s.m = value * s.frac; s.col.setMass(s.m); });
      }
      if (key === 'robot') { settings.height = ROBOTS[value].height; reset(); }
      if (key === 'form' && st.load) settings.form = 'bed';
    }

    reset(options && options.pose);
    return {
      DT, world, settings, state: st, props, step, reset, load, dock, resetProps, resetTrip, contacts, push, set,
      get robot() { return R; }, get patient() { return patient; }, rotate,
    };
  }

  // ---------- 자율주행: 모퉁이를 둥글린 길을 따라가는 순수 추종 ----------
  // 꺾이는 점마다 원호에 가까운 곡선을 넣고, 굽은 정도에 맞춰 미리 속도를 줄인다
  function smoothPath(path, i0, from) {
    const P = path.slice(i0).map(([x, z, v, form], k) => ({ x, z, v, form, i: i0 + k }));
    P.unshift({ ...from, v: P[0] ? P[0].v : 1, form: P[0] && P[0].form, i: i0 });
    const out = [], step = 0.2;
    const put = (x, z, q) => { const l = out[out.length - 1]; if (!l || Math.hypot(x - l.x, z - l.z) > 0.02) out.push({ x, z, v: q.v, form: q.form, i: q.i }); };
    const line = (a, b, q) => { const l = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.ceil(l / step)); for (let k = 1; k <= n; k++) put(a.x + (b.x - a.x) * k / n, a.z + (b.z - a.z) * k / n, q); };
    if (P.length < 2) return out;
    let at = P[0]; put(at.x, at.z, P[1]);
    for (let k = 1; k < P.length; k++) {
      const p = P[k], q = P[k + 1];
      if (!q) { line(at, p, p); break; }
      const l1 = Math.hypot(p.x - P[k - 1].x, p.z - P[k - 1].z), l2 = Math.hypot(q.x - p.x, q.z - p.z);
      const u = { x: (p.x - P[k - 1].x) / (l1 || 1), z: (p.z - P[k - 1].z) / (l1 || 1) }, w = { x: (q.x - p.x) / (l2 || 1), z: (q.z - p.z) / (l2 || 1) };
      const bend = Math.acos(clamp(u.x * w.x + u.z * w.z, -1, 1));
      if (bend < 0.05) { line(at, p, p); at = p; continue; }
      const t = Math.min(3, l1 / 2, l2 / 2), a = { x: p.x - u.x * t, z: p.z - u.z * t }, b = { x: p.x + w.x * t, z: p.z + w.z * t };
      line(at, a, p);
      const n = Math.max(3, Math.ceil(t * 1.7 / step));
      for (let m = 1; m <= n; m++) { const s = m / n, c = 1 - s; put(c * c * a.x + 2 * c * s * p.x + s * s * b.x, c * c * a.z + 2 * c * s * p.z + s * s * b.z, s < 0.5 ? p : q); }
      at = b;
    }
    let s = 0;
    out.forEach((o, k) => {
      if (k) s += Math.hypot(o.x - out[k - 1].x, o.z - out[k - 1].z);
      o.s = s;
      const a = out[Math.max(0, k - 2)], b = out[Math.min(out.length - 1, k + 2)];
      const h1 = Math.atan2(o.z - a.z, o.x - a.x), h2 = Math.atan2(b.z - o.z, b.x - o.x), l = (Math.hypot(o.x - a.x, o.z - a.z) + Math.hypot(b.x - o.x, b.z - o.z)) / 2;
      const c = k > 1 && k < out.length - 2 ? Math.abs(wrap(h2 - h1)) / (l || 1) : 0;
      o.v = Math.min(o.v, Math.sqrt(0.75 / Math.max(c, 0.05)));
    });
    if (out.length) out[out.length - 1].v = 0.12;
    for (let k = out.length - 2; k >= 0; k--) o2(out, k);
    return out;
    function o2(L, k) { L[k].v = Math.min(L[k].v, Math.sqrt(L[k + 1].v ** 2 + 2 * 0.55 * (L[k + 1].s - L[k].s))); }
  }
  function createPilot(COURSE) {
    let i = 0, path = COURSE.path, pts = null, at = 0, form = 'bed', arrived = false;
    const stop = { vx: 0, wz: 0, vz: 0, brake: false };
    return {
      get index() { return i; },
      goto(k, other) { i = k; path = other || COURSE.path; pts = null; arrived = false; },
      get path() { return path; },
      get done() { return arrived || i >= path.length; },
      // 길에 자세가 정해지지 않은 곳에서 쓸 자세: 들것 또는 의자
      get form() { return form; }, set form(f) { form = f === 'chair' ? 'chair' : 'bed'; },
      command(sim) {
        const p = sim.robot.base.translation(), yaw = sim.state.yaw;
        if (this.done) return stop;
        if (!pts || Math.hypot(pts[at].x - p.x, pts[at].z - p.z) > 2.5) { pts = smoothPath(path, i, { x: p.x, z: p.z }); at = 0; }
        for (let k = at, best = 1e9; k < pts.length && pts[k].s < pts[at].s + 1.5; k++) { const d = Math.hypot(pts[k].x - p.x, pts[k].z - p.z); if (d < best) { best = d; at = k; } }
        const here = pts[at], end = pts[pts.length - 1];
        i = here.i;
        if (end.s - here.s < 0.3) { arrived = true; i = path.length; return stop; }
        const need = here.form || form;
        // 이 구간에 맞는 자세가 아니면 멈춰서 바꾼다
        if (sim.settings.form !== need) { if (Math.abs(sim.state.speed) < 0.1) sim.set('form', need); return stop; }
        if (sim.state.moving) return stop;
        const ahead = 0.9 + 0.45 * Math.abs(sim.state.speed);
        let k = at; while (k < pts.length - 1 && pts[k].s < here.s + ahead) k++;
        const dx = pts[k].x - p.x, dz = pts[k].z - p.z, far = Math.max(0.5, Math.hypot(dx, dz)), err = wrap(Math.atan2(-dz, dx) - yaw);
        if (Math.abs(err) > 0.8) return { vx: 0, wz: clamp(err, -0.6, 0.6), vz: 0, brake: false }; // 크게 틀어졌으면 제자리에서 먼저 돈다
        const vx = here.v * clamp(1.3 - Math.abs(err), 0.4, 1), v = Math.max(0.25, Math.abs(sim.state.speed));
        return { vx, wz: clamp(2 * v * Math.sin(err) / far, -0.8, 0.8), vz: 0, brake: false };
      },
    };
  }

  root.SIM = { createSim, createPilot, ROBOTS, FORMS, LEGS, BODY, DECK, TRACK, ROLLER, PIVOT, HIP, DT };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.SIM;
})(typeof globalThis !== 'undefined' ? globalThis : this);
