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
  const ROBOTS = {
    // 유니트리 B2-W 형식을 약 1.5배로 키운 구성. 실물에는 없는 조향축을 고관절 위에 더했다
    unitree: {
      name: '유니트리형',
      hipX: 0.64, hipZ: 0.35, L1: 0.43, L2: 0.43, wheelR: 0.21, wheelW: 0.11,
      knee: [1, 1], // 앞다리, 뒷다리 모두 무릎이 뒤로 굽는다
      mass: { base: 82, yaw: 4, roll: 4, thigh: 8, calf: 3.5, wheel: 6 },
      tauWheel: 260, tauLeg: 900, height: 0.62, hMin: 0.44, hMax: 0.74,
    },
    // 아틀라스의 회전형 고관절을 네 다리에 단 구성. 앞무릎은 사람처럼 앞으로, 뒷무릎은 뒤로 굽는다
    atlas: {
      name: '아틀라스형',
      hipX: 0.68, hipZ: 0.36, L1: 0.45, L2: 0.45, wheelR: 0.21, wheelW: 0.11,
      knee: [-1, 1],
      mass: { base: 88, yaw: 4.5, roll: 4.5, thigh: 9, calf: 4, wheel: 6 },
      tauWheel: 280, tauLeg: 1000, height: 0.64, hMin: 0.46, hMax: 0.78,
    },
  };
  const LEGS = ['앞왼쪽', '앞오른쪽', '뒤왼쪽', '뒤오른쪽'];
  const DECK = 0.3; // 차체 원점(고관절 높이)에서 매트리스 윗면까지

  // 환자 분절: 매트리스 위에 다리를 앞으로 두고 눕는다. frac은 체중 비율
  const BODY = [
    { id: 'pelvis', frac: 0.18, half: [0.14, 0.09, 0.16], at: [-0.08, 0.09, 0], strap: 1 },
    { id: 'chest', frac: 0.32, half: [0.2, 0.1, 0.17], at: [-0.42, 0.1, 0], strap: 1, to: 'pelvis', joint: [-0.22, 0.09, 0], lim: [-0.15, 0.3] },
    { id: 'head', frac: 0.08, ball: 0.1, at: [-0.77, 0.11, 0], strap: 0.5, to: 'chest', joint: [-0.64, 0.1, 0], lim: [-0.2, 0.35] },
    { id: 'thighL', frac: 0.1, cap: [0.16, 0.07], at: [0.26, 0.075, -0.095], to: 'pelvis', joint: [0.04, 0.08, -0.095], lim: [-0.1, 0.6] },
    { id: 'thighR', frac: 0.1, cap: [0.16, 0.07], at: [0.26, 0.075, 0.095], to: 'pelvis', joint: [0.04, 0.08, 0.095], lim: [-0.1, 0.6] },
    { id: 'shinL', frac: 0.06, cap: [0.16, 0.05], at: [0.67, 0.06, -0.095], strap: 0.5, to: 'thighL', joint: [0.46, 0.07, -0.095], lim: [-0.8, 0.05] },
    { id: 'shinR', frac: 0.06, cap: [0.16, 0.05], at: [0.67, 0.06, 0.095], strap: 0.5, to: 'thighR', joint: [0.46, 0.07, 0.095], lim: [-0.8, 0.05] },
    { id: 'armL', frac: 0.05, cap: [0.24, 0.042], at: [-0.28, 0.06, -0.225], strap: 0.3, to: 'chest', joint: [-0.55, 0.08, -0.215], lim: [-0.1, 0.5] },
    { id: 'armR', frac: 0.05, cap: [0.24, 0.042], at: [-0.28, 0.06, 0.225], strap: 0.3, to: 'chest', joint: [-0.55, 0.08, 0.215], lim: [-0.1, 0.5] },
  ];

  // 충돌 그룹: 상위 16비트는 소속, 하위 16비트는 상대
  const GRP = { world: 1, wheel: 2, link: 4, base: 8, patient: 16 };
  const groups = (own, hit) => ((own << 16) | hit) >>> 0;

  function createSim(RAPIER, COURSE, options) {
    const world = new RAPIER.World(V(0, -G, 0));
    world.timestep = DT;
    world.numSolverIterations = 8;

    const settings = {
      robot: 'unitree', patientMass: 75, strapped: true, active: true, lean: true, skid: false,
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

    let R = null;       // 로봇
    let patient = null; // 환자
    const st = {};      // 상태와 계측값

    // ---------- 로봇 조립 ----------
    function buildRobot(cfg, pose) {
      const q0 = qaxis(Y, pose.yaw);
      const H = clamp(settings.height, cfg.hMin, cfg.hMax);
      const origin = V(pose.x, (pose.y || 0) + H + cfg.wheelR + 0.01, pose.z);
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
      const I = { x: 0, y: 0, z: 0, w: 1 };
      const solid = (d, m, grp, hit, mu) => d.setMass(m).setFriction(mu).setCollisionGroups(groups(grp, hit));

      const base = make(V(0, 0, 0), I, 'base');
      const M = cfg.mass;
      const bc = (hx, hy, hz, x, y, z, m, mu) => world.createCollider(
        solid(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z), m, GRP.base, GRP.world | GRP.patient, mu), base);
      bc(0.62, 0.1, 0.17, 0, 0.03, 0, M.base - 20, 0.5);          // 몸통(배터리, 제어기)
      bc(0.98, 0.04, 0.3, 0, DECK - 0.04, 0, 14, 0.9);            // 들것과 매트리스
      for (const s of [-1, 1]) bc(0.6, 0.06, 0.012, -0.1, DECK + 0.07, s * 0.312, 2, 0.4); // 옆 난간
      bc(0.012, 0.07, 0.28, 0.99, DECK + 0.05, 0, 1, 0.4);        // 발판
      bc(0.012, 0.07, 0.28, -0.99, DECK + 0.05, 0, 1, 0.4);       // 머리판

      const revolute = (a, b, pa, pb, axis) => {
        const j = world.createImpulseJoint(RAPIER.JointData.revolute(pa, pb, axis), a, b, true);
        j.setContactsEnabled(false);
        j.configureMotorModel(RAPIER.MotorModel.ForceBased);
        return j;
      };

      const legs = [];
      for (let i = 0; i < 4; i++) {
        const front = i < 2, side = i % 2 ? 1 : -1, bend = cfg.knee[front ? 0 : 1];
        const hip = V(front ? cfg.hipX : -cfg.hipX, 0, side * cfg.hipZ);
        // 초기 자세: 바퀴 축이 고관절 바로 아래 H만큼 내려온 각도
        const c = clamp((cfg.L1 ** 2 + cfg.L2 ** 2 - H * H) / (2 * cfg.L1 * cfg.L2), -1, 1);
        const knee = bend * (Math.PI - Math.acos(c));
        const q1 = -Math.atan2(cfg.L2 * Math.sin(knee), cfg.L1 + cfg.L2 * Math.cos(knee));
        const kneeAt = add(hip, rotate(qaxis(Z, q1), V(0, -cfg.L1, 0)));
        const hubAt = add(kneeAt, rotate(qaxis(Z, q1 + knee), V(0, -cfg.L2, 0)));

        const leg = { i, side, front, bend, hip, joints: [], links: [], steer: 0, hubV: V(0, 0, 0), load: 0, f: 0 };
        let parent = base, pa = hip;
        const link = (body, joint, axis, mass, com, kind) => {
          leg.links.push({ body, mass, com });
          leg.joints.push({ joint, parent, child: body, axis, kind });
          parent = body;
        };
        {
          const b = make(hip, I, 'yaw');
          world.createCollider(solid(RAPIER.ColliderDesc.cylinder(0.06, 0.09).setTranslation(0, 0.02, 0), M.yaw, GRP.link, 0, 0.5), b);
          const j = revolute(parent, b, pa, V(0, 0, 0), Y);
          link(b, j, Y, M.yaw, V(0, 0.02, 0), 'yaw');
          leg.yaw = b; leg.yawJoint = j; pa = V(0, 0, 0);
        }
        {
          const b = make(hip, I, 'roll');
          world.createCollider(solid(RAPIER.ColliderDesc.ball(0.085).setTranslation(0, 0, 0), M.roll, GRP.link, 0, 0.5), b);
          const j = revolute(parent, b, pa, V(0, 0, 0), X);
          j.setLimits(-0.7, 0.7);
          link(b, j, X, M.roll, V(0, 0, 0), 'roll');
          leg.roll = b;
        }
        {
          const b = make(hip, qaxis(Z, q1), 'thigh');
          world.createCollider(solid(RAPIER.ColliderDesc.capsule(cfg.L1 / 2 - 0.06, 0.055).setTranslation(0, -cfg.L1 * 0.42, 0), M.thigh, GRP.link, GRP.world, 0.4), b);
          const j = revolute(parent, b, pa, V(0, 0, 0), Z);
          link(b, j, Z, M.thigh, V(0, -cfg.L1 * 0.42, 0), 'thigh');
          leg.thigh = b; pa = V(0, -cfg.L1, 0);
        }
        {
          const b = make(kneeAt, qaxis(Z, q1 + knee), 'calf');
          world.createCollider(solid(RAPIER.ColliderDesc.capsule(cfg.L2 / 2 - 0.07, 0.035).setTranslation(0, -cfg.L2 * 0.4, 0), M.calf, GRP.link, GRP.world, 0.4), b);
          const j = revolute(parent, b, pa, V(0, 0, 0), Z);
          if (bend > 0) j.setLimits(0.3, 2.5); else j.setLimits(-2.5, -0.3);
          link(b, j, Z, M.calf, V(0, -cfg.L2 * 0.4, 0), 'knee');
          leg.calf = b; pa = V(0, -cfg.L2, 0);
        }
        {
          const b = make(hubAt, I, 'wheel');
          const edge = 0.035;
          leg.tire = world.createCollider(solid(
            RAPIER.ColliderDesc.roundCylinder(cfg.wheelW / 2 - edge, cfg.wheelR - edge, edge).setRotation(qaxis(X, Math.PI / 2)),
            M.wheel, GRP.wheel, GRP.world, settings.mu)
            .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply), b);
          leg.wheelJoint = revolute(parent, b, pa, V(0, 0, 0), Z);
          leg.links.push({ body: b, mass: M.wheel, com: V(0, 0, 0) });
          leg.wheel = b;
        }
        legs.push(leg);
      }
      const massAll = M.base + 4 * ((M.yaw || 0) + M.roll + M.thigh + M.calf + M.wheel);
      return { cfg, base, legs, bodies, mass: massAll };
    }

    // ---------- 환자 조립 ----------
    function buildPatient(mass) {
      const bp = R.base.translation(), bq = R.base.rotation();
      const segs = {}, list = [];
      for (const s of BODY) {
        const local = V(s.at[0], DECK + s.at[1] + 0.004, s.at[2]);
        const p = add(bp, rotate(bq, local));
        const b = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(p.x, p.y, p.z).setRotation(bq)
          .setCanSleep(false).setAngularDamping(0.6).setLinearDamping(0.02));
        let d;
        if (s.half) d = RAPIER.ColliderDesc.roundCuboid(s.half[0] - 0.03, s.half[1] - 0.03, s.half[2] - 0.03, 0.03);
        else if (s.ball) d = RAPIER.ColliderDesc.ball(s.ball);
        else d = RAPIER.ColliderDesc.capsule(s.cap[0], s.cap[1]).setRotation(qaxis(Z, Math.PI / 2));
        const m = mass * s.frac;
        const col = world.createCollider(d.setMass(m).setFriction(0.7).setCollisionGroups(groups(GRP.patient, GRP.world | GRP.base)), b);
        const seg = { ...s, body: b, col, local, m };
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
      R = buildRobot(cfg, pose);
      patient = buildPatient(settings.patientMass);
      Object.assign(st, {
        t: 0, vx: 0, vz: 0, wz: 0, ax: 0, az: 0, aw: 0, posErr: 0, headRef: pose.yaw,
        hubYv: 0, comShift: V(0, 0, 0), pitch: 0, roll: 0, speed: 0, fallen: false, patientOff: false,
        prev: null, chestA: V(0, 0, 0), chestA2: V(0, 0, 0), acc: 0, accRms: 0, rms2: 0, hubA2: 0, hubRms: 0, yaw: pose.yaw, height: settings.height,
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
      const vmax = settings.vmax, skid = settings.skid;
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

      st.height += clamp(settings.height - st.height, -0.12 * DT, 0.12 * DT);
      const H = clamp(st.height, cfg.hMin, cfg.hMax);

      // 1) 필요한 힘과 모멘트
      let loads;
      const hc = com.y - (meanY - cfg.wheelR);
      if (settings.active) {
        const ay = 30 * (meanY + H - bp.y) + 10 * (st.hubYv - vb.y);
        const Fy = mass * (G + clamp(ay, -5, 7));
        // 가감속과 선회 때 관성력 쪽으로 살짝 기울여 환자가 밀리는 느낌을 줄인다
        const lean = settings.lean ? 0.6 : 0;
        const ux = clamp(lean * st.ax / G, -0.09, 0.09), uz = clamp(lean * (-st.vx * st.wz + st.az) / G, -0.09, 0.09);
        const want = add(add(Y, mul(fwd, ux)), mul(right, uz));
        const e = cross(up, want);
        const eRoll = dot(e, fwd), ePitch = dot(e, right), wRoll = dot(w, fwd), wPitch = dot(w, right);
        const Ir = 30, Ip = 75;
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
          const over = len0 - (cfg.L1 + cfg.L2) * 0.93, under = cfg.hMin * 0.72 - len0;
          if (over > 0) f = Math.max(0, f - 25000 * over - 300 * dot(relV, down));
          if (under > 0) f += 40000 * under - 600 * dot(relV, down);
        } else {
          f = clamp(mass * G / 4 + 60000 * (H - len0) - 1100 * dot(relV, down), 0, 9000);
        }
        L.f = f;

        const outX = st.comShift.x, outZ = st.comShift.z;
        const ex = outX - dot(rel, fwd), ez = outZ - dot(rel, right);
        const Fx = clamp((settings.active ? 5000 : 16000) * ex - 600 * dot(relV, fwd), -2600, 2600); // 앞뒤는 무르게 두어 턱 충격을 거른다
        const Fz = clamp(16000 * ez - 620 * dot(relV, right), -2600, 2600);
        const F = add(add(mul(fwd, Fx), mul(right, Fz)), mul(down, f));

        // 바퀴 속도 목표
        const arm = sub(L.hub, bp);
        const vx = vUse + wUse * dot(arm, right), vz = st.vz - wUse * dot(arm, fwd);
        let roll = vx;
        if (skid) {
          // 조향축 잠금: 좌우 바퀴 속도 차로만 돌고, 바퀴는 옆으로 끌린다
          L.steer += clamp(-wrap(L.steer), -5 * DT, 5 * DT);
        } else {
          if (Math.hypot(st.vx, st.vz) + Math.abs(st.wz) * 0.7 > 0.04) {
            // 조향각은 y축 회전이라 옆 방향 속도와 부호가 반대다. 90도를 넘으면 바퀴를 거꾸로 굴린다
            let d = wrap(Math.atan2(-vz, vx) - L.steer);
            if (Math.abs(d) > Math.PI / 2) d = wrap(d + Math.PI);
            L.steer += clamp(d, -5 * DT, 5 * DT);
          }
          roll = vx * Math.cos(L.steer) - vz * Math.sin(L.steer);
        }
        L.yawJoint.configureMotor(L.steer, 0, 3200, 130);

        const axle = rotate(L.calf.rotation(), Z);
        const spin = dot(sub(L.wheel.angvel(), L.calf.angvel()), axle);
        const Kv = 60, target = -roll / cfg.wheelR;
        const tau = clamp(Kv * (target - spin), -cfg.tauWheel, cfg.tauWheel);
        L.wheelJoint.configureMotorVelocity(spin + tau / Kv, Kv);
        L.tau = tau;
        power += Math.abs(tau * spin);

        for (let j = 0; j < L.joints.length; j++) {
          const J = L.joints[j];
          if (J.kind === 'yaw') continue;
          const o = J.child.translation(), axis = rotate(J.child.rotation(), J.axis);
          let t = dot(axis, cross(sub(L.hub, o), F)) + tau * dot(axis, axle);
          // 다리 자체 무게 보상
          for (let m = j; m < L.links.length; m++) {
            const K = L.links[m];
            t += dot(axis, cross(sub(K.body.worldCom(), o), V(0, K.mass * G, 0)));
          }
          t = clamp(t, -cfg.tauLeg, cfg.tauLeg);
          const T = mul(axis, t);
          J.child.addTorque(T, true);
          J.parent.addTorque(mul(T, -1), true);
          power += Math.abs(t * dot(axis, sub(J.child.angvel(), J.parent.angvel())));
        }
      }
      st.power += (power - st.power) * 0.01;
      st.yaw = yaw;
      st.speed = vf; st.side = vr; st.yawRate = w.y;
      st.pitch = Math.asin(clamp(bx.y, -1, 1));
      st.roll = Math.asin(clamp(-rotate(bq, Z).y, -1, 1));
      st.tilt = Math.acos(clamp(up.y, -1, 1));
      st.com = com; st.mass = mass;
      if (st.tilt > 1.0) st.fallen = true;
    }

    // ---------- 안전벨트 ----------
    function straps() {
      if (!settings.strapped || st.patientOff) return;
      const bp = R.base.translation(), bq = R.base.rotation(), bc = R.base.worldCom(), bv = R.base.linvel(), bw = R.base.angvel();
      const dn = mul(rotate(bq, Y), -1);
      for (const s of patient.list) {
        if (!s.strap) continue;
        const p = s.body.translation(), goal = add(bp, rotate(bq, s.local));
        const rv = sub(s.body.linvel(), add(bv, cross(bw, sub(p, bc))));
        const kk = 420 * s.m, cc = 14 * s.m; // 분절 질량에 비례시켜 체중이 바뀌어도 같은 느낌
        const F = add(add(mul(sub(goal, p), kk), mul(rv, -cc)), mul(dn, s.m * 5));
        s.body.addForce(F, true);
        R.base.addForceAtPoint(mul(F, -1), p, true);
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
      } else control(cmd);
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
    }

    reset(options && options.pose);
    return {
      DT, world, settings, state: st, props, step, reset, resetProps, resetTrip, contacts, push, set,
      get robot() { return R; }, get patient() { return patient; }, rotate,
    };
  }

  // ---------- 자율주행: 경유점을 따라가는 순수 추종 ----------
  function createPilot(COURSE) {
    let i = 0, best = Infinity;
    return {
      get index() { return i; },
      goto(k) { i = k; },
      get done() { return i >= COURSE.path.length; },
      command(sim) {
        const p = sim.robot.base.translation(), yaw = sim.state.yaw, path = COURSE.path;
        while (i < path.length) {
          const [x, z] = path[i], prev = i ? path[i - 1] : [p.x - 1, p.z];
          const ux = x - prev[0], uz = z - prev[1], l = Math.hypot(ux, uz) || 1;
          const along = ((x - p.x) * ux + (z - p.z) * uz) / l; // 구간 방향으로 남은 거리
          if (along < 0.35) i++; else break;
        }
        if (i >= path.length) return { vx: 0, wz: 0, vz: 0, brake: false };
        const [x, z, v] = path[i], a = i ? path[i - 1] : [x - 6, z];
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

  root.SIM = { createSim, createPilot, ROBOTS, LEGS, BODY, DECK, DT };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.SIM;
})(typeof globalThis !== 'undefined' ? globalThis : this);
