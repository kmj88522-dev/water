/* 입력, 화면 갱신, 계기판. 물리는 sim.js, 그림은 view.js가 맡는다. */
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const bar = $('bar');
  const progress = (n) => { bar.value = n; return new Promise((r) => setTimeout(r)); };
  const fail = (msg) => { $('boot').hidden = false; $('boot').firstElementChild.textContent = msg; bar.hidden = true; };

  try {
    if (!window.THREE || !window.RAPIER) return fail('vendor 폴더의 파일을 읽지 못했습니다. 폴더 전체를 함께 두었는지 확인해 주세요.');
    await progress(1);
    await RAPIER.init();
  } catch (e) { console.error(e); return fail('물리엔진을 시작하지 못했습니다. 다른 브라우저로 열어 주세요.'); }
  await progress(3);

  // ---------- 저장된 설정 ----------
  const KEY = 'stretcher-robot';
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* 저장소를 쓸 수 없으면 기본값 */ }
  const ui = { arrows: false, slow: false, night: false, ...saved.ui };
  const records = Array.isArray(saved.records) ? saved.records : [];
  const { ROBOTS, DT } = SIM;
  const keep = ['robot', 'patientMass', 'strapped', 'active', 'lean', 'skid', 'height', 'mu', 'vmax'];
  const opt = Object.fromEntries(Object.entries(saved.sim || {}).filter(([k]) => keep.includes(k)));
  if (!ROBOTS[opt.robot]) opt.robot = 'unitree';

  const warn = console.warn; console.warn = () => {}; // Rapier 초기화 안내 문구 숨김
  if (saved.v !== 3) delete opt.height; // 다리 구조가 바뀌어 예전 높이는 쓰지 않는다
  const sim = SIM.createSim(RAPIER, COURSE, { ...opt, pose: COURSE.stations[0] });
  console.warn = warn;
  await progress(4);
  let view;
  try { view = createView(THREE, $('view'), sim, COURSE); } catch (e) { console.error(e); return fail('3D 화면(WebGL)을 쓸 수 없습니다. 브라우저의 하드웨어 가속을 켜 주세요.'); }
  const pilot = SIM.createPilot(COURSE);
  const S = sim.state, set = sim.settings;
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ v: 3, sim: Object.fromEntries(keep.map((k) => [k, set[k]])), ui, records })); } catch { /* 무시 */ } };

  // ---------- 설정창 ----------
  const defs = [
    { k: 'robot', t: '로봇', o: [['unitree', '유니트리형'], ['atlas', '아틀라스형']] },
    { k: 'active', t: '서스펜션', o: [[true, '능동 수평'], [false, '단단히 고정']], h: '고정하면 다리가 뻣뻣한 스프링이 되어 노면이 그대로 전해집니다.' },
    { k: 'skid', t: '선회 방식', o: [[false, '네 바퀴 조향'], [true, '미끄러짐']], h: '바퀴는 최대 22도만 꺾이고 나머지는 좌우 속도 차로 돕니다. 미끄러짐은 전혀 꺾지 않고 끌며 돕니다.' },
    { k: 'mu', t: '노면', o: [[1, '마름'], [0.6, '젖음'], [0.2, '빙판']] },
    { k: 'patientMass', t: '환자 체중', r: [40, 140, 5], f: (v) => `${v} kg` },
    { k: 'height', t: '들것 자세 차체 높이', r: [0.4, 0.62, 0.01], f: (v) => `${Math.round(v * 100)} cm` },
    { k: 'vmax', t: '최고 속도', r: [0.5, 4, 0.1], f: (v) => `${(v * 3.6).toFixed(1)} km/h` },
    { k: 'strapped', t: '안전벨트', c: 1 },
    { k: 'lean', t: '코너에서 몸 기울이기', c: 1 },
    { k: 'arrows', t: '접지력 화살표', c: 1, ui: 1 },
    { k: 'slow', t: '느린 재생', c: 1, ui: 1 },
  ];
  $('controls').innerHTML = defs.map((d) => {
    if (d.o) return `<fieldset><legend>${d.t}</legend><div class="seg">${d.o.map(([v, t], i) => `<label><input type="radio" name="${d.k}" id="${d.k}-${i}" value="${i}">${t}</label>`).join('')}</div>${d.h ? `<p class="hint">${d.h}</p>` : ''}</fieldset>`;
    if (d.r) return `<label class="row"><span>${d.t}</span><output id="${d.k}-out"></output><input type="range" id="${d.k}" min="${d.r[0]}" max="${d.r[1]}" step="${d.r[2]}"></label>`;
    return `<label class="row"><span>${d.t}</span><input type="checkbox" id="${d.k}"></label>`;
  }).join('');
  function syncUI() {
    for (const d of defs) {
      const v = d.ui ? ui[d.k] : set[d.k];
      if (d.o) { const i = d.o.findIndex(([x]) => x === v); if (i >= 0) $(`${d.k}-${i}`).checked = true; }
      else if (d.r) { $(d.k).value = v; $(`${d.k}-out`).textContent = d.f(+v); }
      else $(d.k).checked = v;
    }
  }
  $('controls').addEventListener('input', (e) => {
    const d = defs.find((x) => x.k === (e.target.name || e.target.id)); if (!d) return;
    const v = d.o ? d.o[+e.target.value][0] : d.r ? +e.target.value : e.target.checked;
    if (d.ui) ui[d.k] = v;
    else {
      if (d.k === 'robot') { const p = here(); sim.set('robot', v); sim.reset(p); view.rebuild(); }
      else sim.set(d.k, v);
      if (d.k === 'strapped' && v && S.patientOff) respawn();
    }
    syncUI(); save();
  });
  const drawRecords = () => {
    $('norec').hidden = records.length > 0; $('records').hidden = !records.length;
    $('records').tBodies[0].replaceChildren(...records.map((r) => {
      const tr = document.createElement('tr');
      for (const c of [`${ROBOTS[r.robot]?.name.replace('형', '') ?? ''} ${r.active ? '능동' : '고정'}${r.skid ? ' 끌림' : ''}`, clock(r.t), r.rms.toFixed(2), `${r.tilt.toFixed(1)}도`]) tr.insertCell().textContent = c;
      return tr;
    }));
  };
  const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  $('keys').innerHTML = [['W A S D', '전후진, 선회'], ['Q E', '옆걸음'], ['1 2 3', '들것, 의자, 저상'], ['L', '구급차에 싣기, 내리기'], ['Space', '제동'], ['R', '일으켜 세우기'], ['C', '시점 바꾸기'], ['P', '멈춤'], ['끌기, 휠', '시점 회전, 확대']].map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('');

  // ---------- 동작 ----------
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let auto = false, paused = false, arrived = false, lift = false, wasLoad = false, stuckAt = null, toastFor = '';
  function setAuto(on) { auto = on; if (on) { S.dock = false; if (S.load) sim.load(-1); } $('auto').setAttribute('aria-pressed', on); $('auto').textContent = on ? '직접 운전' : '자율주행'; stuckAt = null; if (!on) hideToast('stuck'); }
  function setPaused(on) { paused = on; $('pause').setAttribute('aria-pressed', on); $('pause').textContent = on ? '계속' : '멈춤'; }
  function here() { // 지금 자리에서 다시 세울 위치. 구조물 위라면 표면 높이를 광선으로 찾는다
    const p = sim.robot.base.translation(), A = COURSE.amb, L = COURSE.lift, G = COURSE.GATE;
    if (S.load || (p.x < A.edge + 1.3 && Math.abs(p.z - A.z) < 1.6)) return S.load && !S.load.dir && S.load.k > 1 && !S.fallen ? { loaded: true } : { approach: true };
    let z = Math.max(-40, Math.min(8, p.z)); const x = Math.max(-14, Math.min(72, p.x));
    if (Math.abs(p.x - L.x) < 1.4 && p.z > L.z - 1.2 && set.form !== 'chair') z = L.z - 1.8;
    if (Math.abs(p.x - G.x) < G.len / 2 + 1.1 && Math.abs(p.z - COURSE.LANE.C) < 2.2) set.form = 'low';
    let y = 0;
    for (const dx of [-0.7, 0, 0.7]) for (const dz of [-0.4, 0, 0.4]) {
      const hit = sim.world.castRay(new RAPIER.Ray({ x: x + dx, y: p.y + 0.55, z: z + dz }, { x: 0, y: -1, z: 0 }), 12, false, undefined, undefined, undefined, undefined, (c) => { const b = c.parent(); return !b; });
      if (hit) y = Math.max(y, p.y + 0.55 - hit.timeOfImpact);
    }
    return { x, y, z, yaw: S.yaw };
  }
  function place(pose, next) {
    sim.reset(pose); view.rebuild(); view.cam.init = false; hideToast(); arrived = false; stuckAt = null; hist.length = 0;
    lift = false;
    if (next != null) pilot.goto(next, pose.path);
    sim.robot.legs.forEach((L) => (L.show = 0));
  }
  function respawn() { place(here()); }
  function toast(kind, title, text, actions = []) {
    toastFor = kind; const t = $('toast'); t.replaceChildren();
    const h = document.createElement('h2'), p = document.createElement('p'); h.textContent = title; p.textContent = text; t.append(h, p);
    if (actions.length) { const d = document.createElement('div'); d.className = 'acts'; for (const [n, f] of actions) { const b = document.createElement('button'); b.textContent = n; b.onclick = f; d.append(b); } t.append(d); }
    t.hidden = false;
  }
  function hideToast(kind) { if (!kind || kind === toastFor) { $('toast').hidden = true; toastFor = ''; } }
  function visit(s) { set.form = s.form || pilot.form; place(s, s.next); }
  function restart() { sim.resetProps(); visit(COURSE.stations[0]); setAuto(true); setPaused(false); }

  $('stations').innerHTML = COURSE.stations.map((s, i) => `<button data-i="${i}">${s.name}</button>`).join('');
  $('stations').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const s = COURSE.stations[b.dataset.i]; if (s.id === 'slalom' || s.id === 'start') sim.resetProps();
    visit(s); setAuto(true); setPaused(false);
  });
  $('auto').onclick = () => {
    if (!auto && !S.load) { if (pilot.done && pilot.path === COURSE.path) return restart(); nearest(); }
    setAuto(!auto);
  };
  function nearest() { // 직접 몰다가 자율주행으로 돌아올 때 가까운 구간부터 잇는다
    let p = sim.robot.base.translation(), best = 1e9, k = 0;
    if (Math.abs(p.x - COURSE.lift.x) < 1.2 && p.z > COURSE.lift.z - 0.8) { set.form = 'bed'; place({ x: p.x, z: 0, yaw: 0 }); p = sim.robot.base.translation(); }
    COURSE.path.forEach(([x, z], i) => {
      const [ax, az] = i ? COURSE.path[i - 1] : [-1, 0], l2 = (x - ax) ** 2 + (z - az) ** 2;
      const s = Math.max(0, Math.min(1, ((p.x - ax) * (x - ax) + (p.z - az) * (z - az)) / l2)), d = Math.hypot(p.x - ax - s * (x - ax), p.z - az - s * (z - az));
      if (d < best - 0.01) { best = d; k = i; }
    });
    pilot.goto(k);
  }
  $('pause').onclick = () => setPaused(!paused);
  $('camera').onchange = (e) => view.setCamera(e.target.value);
  const setNight = (on) => { ui.night = on; view.setNight(on); $('night').setAttribute('aria-pressed', on); save(); };
  $('night').onclick = () => setNight(!ui.night);
  function setPanel(on) { $('panel').hidden = !on; $('open').setAttribute('aria-expanded', on); $('open').textContent = on ? '닫기' : '설정'; document.body.classList.toggle('panel', on); }
  $('open').onclick = () => setPanel($('panel').hidden);
  $('push').onclick = () => sim.push(Math.random() < 0.5 ? 190 : -190);
  $('recover').onclick = respawn;
  $('restart').onclick = restart;

  // ---------- 자세와 구급차 ----------
  const FORMS = SIM.FORMS;
  $('forms').innerHTML = Object.entries(FORMS).map(([k, f]) => `<button data-f="${k}">${f.name}</button>`).join('');
  function setForm(k) {
    if (S.load || S.fallen) return;
    S.dock = false; const p = sim.robot.base.translation(), G = COURSE.GATE, L = COURSE.lift;
    if (k !== 'low' && Math.abs(p.x - G.x) < G.len / 2 + 1.1 && Math.abs(p.z - COURSE.LANE.C) < 2.2) return toast('room', '지금은 일어설 수 없습니다', '머리 위가 막혀 있습니다. 틈을 빠져나온 뒤 바꿔 주세요.', [['닫기', () => hideToast()]]);
    if (k !== 'chair' && Math.abs(p.x - L.x) < 1.2 && p.z > L.z - 1) return toast('room', '지금은 눕힐 수 없습니다', '승강기 안이 좁습니다. 뒤로 나온 뒤 바꿔 주세요.', [['닫기', () => hideToast()]]);
    hideToast('room'); pilot.form = k;
    if (auto && k !== 'low' && pilot.path === COURSE.path) return; // 자율주행 중에는 멈춰 서서 자세를 바꾸고 이어서 달린다
    if (auto) setAuto(false);
    sim.set('form', k);
  }
  $('forms').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setForm(b.dataset.f); });
  function loadUnload() {
    if (S.fallen || S.patientOff) return;
    hideToast();
    if (S.load) { if (!S.load.dir) sim.load(S.load.k > 1 ? -1 : 1); return; }
    setAuto(false);
    if (!sim.dock()) { set.form = 'bed'; place({ approach: true }); sim.load(1); }
  }
  $('load').onclick = loadUnload;

  // ---------- 입력 ----------
  const down = new Set(), drive = { KeyW: 1, KeyS: 1, KeyA: 1, KeyD: 1, KeyQ: 1, KeyE: 1, ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1, Space: 1 };
  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const el = e.target, field = el.matches?.('input,select'), press = el.matches?.('button');
    if (drive[e.code]) { // e.code를 쓰므로 한글 입력 상태에서도 먹는다
      if ((field && e.code.startsWith('Arrow')) || ((field || press) && e.code === 'Space')) return;
      e.preventDefault(); down.add(e.code); S.dock = false; if (auto) setAuto(false);
    } else if (!e.repeat && !field) {
      if (e.code === 'KeyR') respawn();
      if (e.code === 'KeyL') loadUnload();
      const f = { Digit1: 'bed', Digit2: 'chair', Digit3: 'low' }[e.code]; if (f) setForm(f);
      if (e.code === 'KeyP') setPaused(!paused);
      if (e.code === 'KeyC') { const c = $('camera'); c.selectedIndex = (c.selectedIndex + 1) % c.options.length; view.setCamera(c.value); }
    }
  });
  addEventListener('keyup', (e) => down.delete(e.code));
  addEventListener('blur', () => down.clear());
  const stick = { x: 0, y: 0, el: $('stick') };
  stick.el.addEventListener('pointerdown', (e) => { stick.el.setPointerCapture(e.pointerId); stick.on = true; S.dock = false; setAuto(false); moveStick(e); });
  stick.el.addEventListener('pointermove', (e) => stick.on && moveStick(e));
  for (const n of ['pointerup', 'pointercancel']) stick.el.addEventListener(n, () => { stick.on = false; stick.x = stick.y = 0; stick.el.firstElementChild.style.transform = ''; });
  function moveStick(e) {
    const r = stick.el.getBoundingClientRect(), R = r.width / 2; let x = (e.clientX - r.left - R) / R, y = (e.clientY - r.top - R) / R; const l = Math.max(1, Math.hypot(x, y));
    stick.x = x / l; stick.y = y / l; stick.el.firstElementChild.style.transform = `translate(${stick.x * R * 0.6}px,${stick.y * R * 0.6}px)`;
  }
  function manual() {
    const k = (...c) => (c.some((x) => down.has(x)) ? 1 : 0);
    const f = k('KeyW', 'ArrowUp') - k('KeyS', 'ArrowDown') - stick.y, t = k('KeyA', 'ArrowLeft') - k('KeyD', 'ArrowRight') - stick.x;
    const vx = f > 0 ? f * set.vmax : f * Math.min(1.5, set.vmax);
    return { vx, wz: t * 0.8 * (vx < -0.05 ? -1 : 1), vz: (k('KeyE') - k('KeyQ')) * 0.5, brake: down.has('Space') };
  }

  // ---------- 계기판 ----------
  const feel = (a) => (a < 0.315 ? '편안함' : a < 0.63 ? '약간 불편' : a < 1 ? '다소 불편' : a < 1.6 ? '불편' : a < 2.5 ? '매우 불편' : '견디기 힘듦');
  const G = 9.81, hist = []; let histT = 0;
  $('loads').innerHTML = `<rect x="38" y="24" width="56" height="30" rx="7" fill="var(--field)"/><path d="M60 33l10 6-10 6z" fill="var(--soft)"/>${[0, 1, 2, 3].map((i) => {
    const x = i < 2 ? 92 : 22, y = i % 2 ? 58 : 6; return `<rect x="${x}" y="${y}" width="18" height="14" rx="3" fill="var(--field)"/><rect id="ld${i}" x="${x}" y="${y}" width="18" height="14" rx="3" fill="var(--blue)"/><text id="lt${i}" x="${i < 2 ? x - 5 : x + 23}" y="${y + 12}" text-anchor="${i < 2 ? 'end' : 'start'}"></text>`; }).join('')}`;
  function drawChart() {
    const c = $('chart'), w = c.clientWidth, h = c.clientHeight, r = Math.min(2, devicePixelRatio || 1); if (!w || !h) return;
    if (c.width !== Math.round(w * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r); }
    const g = c.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h);
    const probe = getComputedStyle(c), ink = probe.color, tag = 44, pw = w - tag, top = 12, y = (v) => top - 2 + (h - top - 2) * (1 - Math.min(1, v));
    g.font = '13px "IBM Plex Sans KR",sans-serif'; g.textBaseline = 'middle';
    g.globalAlpha = 0.18; g.fillStyle = ink; g.fillRect(0, h - 1, pw, 1); g.globalAlpha = 1;
    const N = 200, max = 8;
    const line = (i, color, width, name, ty) => {
      g.strokeStyle = g.fillStyle = color; g.lineWidth = width; g.lineJoin = 'round'; g.beginPath();
      hist.forEach((d, k) => { const X = pw - (hist.length - 1 - k) / N * pw, Y = y(d[i] / max); k ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke();
      g.fillText(name, pw + 8, ty);
    };
    line(0, resolve('--soft'), 1.25, '바퀴', top + 6); line(1, resolve('--hot'), 2.25, '환자', top + 26);
  }
  const probeEl = document.createElement('i'); probeEl.hidden = true; document.body.append(probeEl); let cache = {}, cacheAt = 0;
  function resolve(v) { const n = performance.now(); if (n - cacheAt > 1000) { cache = {}; cacheAt = n; } if (!cache[v]) { probeEl.style.color = `var(${v})`; cache[v] = getComputedStyle(probeEl).color; } return cache[v]; }

  let stationNow = -1;
  function hud() {
    $('speed').textContent = (Math.hypot(S.speed, S.side) * 3.6).toFixed(1);
    $('rms').textContent = S.accRms.toFixed(2); $('feel').textContent = feel(S.accRms); $('feel').parentElement.classList.toggle('bad', S.accRms >= 1);
    $('tilt').textContent = (S.tilt * 57.3).toFixed(1);
    sim.robot.legs.forEach((L, i) => {
      const k = Math.min(1, L.show / 1500), h = 14 * k, r = $(`ld${i}`), y = i % 2 ? 58 : 6;
      r.setAttribute('height', h.toFixed(1)); r.setAttribute('y', (y + 14 - h).toFixed(1)); $(`lt${i}`).textContent = `${Math.round(L.show / G)}`;
    });
    const p = sim.robot.base.translation(), z = COURSE.zones.find((q) => Math.abs(p.z - q.z) < 4 && p.x > q.x0 && p.x < q.x1);
    const L = S.load, inLift = Math.abs(p.x - COURSE.lift.x) < 0.8 && p.z > COURSE.lift.z - 0.6;
    $('zone').textContent = S.fallen ? '넘어짐' : L ? (L.dir ? `${L.dir > 0 ? '싣는 중' : '내리는 중'}: ${L.name}` : '구급차에 실림') : S.dock ? '구급차 뒤로 다가가는 중' : S.moving ? `${FORMS[set.form].name} 자세로 바꾸는 중` : inLift ? '승강기 안' : z ? z.name : arrived ? '응급실 도착' : p.z > -4 && p.x < 5 ? '구급차 앞' : '평지';
    for (const b of $('forms').children) { b.setAttribute('aria-pressed', b.dataset.f === set.form); b.disabled = !!L; }
    $('load').textContent = L && (L.dir < 0 || (!L.dir && L.k > 1)) ? '구급차에서 내리기' : '구급차에 싣기'; $('load').disabled = !!(L && L.dir) || !!S.dock;
    // 실제 바퀴와 무릎 자리까지 넣은 전체 길이
    let front = 0.46 + 0.54 * Math.cos(S.foot), back = -0.22 - 0.78 * Math.cos(S.back);
    const cx = Math.cos(S.yaw), cz = -Math.sin(S.yaw), wr = sim.robot.cfg.wheelR;
    for (const g of sim.robot.legs) for (const [b, r] of [[g.wheel, wr], [g.calf, 0.05]]) { const q = b.translation(), d = (q.x - p.x) * cx + (q.z - p.z) * cz; front = Math.max(front, d + r); back = Math.min(back, d - r); }
    $('size').textContent = `길이 ${(front - back).toFixed(1)} m, ${S.back > 0.5 ? '좌판' : '매트'} 높이 ${Math.round((S.H + wr + SIM.DECK) * 100)} cm`;
    let near = -1, best = 9; COURSE.stations.forEach((s, i) => { const d = s.id === 'lift' ? (p.z > 1.8 && Math.abs(p.x - s.x) < 1.2 ? 0 : -99) : Math.abs(s.z - p.z) < 4 ? (s.yaw ? s.x - p.x : p.x - s.x) + (s.loaded ? 4.2 : 0) : -99; if (d > -1.5 && d < 40 && (near < 0 || d < best)) { best = d; near = i; } });
    if (near !== stationNow) { stationNow = near; [...$('stations').children].forEach((b, i) => b.setAttribute('aria-current', i === near)); }
    drawChart();
  }

  function events() {
    if (!!(S.load || S.dock) !== wasLoad) { wasLoad = !wasLoad; view.focus(wasLoad); }
    if (S.load && S.load.done === 'in') { S.load.done = null; toast('in', '구급차에 실었습니다', `앞뒤 다리를 차례로 접어 사람이 들지 않고 들어갔습니다. 싣는 동안 환자 평균 진동 ${Math.sqrt(S.trip.sum2 / S.trip.n).toFixed(2)} m/s².`, [['내리기', loadUnload], ['닫기', () => hideToast()]]); }
    if (auto && pilot.done && pilot.path === COURSE.liftPath && !lift) { lift = true; setAuto(false); toast('lift', '승강기에 들어갔습니다', '안쪽 깊이가 1.7 m라서 길이 2.0 m인 들것 자세로는 문이 닫히지 않습니다. 의자 자세는 1.5 m입니다.', [['닫기', () => hideToast()]]); }
    if (S.fallen && toastFor !== 'fall') toast('fall', '로봇이 넘어졌습니다', '제자리에서 다시 세우거나 속도를 낮춰 보세요.', [['일으켜 세우기', respawn]]);
    else if (S.patientOff && !S.fallen && toastFor !== 'off') toast('off', '환자가 들것에서 떨어졌습니다', '안전벨트를 채우고 다시 태워 주세요.', [['벨트 채우고 다시 태우기', () => { sim.set('strapped', true); syncUI(); save(); respawn(); }]]);
    const p = sim.robot.base.translation(), f = COURSE.finish;
    if (!arrived && !S.fallen && !S.patientOff && Math.hypot(p.x - f.x, p.z - f.z) < 1.6 && Math.abs(S.speed) < 0.12 && S.trip.dist > 5 && !S.load) {
      arrived = true; if (auto) setAuto(false); const T = S.trip, rms = Math.sqrt(T.sum2 / T.n), full = T.dist > 200;
      if (full) { records.unshift({ robot: set.robot, active: set.active, skid: set.skid, t: T.t, rms, tilt: T.maxTilt * 57.3 }); records.length = Math.min(records.length, 6); drawRecords(); save(); }
      toast('done', '응급실에 도착했습니다', `${clock(T.t)} 동안 ${T.dist.toFixed(0)} m를 달렸습니다. 환자 평균 진동 ${rms.toFixed(2)} m/s²(${feel(rms)}), 순간 최대 ${T.peak.toFixed(1)} m/s², 들것 최대 기울기 ${(T.maxTilt * 57.3).toFixed(1)}도.${full ? '' : ' 전 구간을 달린 주행만 기록에 남습니다.'}`,
        [['처음부터 다시', restart], ['닫기', () => hideToast()]]);
    }
    if (auto && !pilot.done && !S.fallen) {
      if (!stuckAt || S.load || S.moving || S.t < stuckAt.t || Math.hypot(p.x - stuckAt.x, p.z - stuckAt.z) > 0.5) stuckAt = { x: p.x, z: p.z, t: S.t };
      const stuck = S.t - stuckAt.t;
      if (stuck > 7 && toastFor !== 'stuck') toast('stuck', '더 올라가지 못하고 있습니다', set.mu < 1 ? '바퀴가 미끄러집니다. 노면을 마름으로 바꾸거나 다른 구간으로 옮겨 보세요.' : !set.active ? '다리를 고정하면 이 턱을 넘지 못합니다. 능동 수평으로 바꿔 보세요.' : '직접 운전으로 조금 물러났다가 다시 들어가 보세요.');
      if (stuck < 1) hideToast('stuck');
    }
  }

  // ---------- 반복 ----------
  let last = performance.now(), debt = 0, hudT = 0;
  const idle = { vx: 0, wz: 0, vz: 0, brake: false };
  function advance(sec) {
    debt += sec; let n = 0;
    while (debt >= DT) {
      if (++n > 14) { debt = 0; break; } // 느린 기기에서는 건너뛰지 않고 천천히 재생한다
      sim.step(auto ? (S.t < 0.8 || pilot.done || S.load ? idle : pilot.command(sim)) : manual()); debt -= DT;
      histT += DT; if (histT >= 0.05 && S.t > 0.7) { histT = 0; hist.push([Math.sqrt(S.hubG.reduce((a, v) => a + v * v, 0) / 4), S.acc]); if (hist.length > 201) hist.shift(); }
    }
    if (n) { sim.contacts(); for (const L of sim.robot.legs) L.show = (L.show || 0) + (L.load - (L.show || 0)) * 0.3; }
  }
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (!paused) { advance(dt * (ui.slow ? 0.25 : 1)); events(); }
    const wide = innerWidth >= 1000, foot = document.querySelector('footer').offsetHeight;
    view.setPad(foot * 0.8, wide && !$('panel').hidden ? 320 : 0);
    view.render(dt, ui);
    hudT += dt; if (hudT > 0.09) { hudT = 0; hud(); }
    requestAnimationFrame(frame);
  }

  // 페이지가 새 버전으로 바뀔 때 하던 주행을 잇는다
  const hot = window.claude?.hot;
  const start = (d) => {
    if (d && d.pose) { set.form = FORMS[d.form] ? d.form : 'bed'; pilot.form = d.form; place(d.pose, d.i); setAuto(!!d.auto); setPaused(!!d.paused); }
    $('boot').hidden = true; requestAnimationFrame(frame);
  };
  syncUI(); drawRecords(); setPanel(innerWidth >= 1000); if (ui.night) setNight(true);
  setAuto(!still); await progress(5);
  window.__sim = sim; window.__app = { visit, setForm, loadUnload, advance, view, pilot, place, setAuto, setPaused, hud };
  hot?.snapshot?.(() => ({ pose: here(), form: set.form, i: pilot.index, auto, paused }));
  if (hot?.ready) hot.ready(start); else start(hot?.data);
})();
