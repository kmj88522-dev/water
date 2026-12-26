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
  // 다리는 모두 가운데 마디에 달려 있어 앞뒤 마디가 자유롭게 접힌다. 다리 끝에 조향 포크가 있고 바퀴는 그 아래 달린다.
  const ROBOTS = {
    unitree: { // 유니트리 B2-W 형식을 키운 구성
      name: '유니트리형', L1: 0.42, L2: 0.42, wheelR: 0.21, wheelW: 0.11,
      mass: { base: 66, back: 13, foot: 8, thigh: 8, calf: 3.5, ankle: 2.2, fork: 2.2, wheel: 6 },
      tauWheel: 260, tauLeg: 900, height: 0.62,
    },
    atlas: { // 아틀라스의 회전 관절 다리를 네 개 단 구성
      name: '아틀라스형', L1: 0.43, L2: 0.43, wheelR: 0.21, wheelW: 0.11,
      mass: { base: 72, back: 13, foot: 8, thigh: 9, calf: 4, ankle: 2.4, fork: 2.4, wheel: 6 },
      tauWheel: 280, tauLeg: 1000, height: 0.62,
    },
  };
  const LEGS = ['앞왼쪽', '앞오른쪽', '뒤왼쪽', '뒤오른쪽'];
  const HIP = { front: 0.4, rear: -0.26, z: 0.385 };
  const FORK = 0.26; // 바퀴 축에서 포크 머리(발목)까지
  const DECK = 0.21; // 차체 원점(고관절 높이)에서 매트리스 윗면까지
  // 세 마디를 잇는 두 관절. 매트리스 높이의 옆면에 있어 환자의 허리와 무릎이 접히는 자리와 맞는다
  const PIVOT = { back: [-0.22, DECK + 0.07], foot: [0.46, DECK + 0.05] };
  const KNEE_X = [0.46, DECK + 0.07], WAIST = [-0.22, DECK + 0.09];
  const RAD = Math.PI / 180;

  // 자세. H는 바퀴 축에서 고관절까지 높이, half는 앞뒤 바퀴 간격의 절반, cx는 그 중심
  const FORMS = {
    bed: { name: '들것', half: 0.68, cx: 0, back: 0, foot: 0, vmax: 9 },
    chair: { name: '의자', H: 0.15, half: 0.56, cx: 0.07, back: 70 * RAD, foot: 72 * RAD, vmax: 1.4 },
    low: { name: '저상', H: -0.07, half: 1.02, cx: 0.075, back: 0, foot: 0, vmax: 0.7 },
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

  // 구급차 바닥 끝(edge)과 높이(deck)에 맞춘 적재 순서. x는 차체 원점, y는 고관절 높이(절대값)
  // r은 머리 쪽 바퀴, f는 발 쪽 바퀴의 [차체에서 본 x, 절대 높이]
  function loadPlan({ edge: E, deck: D, end }) {
    const g = 0.21, y = D + 0.083, up = D + g + 0.03, dk = D + g;
    const keys = [
      { x: E + 1.3, y: y + 0.04, r: [-0.66, g], f: [0.66, g] },
      { x: E + 0.84, y: y + 0.04, r: [-0.5, g], f: [0.7, g] },
      { x: E + 0.84, y, r: [-0.5, g], f: [0.7, g] },
      { x: E + 0.84, y, r: [-0.56, y + 0.02], f: [0.7, g] },
      { x: E + 0.84, y, r: [-0.56, up], f: [0.7, g] },
      { x: E + 0.55, y, r: [-0.8, up], f: [0.7, g] },
      { x: E + 0.55, y, r: [-0.8, dk], f: [0.7, g] },
      { x: E - 0.5, y, r: [-0.8, dk], f: [0.78, g] },
      { x: E - 0.5, y, r: [-0.8, dk], f: [0.78, y + 0.03] },
      { x: E - 0.5, y, r: [-0.8, dk], f: [0.82, up] },
      { x: end, y, r: [-0.8, dk], f: [0.9, up] },
      { x: end, y, r: [-0.8, dk], f: [0.9, dk] },
    ];
    const H = 'hold', P = 'press', A = 'air';
    const on = [[H, H], [H, H], [A, H], [A, H], [A, H], [A, H], [P, H], [P, A], [P, A], [P, A], [P, A]];
    // [실을 때, 내릴 때] 안내 문구
    const names = [['차 뒤에 맞추기', '차에서 물러나기'], ['보조 바퀴를 차 바닥에 얹기', '네 바퀴로 서기'], ['머리 쪽 다리 접기', '머리 쪽 다리 펴기'], ['머리 쪽 다리 접기', '머리 쪽 다리 펴기'],
      ['밀어 넣기', '끌어내기'], ['머리 쪽 바퀴를 차 바닥에 딛기', '머리 쪽 바퀴 들기'], ['발 쪽 다리로 밀어 넣기', '발 쪽 다리로 받치며 나오기'], ['발 쪽 다리 접기', '발 쪽 다리 펴기'], ['발 쪽 다리 접기', '발 쪽 다리 펴기'],
      ['안으로 굴러가기', '밖으로 굴러가기'], ['바닥에 고정', '고정 풀기']];
    return { keys, on, names };
  }

  function createSim(RAPIER, COURSE, options) {
    const world = new RAPIER.World(V(0, -G, 0));
    world.timestep = DT;
    world.numSolverIterations = 8;

    const settings = {
      robot: 'unitree', form: 'bed', patientMass: 75, strapped: true, active: true, lean: true, skid: false,
      height: 0.62, mu: 1, vmax: 2, ...options,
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
    // 고관절에서 본 발목 위치(x, y)에 맞는 허벅지 각과 무릎 각
    function legIK(cfg, x, y, bend) {
      const d = clamp(Math.hypot(x, y), 0.22, cfg.L1 + cfg.L2 - 0.005);
      const b = Math.acos(d / 2 / cfg.L1);
      return [Math.atan2(x, -y) - bend * b, bend * 2 * b];
    }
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
      onBase(0.31, 0.075, 0.17, 0.08, 0.005, 0, M.base - 8, 0.4);
      onBase(0.33, 0.035, 0.3, 0.115, DECK - 0.035, 0, 6, 0.9);
      onBack(0.365, 0.035, 0.3, -0.615, DECK - 0.035, 0, M.back - 3, 0.9);
      onFoot(0.265, 0.035, 0.3, 0.725, DECK - 0.035, 0, M.foot - 2, 0.9);
      onFoot(0.012, 0.07, 0.28, 0.99, DECK + 0.05, 0, 1, 0.4);   // 발판
      onBack(0.012, 0.035, 0.28, -0.99, DECK + 0.005, 0, 1, 0.4);  // 머리판
      for (const s of [-1, 1]) {                                 // 옆 난간
        onBase(0.2, 0.06, 0.012, 0.08, DECK + 0.07, s * 0.312, 1, 0.4);
        onBack(0.2, 0.06, 0.012, -0.5, DECK + 0.07, s * 0.312, 0.5, 0.4);
      }
      // 구급차 바닥에 얹혀 굴러 들어가는 보조 바퀴. 거의 마찰이 없는 원통으로 다룬다
      const roller = (body, ox, oy, x, y, rad) => world.createCollider(
        solid(RAPIER.ColliderDesc.capsule(0.13, rad).setRotation(qaxis(X, Math.PI / 2)).setTranslation(x - ox, y - oy, 0), 0.5, GRP.base, GRP.world, 0.02)
          .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply), body);
      roller(back, bx, by, -0.93, -0.025, 0.06);
      roller(base, 0, 0, -0.18, -0.045, 0.04);
      roller(base, 0, 0, 0.34, -0.045, 0.04);
      const backJoint = revolute(base, back, V(bx, by, 0), O, Z), footJoint = revolute(base, foot, V(lx, ly, 0), O, Z);
      backJoint.setLimits(-1.4, 0.03); footJoint.setLimits(-1.5, 0.03);

      const legs = [];
      for (let i = 0; i < 4; i++) {
        const front = i < 2, side = i % 2 ? 1 : -1, bend = front ? -1 : 1; // 앞무릎은 앞으로, 뒷무릎은 뒤로
        const hip = V(front ? HIP.front : HIP.rear, 0, side * HIP.z);
        const hx = (front ? stance.front : stance.rear) - hip.x, hy = (stance.hubY ?? -stance.H) + FORK;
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
        link('thigh', hip, qaxis(Z, q1), Z, M.thigh, V(0, -cfg.L1 * 0.42, 0), RAPIER.ColliderDesc.capsule(cfg.L1 / 2 - 0.07, 0.05), GRP.world);
        pa = V(0, -cfg.L1, 0);
        const kj = link('calf', kneeAt, qaxis(Z, q1 + knee), Z, M.calf, V(0, -cfg.L2 * 0.4, 0), RAPIER.ColliderDesc.capsule(cfg.L2 / 2 - 0.08, 0.035), GRP.world);
        if (bend > 0) kj.setLimits(0.2, 2.8); else kj.setLimits(-2.8, -0.2);
        pa = V(0, -cfg.L2, 0);
        // 발목: 종아리가 기울어도 조향축을 곧게 세운다
        leg.ankleJoint = link('ankle', topAt, I, Z, M.ankle, O, RAPIER.ColliderDesc.ball(0.05), 0);
        pa = O;
        leg.steerJoint = link('fork', topAt, I, Y, M.fork, V(0, -0.1, 0), RAPIER.ColliderDesc.ball(0.05), 0);
        const b = make(add(topAt, V(0, -FORK, 0)), I, 'wheel'), edge = 0.035;
        leg.tire = world.createCollider(solid(
          RAPIER.ColliderDesc.roundCylinder(cfg.wheelW / 2 - edge, cfg.wheelR - edge, edge).setRotation(qaxis(X, Math.PI / 2)),
          M.wheel, GRP.wheel, GRP.world, settings.mu)
          .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply), b);
        leg.wheelJoint = revolute(parent, b, V(0, -FORK, 0), O, Z);
        leg.links.push({ body: b, mass: M.wheel, com: O });
        leg.wheel = b;
        legs.push(leg);
      }
      return { cfg, base, back, foot, backJoint, footJoint, legs, bodies };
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
        stance = { ...stance, H: q.y - cfg.wheelR, front: q.f[0], rear: q.r[0], hubY: q.r[1] - q.y };
        st.load = { k, u: 0, dir: 0 };
      }
      R = buildRobot(cfg, at, stance);
      patient = buildPatient(settings.patientMass, stance);
      Object.assign(st, { H: stance.H, half: (stance.front - stance.rear) / 2, cx: (stance.front + stance.rear) / 2, back: stance.back, foot: stance.foot });
      pose = at;
      Object.assign(st, {
        t: 0, vx: 0, vz: 0, wz: 0, ax: 0, az: 0, aw: 0, posErr: 0, headRef: pose.yaw,
        hubYv: 0, comShift: V(0, 0, 0), pitch: 0, roll: 0, speed: 0, fallen: false, patientOff: false,
        prev: null, chestA: V(0, 0, 0), chestA2: V(0, 0, 0), acc: 0, accRms: 0, rms2: 0, hubA2: 0, hubRms: 0, slope: 0, yaw: pose.yaw,
        power: 0, 
      });
      resetTrip();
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
      const turnMax = skid ? 0.45 : 1.1;
      let tx = clamp(cmd.vx, -vmax, vmax), tz = skid ? 0 : clamp(cmd.vz || 0, -1, 1), tw = clamp(cmd.wz, -turnMax, turnMax);
      tw = clamp(tw, -1.6 / Math.max(0.5, Math.abs(st.vx)), 1.6 / Math.max(0.5, Math.abs(st.vx))); // 횡가속도 제한
      const amax = cmd.brake ? 2.6 : 1.3, jmax = cmd.brake ? 14 : 5;
      if (cmd.brake) tx = tz = tw = 0;
      [st.vx, st.ax] = ease(st.vx, st.ax, tx, amax, jmax);
      [st.vz, st.az] = ease(st.vz, st.az, tz, amax, jmax);
      [st.wz, st.aw] = ease(st.wz, st.aw, tw, 2.5, 14);
      st.headRef += st.wz * DT;
      let headErr = wrap(st.headRef - yaw);
      if (Math.abs(headErr) > 0.35) { headErr = Math.sign(headErr) * 0.35; st.headRef = yaw + headErr; }
      const wUse = st.wz * (skid ? 1.35 : 1) + (skid ? 4 : 2.5) * headErr;
      st.posErr = clamp(st.posErr + (st.vx - vf) * DT, -0.12, 0.12);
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
        // 가감속과 선회 때 관성력 쪽으로 살짝 기울여 환자가 밀리는 느낌을 줄인다
        const lean = settings.lean ? 0.6 : 0;
        const ux = clamp(lean * st.ax / G, -0.09, 0.09), uz = clamp(lean * (-st.vx * st.wz + st.az) / G, -0.09, 0.09);
        const want = add(add(Y, mul(fwd, ux - 0.3 * steep)), mul(right, uz));
        const e = cross(up, want);
        const eRoll = dot(e, fwd), ePitch = dot(e, right), wRoll = dot(w, fwd), wPitch = dot(w, right);
        const Ir = 30, Ip = 40 + 35 * clamp((st.half - 0.4) / 0.28, 0, 1.4);
        let mRoll = Ir * (110 * eRoll - 19 * wRoll), mPitch = Ip * (90 * ePitch - 17 * wPitch);
        // 바퀴 구동력이 무게중심 아래에 작용해 생기는 모멘트 상쇄
        const Ff = mass * st.ax, Fr = mass * (st.az - st.vx * st.wz);
        const want3 = add(mul(fwd, mRoll), mul(right, mPitch));
        const F = add(mul(fwd, Ff), mul(right, Fr));
        const Mx = want3.x + hc * F.z, Mz = want3.z - hc * F.x;
        const arms = legs.map((L) => sub(L.hub, com));
        loads = distribute(arms, Fy, Mx, Mz, 25, 2200);
      }

      // 2) 다리마다 바퀴 축에 줄 힘 3) 관절 토크
      let power = 0;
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
          const high = len0 - FORK, reach = Math.hypot(dot(rel, fwd), high), full = (cfg.L1 + cfg.L2) * 0.95, vd = dot(relV, down);
          if (reach > full && high > 0) f = Math.max(0, f - 25000 * (reach - full) - 300 * vd);
          if (reach < 0.24 && high > 0) f += 15000 * (0.24 - reach) - 600 * vd;
        } else {
          f = clamp(mass * G / 4 + 60000 * (H - len0) - 1100 * dot(relV, down), 0, 9000);
        }
        L.f = f;

        // 앞뒤 발 자리. 다리가 다 펴지면 닿는 데까지만 벌린다
        const lim = Math.sqrt(Math.max(0.0025, ((cfg.L1 + cfg.L2) * 0.93) ** 2 - (len0 - FORK) ** 2));
        const goal = clamp((L.front ? 1 : -1) * st.half + st.cx + (settings.form === 'bed' ? st.comShift.x : 0) - L.hip.x, -lim, lim);
        const outV = clamp((goal - L.tx) * 6, -0.3, 0.3);
        L.tx += outV * DT;
        const ex = L.tx - dot(rel, fwd);
        const Fx = clamp((settings.active ? 5000 : 16000) * ex - 600 * (dot(relV, fwd) - outV), -2600, 2600); // 앞뒤는 무르게 두어 턱 충격을 거른다
        const F = add(mul(fwd, Fx), mul(down, f));

        // 바퀴 속도 목표
        const arm = sub(L.hub, bp);
        const vx = vUse + outV + wUse * dot(arm, right), vz = st.vz - wUse * dot(arm, fwd);
        let roll = vx;
        if (skid) {
          // 조향축 잠금: 좌우 바퀴 속도 차로만 돌고, 바퀴는 옆으로 끌린다
          L.steer += clamp(-wrap(L.steer), -5 * DT, 5 * DT);
        } else {
          const go = Math.hypot(st.vx, st.vz) + Math.abs(st.wz) * 0.7;
          if (go < 0.04 && Math.abs(outV) > 0.02) L.steer += clamp(-wrap(L.steer), -3 * DT, 3 * DT); // 발을 벌리거나 모을 때는 똑바로
          if (go > 0.04) {
            // 조향각은 y축 회전이라 옆 방향 속도와 부호가 반대다. 90도를 넘으면 바퀴를 거꾸로 굴린다
            let d = wrap(Math.atan2(-vz, vx) - L.steer);
            if (Math.abs(d) > Math.PI / 2) d = wrap(d + Math.PI);
            L.steer += clamp(d, -5 * DT, 5 * DT);
          }
          roll = vx * Math.cos(L.steer) - vz * Math.sin(L.steer);
        }
        power += drive(L, F, roll, fwd);
      }
      st.power += (power - st.power) * 0.01;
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
      const clear = 0.53 * Math.sin(st.foot) - PIVOT.foot[1] + 0.09 - cfg.wheelR;
      const want = st.dock ? LOAD.keys[0].y - cfg.wheelR : form.H ?? settings.height, H = Math.max(want, clear);
      st.H = go(st.H, H, 0.14);
      const ready = st.H + 0.02 > 0.53 * Math.sin(form.foot) - PIVOT.foot[1] + 0.09 - cfg.wheelR;
      st.back = go(st.back, form.back, 0.42);
      st.foot = go(st.foot, ready ? form.foot : 0, 0.5);
      // 등을 세우거나 다리를 내리는 동안에는 넓게 디딘다
      const folding = Math.abs(st.back - form.back) > 0.25;
      st.half = go(st.half, folding ? Math.max(0.6, form.half) : form.half, 0.2);
      st.cx = go(st.cx, form.cx, 0.1);
      st.moving = Math.abs(st.H - want) > 0.02 || Math.abs(st.back - form.back) > 0.02 || Math.abs(st.foot - form.foot) > 0.02 || Math.abs(st.half - form.half) > 0.03;
      fold();
    }
    function fold() {
      R.backJoint.configureMotor(-st.back, 0, 9000, 500);
      R.footJoint.configureMotor(-st.foot, 0, 5000, 250);
    }

    // ---------- 구급차에 싣고 내리기 ----------
    // 열쇠 자세를 차례로 잇는다. 거꾸로 따라가면 내리기가 된다.
    // on: 각 구간에서 뒷다리(머리 쪽)와 앞다리(발 쪽)의 역할. hold는 높이를 떠받침, press는 바퀴를 눌러 굴림, air는 접어서 듦
    function loading() {
      const L = st.load, K = LOAD.keys;
      const base = R.base, bq = base.rotation(), bp = base.translation(), bx = rotate(bq, X), up = rotate(bq, Y), w = base.angvel(), vb = base.linvel();
      const n = Math.hypot(bx.x, bx.z) || 1, fwd = V(bx.x / n, 0, bx.z / n), right = V(-fwd.z, 0, fwd.x), yaw = Math.atan2(-fwd.z, fwd.x);
      const vf = dot(vb, fwd), vr = dot(vb, right);
      // 진행: 몸이 목표를 잘 따라올 때만 다음으로 간다
      let i = Math.min(L.k, K.length - 2);
      if (L.dir) {
        const a = K[i], b = K[i + 1];
        const T = Math.max(0.7, Math.abs(b.x - a.x) / 0.3, Math.abs(b.y - a.y) / 0.08, Math.hypot(b.r[0] - a.r[0], b.r[1] - a.r[1]) / 0.32, Math.hypot(b.f[0] - a.f[0], b.f[1] - a.f[1]) / 0.32);
        if ((L.err || 0) < 0.07) L.u += L.dir * DT / T;
        if (L.u >= 1) { if (L.k < K.length - 2) { L.k++; L.u = 0; } else { L.k = K.length - 2; L.u = 1; L.dir = 0; L.done = 'in'; } }
        if (L.u < 0) { if (L.k > 0) { L.k--; L.u = 1; } else { L.k = 0; L.u = 0; L.dir = 0; L.done = 'out'; } }
        i = Math.min(L.k, K.length - 2);
      } else if (L.k > K.length - 2) { L.k = K.length - 2; L.u = 1; }
      const a = K[i], b = K[i + 1], s = L.u * L.u * (3 - 2 * L.u), mix = (p, q) => p + (q - p) * s;
      const x = mix(a.x, b.x), y = mix(a.y, b.y), on = LOAD.on[i];
      const vGoal = L.x == null ? 0 : (x - L.x) / DT; L.x = x;
      L.name = LOAD.names[i][L.dir < 0 ? 1 : 0];
      st.H = y - R.cfg.wheelR; st.back = st.foot = 0; fold();

      const dz = COURSE.amb.z - bp.z;
      const v = clamp(vGoal + 2.5 * (x - bp.x), -0.5, 0.5), wz = clamp(-1.6 * yaw, -0.3, 0.3), vz = clamp(1.2 * dz, -0.12, 0.12);
      let err = Math.abs(x - bp.x), power = 0;
      for (const g of R.legs) {
        g.hub = g.wheel.translation(); g.hubV = g.wheel.linvel(); g.hipW = add(bp, rotate(bq, g.hip));
        const m = on[g.front ? 1 : 0], A = g.front ? a.f : a.r, B = g.front ? b.f : b.r;
        let tx = mix(A[0], B[0]) - g.hip.x; const ty = mix(A[1], B[1]);
        
        const hipV = add(vb, cross(w, sub(g.hipW, base.worldCom()))), relV = sub(g.hubV, hipV), rel = sub(g.hub, g.hipW);
        // 주행에서 넘어온 순간의 발 자리와 하중에서 시작해 부드럽게 잇는다
        if (g.txl == null) { g.shift = dot(rel, fwd) - tx; g.integ = g.f || null; }
        g.shift *= 1 - 4 * DT; tx += g.shift;
        const outV = g.txl == null ? 0 : (tx - g.txl) / DT; g.txl = g.tx = tx;
        const Fx = clamp(20000 * (tx - dot(rel, fwd)) - 1300 * (dot(relV, fwd) - outV), -2600, 2600);
        if (g.integ == null) g.integ = L.k === 0 ? 640 : 0;
        let Fy;
        if (m === 'air') {
          g.integ *= 1 - 3.5 * DT; // 받치던 하중을 서서히 넘긴 뒤 접는다
          Fy = clamp(9000 * (ty - g.hub.y) - 320 * g.hubV.y, -1500, 1500) - g.integ;
          err = Math.max(err, Math.abs(ty - g.hub.y), Math.abs(tx - dot(rel, fwd)));
        } else if (m === 'press') { g.integ += (190 - g.integ) * 3.5 * DT; Fy = -g.integ + clamp(-1500 * (g.hub.y - ty), -200, 0); }
        else {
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
      if (L.done === 'out') { // 땅에 완전히 내려섰으면 보통 주행으로 넘긴다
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
      // 옆으로 어긋난 채 너무 가까우면 먼저 옆으로 맞춘다
      const near = Math.abs(dz) > 0.25 || Math.abs(yaw) > 0.25 ? Math.max(dx, 0.7 + dx) : dx, c = Math.cos(yaw), s = Math.sin(yaw);
      const vx = clamp(0.9 * (dx < 0 ? Math.min(0, near) : dx), -0.9, 0.5), vz = clamp(1.1 * dz, -0.5, 0.5);
      return { vx: vx * c - vz * s, vz: vx * s + vz * c, wz: clamp(-1.4 * yaw, -0.5, 0.5) };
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

  // ---------- 자율주행: 경유점을 따라가는 순수 추종 ----------
  function createPilot(COURSE) {
    let i = 0, path = COURSE.path;
    return {
      get index() { return i; },
      goto(k, other) { i = k; path = other || COURSE.path; },
      get path() { return path; },
      get done() { return i >= path.length; },
      command(sim) {
        const p = sim.robot.base.translation(), yaw = sim.state.yaw;
        while (i < path.length) {
          const [x, z] = path[i], prev = i ? path[i - 1] : [p.x - 1, p.z];
          const ux = x - prev[0], uz = z - prev[1], l = Math.hypot(ux, uz) || 1;
          const along = ((x - p.x) * ux + (z - p.z) * uz) / l; // 구간 방향으로 남은 거리
          if (along < 0.35) i++; else break;
        }
        if (i >= path.length) return { vx: 0, wz: 0, vz: 0, brake: false };
        const [x, z, v, form = 'bed'] = path[i], a = i ? path[i - 1] : [p.x, p.z];
        // 이 구간에 맞는 자세가 아니면 멈춰서 바꾼다
        if (sim.settings.form !== form) { if (Math.abs(sim.state.speed) < 0.1) sim.set('form', form); return { vx: 0, wz: 0, vz: 0, brake: false }; }
        if (sim.state.moving) return { vx: 0, wz: 0, vz: 0, brake: false };
        // 구간 선 위에서 앞쪽 1.6 m 지점을 조준한다
        const ux = x - a[0], uz = z - a[1], l = Math.hypot(ux, uz) || 1;
        const s = clamp(((p.x - a[0]) * ux + (p.z - a[1]) * uz) / l + 1.6, 0, l + 1.2);
        const gx = a[0] + ux / l * s, gz = a[1] + uz / l * s;
        const err = wrap(Math.atan2(-(gz - p.z), gx - p.x) - yaw);
        const last = i === path.length - 1 ? clamp(Math.hypot(x - p.x, z - p.z) * 0.8, 0.15, 9) : 9;
        const slow = clamp(1.25 - Math.abs(err) * 1.5, 0.12, 1);
        return { vx: Math.min(v, last) * slow, wz: clamp(err * 1.8, -0.9, 0.9), vz: 0, brake: false };
      },
    };
  }

  root.SIM = { createSim, createPilot, ROBOTS, FORMS, LEGS, BODY, DECK, FORK, PIVOT, HIP, DT };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.SIM;
})(typeof globalThis !== 'undefined' ? globalThis : this);
