/* 화면: three.js 장면, 로봇·환자·코스 모델, 카메라. 물리 상태를 읽기만 하고 바꾸지 않는다. */
(function (root) {
  'use strict';

  root.createView = function createView(THREE, canvas, sim, COURSE) {
    const { DECK, TRACK, ROLLER, PIVOT, HIP } = root.SIM;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(48, 1, 0.05, 420);

    // ---------- 재질 ----------
    const M = (color, roughness = 0.6, metalness = 0, extra) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
    const mat = {
      shell: M('#f1efe9', 0.35, 0.05), graphite: M('#3b3f43', 0.5, 0.2), steel: M('#a9adb0', 0.28, 0.9), rubber: M('#26272a', 0.9),
      orange: M('#e2491b', 0.5), pad: M('#2b2c2f', 0.6), padDark: M('#17181a', 0.65), lime: M('#c6dc1e', 0.45), red: M('#c8201a', 0.42), blue: M('#2f5f9e', 0.7), liner: M('#e9ebe8', 0.6), belt: M('#f0c419', 0.7), skin: M('#d9a27e', 0.7),
      hair: M('#231c18', 0.9), shirt: M('#5f7f95', 0.9), pants: M('#39424c', 0.95), shoe: M('#d8d4cc', 0.8),
      glass: M('#1a2730', 0.08, 0.5), alu: M('#cfd2d3', 0.35, 0.75), silver: M('#8d9499', 0.38, 0.7),
      led: new THREE.MeshBasicMaterial({ color: '#dff4ff' }), lamp: new THREE.MeshBasicMaterial({ color: '#fff6dc' }),
    };
    // 규칙적이지 않은 얼룩을 가진 바닥 질감
    function speckle(base, spots, n, size, repeat) {
      const c = document.createElement('canvas'); c.width = c.height = 512;
      const g = c.getContext('2d'); g.fillStyle = base; g.fillRect(0, 0, 512, 512);
      let s = 11; const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
      for (let i = 0; i < n; i++) {
        g.globalAlpha = 0.05 + r() * 0.22; g.fillStyle = spots[(r() * spots.length) | 0];
        const x = r() * 512, y = r() * 512, d = size * (0.3 + r());
        for (const ox of [0, -512, 512]) for (const oy of [0, -512, 512]) { g.beginPath(); g.arc(x + ox, y + oy, d, 0, 7); g.fill(); }
      }
      const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat);
      t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
      return t;
    }
    const tConcrete = speckle('#b9b4a8', ['#a39d90', '#cbc6bb', '#8f897c'], 2600, 5, 0.25);
    const tAsphalt = speckle('#6d6b68', ['#4f4d4b', '#8b8884', '#5b5957'], 5200, 2.4, 0.4);
    const tGrass = speckle('#7f8f55', ['#6a7c45', '#94a266', '#5d6e3c'], 5200, 4, 0.2);
    const tGravel = speckle('#8f8472', ['#6e6455', '#b0a591', '#574e42', '#c4bba9'], 6000, 3.4, 0.8);
    const surf = {
      ground: M('#ffffff', 0.95, 0, { map: tConcrete }), asphalt: M('#ffffff', 0.95, 0, { map: tAsphalt }),
      gravel: M('#ffffff', 1, 0, { map: tGravel }), curb: M('#d9d5cb', 0.9), stair: M('#a39e93', 0.9), bump: M('#e8b913', 0.75),
      brick: M('#a4472c', 0.9), wood: M('#b98d57', 0.85), slab: M('#ffffff', 0.95, 0, { map: tConcrete }), lift: M('#b9bdbd', 0.4, 0.55), cone: M('#ea4b14', 0.6),
      wet: M('#6d8794', 0.08, 0.15, { transparent: true, opacity: 0.62 }),
    };

    // ---------- 도형 도구 ----------
    const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
    const cyl = (r, h, n = 28, r2 = r) => new THREE.CylinderGeometry(r2, r, h, n);
    const ball = (r, n = 24) => new THREE.SphereGeometry(r, n, Math.round(n * 0.7));
    const cap = (r, l) => new THREE.CapsuleGeometry(r, l, 8, 18);
    function rbox(w, h, d, r = 0.02) { // 모서리가 둥근 상자
      const b = Math.min(r, w / 2.01, h / 2.01, d / 2.01), x = w / 2 - b, y = h / 2 - b, k = b * 0.9;
      const s = new THREE.Shape();
      s.moveTo(-x + k, -y); s.lineTo(x - k, -y); s.quadraticCurveTo(x, -y, x, -y + k); s.lineTo(x, y - k); s.quadraticCurveTo(x, y, x - k, y);
      s.lineTo(-x + k, y); s.quadraticCurveTo(-x, y, -x, y - k); s.lineTo(-x, -y + k); s.quadraticCurveTo(-x, -y, -x + k, -y);
      const g = new THREE.ExtrudeGeometry(s, { depth: d - 2 * b, bevelEnabled: true, bevelSize: b, bevelThickness: b, bevelSegments: 4, curveSegments: 5 });
      g.translate(0, 0, -(d - 2 * b) / 2);
      return g;
    }
    // (x,y) 외곽선을 z 방향으로 두껍게
    function plate(points, depth, bevel = 0.008) {
      const s = new THREE.Shape(points.map((p) => new THREE.Vector2(p[0], p[1])));
      const g = new THREE.ExtrudeGeometry(s, { depth: depth - 2 * bevel, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3 });
      g.translate(0, 0, -(depth - 2 * bevel) / 2);
      return g;
    }
    const put = (g, geo, m, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
      const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.rotation.set(rx, ry, rz);
      o.castShadow = o.receiveShadow = true; g.add(o); return o;
    };
    const tube = (g, pts, r, m, closed = false) => put(g, new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)), closed, 'catmullrom', 0.12), pts.length * 12, r, 10, closed), m);
    function label(text, w, h, { bg, fg = '#fff', size = 0.62, weight = 700 } = {}) {
      const c = document.createElement('canvas'); c.width = 1024; c.height = Math.round(1024 * h / w);
      const g = c.getContext('2d');
      if (bg) { g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height); }
      g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
      let px = c.height * size;
      const font = () => (g.font = `${weight} ${px}px "IBM Plex Sans KR","Malgun Gothic","Apple SD Gothic Neo",sans-serif`);
      font(); const wide = g.measureText(text).width; if (wide > c.width * 0.92) { px *= c.width * 0.92 / wide; font(); }
      g.fillText(text, c.width / 2, c.height * 0.53);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
      return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: t, transparent: !bg, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2 }));
    }
    // 볼록 다면체: 모든 점이 한쪽에 놓이는 평면을 찾아 면으로 만든다 (점이 여덟 개 안팎이라 전수 검사로 충분하다)
    function hullGeo(pts) {
      const P = pts.map((p) => new THREE.Vector3(...p)), out = [], seen = new Set(), e = 1e-5;
      for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) for (let k = j + 1; k < P.length; k++) {
        const n = P[j].clone().sub(P[i]).cross(P[k].clone().sub(P[i])); if (n.length() < e) continue; n.normalize();
        const d = P.map((q) => q.clone().sub(P[i]).dot(n)), hi = Math.max(...d), lo = Math.min(...d);
        if (hi > e && lo < -e) continue; if (hi > e) n.negate();
        const on = P.map((_, m) => m).filter((m) => Math.abs(d[m]) <= e), key = on.join(); if (seen.has(key)) continue; seen.add(key);
        const c = on.reduce((a, m) => a.add(P[m]), new THREE.Vector3()).divideScalar(on.length), u = P[on[0]].clone().sub(c).normalize(), v = n.clone().cross(u);
        const ang = (m) => { const q = P[m].clone().sub(c); return Math.atan2(q.dot(v), q.dot(u)); };
        on.sort((a, b) => ang(a) - ang(b));
        for (let m = 1; m < on.length - 1; m++) for (const t of [on[0], on[m], on[m + 1]]) out.push(P[t].x, P[t].y, P[t].z);
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3)); g.computeVertexNormals();
      return g;
    }
    const Q = Math.PI / 2;

    // ---------- 하늘과 빛 ----------
    const sky = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 20), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: new THREE.Color() }, mid: { value: new THREE.Color() }, low: { value: new THREE.Color() } },
      vertexShader: 'varying vec3 p; void main(){ p=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: 'varying vec3 p; uniform vec3 top,mid,low; void main(){ float h=max(p.y,0.); vec3 c=mix(low,mid,smoothstep(0.,.16,h)); c=mix(c,top,smoothstep(.12,.75,h)); gl_FragColor=vec4(c,1.); #include <colorspace_fragment> }'.replace(' #include', '\n#include').replace('> }', '>\n}'),
    }));
    scene.add(sky);
    const sun = new THREE.DirectionalLight('#fff', 3);
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
    Object.assign(sun.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 60 });
    const hemi = new THREE.HemisphereLight('#fff', '#888', 1);
    scene.add(sun, sun.target, hemi);
    scene.fog = new THREE.Fog('#fff', 60, 240);
    const sunDir = new THREE.Vector3(-0.45, 0.72, 0.52).normalize();

    function envMap() { // 금속과 유리에 비칠 간단한 하늘
      const s = new THREE.Scene(), pm = new THREE.PMREMGenerator(renderer);
      const e = sky.clone(); s.add(e);
      const floor = new THREE.Mesh(new THREE.CircleGeometry(200, 24), new THREE.MeshBasicMaterial({ color: night ? '#1b1d20' : '#a9a396' }));
      floor.rotation.x = -Q; floor.position.y = -2; s.add(floor);
      const t = pm.fromScene(s, 0.02, 0.1, 500).texture; pm.dispose();
      if (scene.environment) scene.environment.dispose();
      scene.environment = t;
    }
    let night = false;
    const headlights = [];
    function setNight(on) {
      night = on;
      const u = sky.material.uniforms;
      u.top.value.set(on ? '#16243c' : '#5f96c4'); u.mid.value.set(on ? '#344a6c' : '#b5d0dd'); u.low.value.set(on ? '#8a7480' : '#efe6d6');
      scene.fog.color.set(on ? '#3a3a4a' : '#dfdccf');
      sun.color.set(on ? '#9db4dc' : '#fff1d8'); sun.intensity = on ? 1.7 : 3.1;
      hemi.color.set(on ? '#5a6d90' : '#dcebf5'); hemi.groundColor.set(on ? '#24221f' : '#a09780'); hemi.intensity = on ? 1.7 : 0.9;
      renderer.toneMappingExposure = on ? 1.15 : 0.92;
      headlights.forEach((l) => (l.intensity = on ? 34 : 0));
      lamps.forEach((l) => (l.material.color.set(on ? '#ffe9bb' : '#f3efe4')));
      envMap(); scene.environmentIntensity = on ? 0.9 : 0.85;
    }
    const lamps = [];

    // ---------- 훈련장 ----------
    const site = new THREE.Group(); scene.add(site);
    const wall0 = M('#ebe6da', 0.85);
    {
      const uvWorld = (g) => { // 월드 좌표로 질감을 붙인다
        const p = g.attributes.position, uv = new Float32Array(p.count * 2), n = g.attributes.normal;
        for (let i = 0; i < p.count; i++) {
          const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
          const top = ay > 0.5 || (ay > ax && ay > az);
          uv[i * 2] = !top && ax > az ? p.getZ(i) : p.getX(i); uv[i * 2 + 1] = top ? p.getZ(i) : p.getY(i);
        }
        g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); return g;
      };
      const flat = (w, d, m, x, y, z) => { const g = new THREE.PlaneGeometry(w, d); g.rotateX(-Q); g.translate(x, y, z); return put(site, uvWorld(g), m); };
      flat(400, 400, M('#ffffff', 1, 0, { map: tGrass }), 30, -0.03, -16).castShadow = false;
      flat(92, 50, surf.ground, 32, 0, -16).castShadow = false;
      // 주행로와 가장자리 선
      const paint = M('#f4f1e8', 0.8, 0, { polygonOffset: true, polygonOffsetFactor: -3 }), red = M('#d23c17', 0.8, 0, { polygonOffset: true, polygonOffsetFactor: -3 });
      const lane = (z, x0, x1) => {
        flat(x1 - x0, 6.4, surf.asphalt, (x0 + x1) / 2, 0.003, z).castShadow = false;
        for (const s of [-1, 1]) flat(x1 - x0, 0.12, paint, (x0 + x1) / 2, 0.006, z + s * 3.05).castShadow = false;
      };
      lane(0, -7, 73.2); lane(-16, -8.2, 73.2); lane(-32, -8.2, 66);
      flat(6.4, 9.6, surf.asphalt, 70, 0.003, -8); flat(6.4, 9.6, surf.asphalt, -5, 0.003, -24);
      // 구간 이름을 바닥에 쓴다
      const word = (t, x, z, r = 0, w = 3.6) => { const m = label(t, w, w * 0.25, { fg: '#f4f1e8', size: 0.8 }); m.rotation.set(-Q, 0, r - Q); m.position.set(x, 0.01, z); m.receiveShadow = true; site.add(m); };
      word('방지턱', 7, 0); word('낮은 틈', 53.4, -32); word('승강기', 23, 4.1, -Q); word('엇갈린 턱', 16.2, 0); word('연석', 30, 0); word('옆경사', 43, 0);
      word('언덕', 63, -16, Math.PI); word('자갈밭', 32.6, -16, Math.PI); word('잔해', 14.4, -16, Math.PI);
      word('계단', 3.4, -32); word('슬라럼', 22.4, -32); word('젖은 노면', 45.6, -32);
      for (const [x, z, r] of [[66, 0, 0], [70, -8, Q], [2, -16, Math.PI], [-5, -24, Q]]) {
        const g = new THREE.ShapeGeometry(new THREE.Shape([[0.9, 0], [0.1, 0.55], [0.1, 0.18], [-0.9, 0.18], [-0.9, -0.18], [0.1, -0.18], [0.1, -0.55]].map((p) => new THREE.Vector2(...p))));
        const m = put(site, g, paint, x, 0.012, z); m.rotation.set(-Q, 0, r); m.castShadow = false;
      }

      for (const p of COURSE.parts) {
        if (p.hidden || p.dynamic) continue;
        if (p.kind === 'box') {
          const g = box(...p.size); g.translate(...p.pos); put(site, p.mat === 'wet' ? g : uvWorld(g), surf[p.mat]).castShadow = p.mat !== 'wet';
          if (p.mat === 'stair') flat(0.06, p.size[2], surf.bump, p.pos[0] - p.size[0] / 2 + 0.032, p.size[1] + 0.003, p.pos[2]);
          if (p.mat === 'curb') for (let i = 0; i < 5; i++) for (const e of [-1, 1]) {
            put(site, box(0.02, 0.152, 1), i % 2 ? paint : red, p.pos[0] + e * p.size[0] / 2, 0.076, p.pos[2] - 2 + i);
          }
        } else if (p.kind === 'hull') {
          const g = hullGeo(p.pts);
          put(site, uvWorld(g), surf[p.mat]);
        } else if (p.kind === 'field') {
          const g = new THREE.PlaneGeometry(p.size[0], p.size[2], p.nx, p.nz); g.rotateX(-Q);
          const a = g.attributes.position;
          for (let r = 0; r <= p.nz; r++) for (let c = 0; c <= p.nx; c++) a.setY(r * (p.nx + 1) + c, p.heights[r + c * (p.nz + 1)]);
          g.translate(...p.pos); g.computeVertexNormals(); put(site, uvWorld(g), surf.gravel);
        }
      }
      // 언덕 난간
      for (const z of [-18.75, -13.25]) {
        tube(site, [[60, 0.85, z], [50, 2.95, z], [45, 2.95, z], [35, 0.85, z]], 0.035, mat.orange);
        for (let x = 36; x < 60; x += 2.4) { const h = x > 50 ? 2.1 * (60 - x) / 10 : x < 45 ? 2.1 * (x - 35) / 10 : 2.1; put(site, cyl(0.025, h + 0.85, 8), mat.steel, x, (h + 0.85) / 2, z); }
      }

      // 구급차: 스타리아급 승합차를 본뜬 개조차. 뒷문이 +x를 본다
      {
        const A = COURSE.amb, amb = new THREE.Group(); amb.position.set(A.edge, 0, A.z); site.add(amb);
        const tail = 0.04, nose = -5.2, cab = -2.78, ax = [-1.02, -4.3], R = 0.43, belt = 1.06;
        const curve = [[nose, 0.78], [nose + 0.05, 0.95], [nose + 0.5, 1.22], [nose + 1.1, 1.62], [nose + 1.62, 1.9], [nose + 2.3, 2.02]];
        const ext = (sh, d, m, z = 0) => { const g = new THREE.ExtrudeGeometry(sh, { depth: d - 0.02, bevelEnabled: true, bevelSize: 0.01, bevelThickness: 0.01, bevelSegments: 2, curveSegments: 24 }); g.translate(0, 0, -(d - 0.02) / 2); return put(amb, g, m, 0, 0, z); };
        const low = (x0, x1) => { // 바퀴 자리를 판 아랫단
          const h = new THREE.Shape(); h.moveTo(x0, 0.34);
          for (const c of [...ax].reverse()) if (c > x0 && c < x1) { h.lineTo(c - R, 0.34); h.absarc(c, 0.36, R, Math.PI, 0, true); h.lineTo(c + R, 0.34); }
          h.lineTo(x1, 0.34); h.lineTo(x1, belt); if (x0 < cab - 1) { h.lineTo(nose + 0.2, belt); h.lineTo(nose, 0.8); h.lineTo(nose - 0.02, 0.5); } else h.lineTo(x0, belt); h.closePath(); return h;
        };
        const high = (x0, x1) => { const h = new THREE.Shape(); h.moveTo(x1, belt); if (x0 < cab - 1) { h.lineTo(nose + 0.2, belt); for (const [x, y] of curve.slice(2)) h.lineTo(x, y); } else { h.lineTo(x0, belt); h.lineTo(x0, 2.02); } h.lineTo(x1, 2.02); h.closePath(); return h; };
        ext(low(nose, cab), 1.96, mat.lime); ext(high(nose, cab), 1.92, mat.shell);
        for (const s of [-1, 1]) { ext(low(cab - 0.01, tail), 0.09, mat.lime, s * 0.93); ext(high(cab - 0.01, tail), 0.09, mat.shell, s * 0.91); }
        // 앞유리, 옆창, 전조등
        const ws = put(amb, rbox(1.36, 0.02, 1.7, 0.01), mat.glass, nose + 1.05, 1.6, 0); ws.rotation.z = Math.atan2(0.72, 1.14);
        for (const s of [-1, 1]) {
          const w = new THREE.Shape([[nose + 0.95, 1.14], [cab - 0.18, 1.14], [cab - 0.18, 1.84], [nose + 1.72, 1.84]].map((q) => new THREE.Vector2(...q)));
          ext(w, 0.03, mat.glass, s * 0.955); put(amb, box(0.05, 0.7, 0.036), mat.shell, nose + 1.95, 1.49, s * 0.957);
          put(amb, rbox(0.2, 0.24, 0.1, 0.04), mat.graphite, nose + 1.05, 1.3, s * 1.08);
          put(amb, box(0.06, 0.26, 0.2), mat.lamp, nose + 0.0, 0.66, s * 0.78).castShadow = false;
          for (const c of ax) { put(amb, cyl(0.345, 0.24, 40), mat.rubber, c, 0.345, s * 0.84, Q); put(amb, cyl(0.225, 0.25, 32), mat.silver, c, 0.345, s * 0.845, Q); put(amb, cyl(0.06, 0.26, 20), mat.graphite, c, 0.345, s * 0.847, Q); }
          // 붉은 띠와 미닫이문 이음새, 심전도 무늬
          put(amb, box(-cab + tail + 1.98, 0.1, 0.012), mat.red, (tail + cab - 1.98) / 2, belt + 0.07, s * 0.985).castShadow = false;
          for (const x of [cab + 0.1, cab + 1.12]) put(amb, box(0.012, 1.5, 0.01), mat.graphite, x, 1.2, s * 0.977).castShadow = false;
          put(amb, box(1.7, 0.03, 0.02), mat.graphite, cab + 1.75, 1.32, s * 0.965).castShadow = false;
          const beat = tube(amb, [[-2.6, 1.42, 0], [-2.3, 1.42, 0], [-2.2, 1.62, 0], [-2.1, 1.16, 0], [-2.0, 1.86, 0], [-1.9, 1.3, 0], [-1.82, 1.42, 0], [-1.6, 1.42, 0]].map(([x, y]) => [x, y + 0.02, s * 0.962]), 0.011, mat.red); beat.castShadow = false;
          const t = label('119', 0.8, 0.34, { fg: '#c8201a', size: 0.98 }); t.position.set(-0.95, 1.66, s * 0.968); if (s < 0) t.rotation.y = Math.PI; amb.add(t);
          const u = label('구급훈련', 0.72, 0.17, { fg: '#c8201a', size: 0.85 }); u.position.set(-0.95, 1.42, s * 0.968); if (s < 0) u.rotation.y = Math.PI; amb.add(u);
          // 뒤 기둥과 세로로 긴 후미등
          put(amb, box(0.05, 0.72, 0.13), M('#d01c14', 0.25, 0, { emissive: '#8a0d06' }), tail + 0.025, 1.5, s * 0.9);
          put(amb, box(0.05, 0.14, 0.13), mat.shell, tail + 0.025, 1.06, s * 0.9);
          // 높인 지붕의 옆면
          put(amb, box(3.5, 0.5, 0.05), mat.shell, -1.7, 2.24, s * 0.86); put(amb, box(3.2, 0.13, 0.02), mat.red, -1.75, 2.3, s * 0.89).castShadow = false;
        }
        put(amb, box(3.5, 0.05, 1.77), mat.shell, -1.7, 2.51, 0); put(amb, plate([[0, 0], [0.34, 0.5], [0.34, 0]], 1.76, 0.01), mat.shell, -3.8, 2.02, 0);
        put(amb, box(0.05, 0.22, 1.72), mat.shell, tail, 2.4, 0);
        const redLamp = M('#d61a10', 0.2, 0, { emissive: '#a01008' });
        put(amb, rbox(0.24, 0.13, 1.5, 0.05), redLamp, -3.05, 2.6, 0); put(amb, rbox(0.12, 0.1, 1.3, 0.03), redLamp, -0.12, 2.58, 0);
        // 환자실
        put(amb, box(-cab + tail, 0.1, 1.76), mat.alu, (cab + tail) / 2, A.deck - 0.05, 0);
        put(amb, box(0.05, 1.8, 1.76), mat.liner, cab + 0.02, A.deck + 0.9, 0); put(amb, box(-cab, 0.03, 1.7), mat.liner, cab / 2, 2.46, 0);
        for (const s of [-1, 1]) put(amb, box(-cab - 0.02, 1.42, 0.03), mat.liner, cab / 2, A.deck + 0.72, s * 0.85);
        const strip = new THREE.MeshBasicMaterial({ color: '#f4fbff' }); for (const s of [-1, 1]) put(amb, box(2.3, 0.02, 0.08), strip, -1.4, 2.435, s * 0.45).castShadow = false;
        const lamp = new THREE.PointLight('#eaf6ff', 5, 4.5, 1.6); lamp.position.set(-1.1, 2.2, 0); amb.add(lamp);
        put(amb, rbox(2.1, 0.55, 0.26, 0.03), mat.shell, -1.6, 2.1, -0.7); for (let i = 0; i < 3; i++) put(amb, box(0.6, 0.36, 0.01), mat.glass, -2.28 + i * 0.68, 2.1, -0.565).castShadow = false;
        put(amb, rbox(1.9, 0.34, 0.05, 0.02), mat.blue, -1.5, 1.62, 0.815); put(amb, rbox(1.9, 0.3, 0.05, 0.02), mat.blue, -1.5, 1.6, -0.815);
        tube(amb, [[-0.4, 2.38, 0.3], [-0.42, 2.3, 0.3], [-2.4, 2.3, 0.3], [-2.42, 2.38, 0.3]], 0.016, M('#f0c419', 0.4));
        // 바닥 고정 레일
        for (const s of [-1, 1]) put(amb, box(2.4, 0.012, 0.05), mat.graphite, -1.35, A.deck + 0.005, s * 0.24); put(amb, box(2.3, 0.016, 0.07), M('#f0c419', 0.5), -1.35, A.deck + 0.007, 0);
        put(amb, plate([[0, 0], [0.09, -0.02], [0.09, -0.05], [0, -0.08]], 1.6, 0.004), mat.steel, 0, A.deck, 0);
        put(amb, rbox(0.12, 0.3, 1.94, 0.04), mat.lime, tail - 0.02, 0.44, 0); put(amb, box(0.02, 0.07, 1.6), mat.red, tail + 0.045, 0.5, 0);
        // 위로 열린 한 장짜리 뒷문
        const gate = new THREE.Group(); gate.position.set(tail - 0.02, 2.3, 0); gate.rotation.z = 0.2; amb.add(gate);
        put(gate, rbox(1.55, 0.06, 1.74, 0.03), mat.shell, 0.78, 0.03, 0); put(gate, rbox(0.62, 0.02, 1.3, 0.01), mat.glass, 0.5, 0.066, 0);
        { // 안쪽의 빗금 반사띠
          const c = document.createElement('canvas'); c.width = 512; c.height = 128; const g = c.getContext('2d'); g.fillStyle = '#d9e021'; g.fillRect(0, 0, 512, 128); g.fillStyle = '#d3201a';
          for (let i = -2; i < 9; i++) { const m = i < 4 ? 1 : -1, x = i * 64 + (m > 0 ? 0 : 64); g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 32, 0); g.lineTo(x + 32 + m * 64, 128); g.lineTo(x + m * 64, 128); g.fill(); }
          const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
          const q = new THREE.Mesh(new THREE.PlaneGeometry(1.66, 0.5), M('#ffffff', 0.5, 0, { map: t, side: THREE.DoubleSide })); q.rotation.set(Q, 0, Q); q.position.set(1.2, -0.004, 0); gate.add(q);
        }
        for (const s of [-1, 1]) { const a = new THREE.Vector3(tail - 0.05, 1.75, s * 0.8), b = new THREE.Vector3(tail + 0.6, 2.4, s * 0.8), d = b.clone().sub(a), m = put(amb, cyl(0.012, d.length(), 10), mat.steel); m.position.copy(a).addScaledVector(d, 0.5); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()); }
      }

      // 승강기
      {
        const L = COURSE.lift, g = new THREE.Group(); g.position.set(L.x, 0, L.z); site.add(g);
        put(g, box(L.w + 1.1, 0.75, 0.3), wall0, 0, L.h + 0.37, 0.15); for (const s of [-1, 1]) put(g, box(0.47, L.h, 0.3), wall0, s * (L.w / 2 + 0.315), L.h / 2, 0.15);
        put(g, box(L.w + 0.2, 0.1, L.d + 0.1), mat.shell, 0, L.h + 0.05, L.d / 2); put(g, box(L.w, 0.012, L.d), mat.graphite, 0, 0.012, L.d / 2);
        put(g, box(1.1, 0.02, 1), new THREE.MeshBasicMaterial({ color: '#fbf6e6' }), 0, L.h - 0.02, L.d / 2).castShadow = false; const l = new THREE.PointLight('#fff3d8', 4, 4, 1.5); l.position.set(0, 2, L.d / 2); g.add(l);
        tube(g, [[-0.6, 0.9, L.d - 0.06], [0.6, 0.9, L.d - 0.06]], 0.018, mat.steel); put(g, rbox(0.1, 0.22, 0.03, 0.01), mat.graphite, L.w / 2 + 0.32, 1.15, -0.01);
        const t = label('승강기', 1.3, 0.34, { fg: '#c9330f', size: 0.86 }); t.rotation.y = Math.PI; t.position.set(0, L.h + 0.38, -0.006); g.add(t);
      }
      // 무너진 슬래브
      {
        const G = COURSE.GATE, z = COURSE.LANE.C;
        for (const e of [-1, 1]) { const m = label('', 4.4, 0.28, {}), c = m.material.map.image, k = c.getContext('2d'); k.fillStyle = '#e8b913'; k.fillRect(0, 0, c.width, c.height); k.fillStyle = '#26272a'; for (let i = -1; i < 18; i++) { k.beginPath(); k.moveTo(i * 60, 0); k.lineTo(i * 60 + 30, 0); k.lineTo(i * 60 + 80, c.height); k.lineTo(i * 60 + 50, c.height); k.fill(); }
          m.material.map.needsUpdate = true; m.rotation.y = e * Q; m.position.set(G.x + e * (G.len / 2 + 0.004), G.clear + 0.14, z); site.add(m); }
        const t = label('높이 78 cm', 1.5, 0.36, { bg: '#fffdf9', fg: '#1f1c19', size: 0.72 }); t.rotation.y = -Q; t.position.set(G.x - G.len / 2 - 0.02, G.clear + 0.5, z); site.add(t);
        let q = 9; const rn = () => (q = (q * 16807) % 2147483647) / 2147483647;
        for (let i = 0; i < 16; i++) { const w = 0.16 + rn() * 0.3; put(site, box(w * 1.5, w, w * 1.2), surf.slab, G.x + (rn() - 0.5) * 3, i % 3 ? w * 0.4 : G.clear + 0.28 + w * 0.3, z + (i % 2 ? 1 : -1) * (i % 3 ? 2.4 + rn() * 0.5 : rn() * 1.7), rn(), rn() * 3, rn()); }
        for (let i = 0; i < 7; i++) tube(site, [[G.x + 1.2, G.clear + 0.14, z - 1.8 + i * 0.6], [G.x + 1.5, G.clear + 0.15, z - 1.78 + i * 0.6], [G.x + 1.62 + rn() * 0.2, G.clear + 0.05 + rn() * 0.4, z - 1.75 + i * 0.6]], 0.008, M('#7a4a33', 0.8));
      }

      // 병원(도착점)
      const hos = new THREE.Group(); hos.position.set(74, 0, -32); site.add(hos);
      const wall = wall0;
      put(hos, box(12, 9, 22), wall, 0.5, 4.5, 0);
      for (let f = 0; f < 3; f++) for (let i = 0; i < 7; i++) if (f || Math.abs(i - 3) > 1) {
        put(hos, box(0.1, 1.5, 1.9), mat.glass, -5.53, 1.9 + f * 2.8, -9 + i * 3).castShadow = false;
      }
      put(hos, box(5.6, 0.3, 7.6), mat.orange, -8, 3.35, 0); for (const z of [-3.4, 3.4]) put(hos, cyl(0.1, 3.3), mat.alu, -10.4, 1.65, z);
      put(hos, box(0.1, 2.7, 3.6), mat.glass, -5.56, 1.35, 0); put(hos, box(0.14, 2.7, 0.08), mat.alu, -5.58, 1.35, 0);
      const er = label('응급실', 5.2, 1.1, { bg: '#c9330f' }); er.rotation.y = -Q; er.position.set(-10.82, 4.1, 0); hos.add(er);
      put(hos, box(0.14, 1.16, 5.3), mat.orange, -10.74, 4.1, 0);

      // 훈련탑
      const tw = new THREE.Group(); tw.position.set(30, 0, 13); site.add(tw);
      const brickM = M('#b4532f', 0.9);
      put(tw, box(5, 15, 5), brickM, 0, 7.5, 0); put(tw, box(5.6, 0.4, 5.6), wall, 0, 15.2, 0);
      for (let f = 0; f < 5; f++) { put(tw, box(5.3, 0.14, 1.3), wall, 0, 2.9 + f * 2.7, -2.9); put(tw, box(1.5, 1.6, 0.1), mat.glass, 0, 3.9 + f * 2.7, -2.53); }
      const sign = label('119', 3.6, 1.7, { fg: '#fff6e6', size: 0.95 }); sign.rotation.y = Math.PI; sign.position.set(0, 1.6, -2.53); tw.add(sign);

      // 나무, 능선, 조명 기둥
      let s = 5; const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
      const trees = []; for (let i = 0; i < 170; i++) {
        const a = r() * 6.28, d = 0.75 + r() * 0.75, x = 32 + Math.cos(a) * 62 * d, z = -16 + Math.sin(a) * 42 * d;
        if (x > -17 && x < 83 && z > -44 && z < 17) continue; trees.push([x, z, 0.8 + r() * 0.9]);
      }
      const crown = new THREE.InstancedMesh(new THREE.ConeGeometry(1.5, 4.6, 9), M('#ffffff', 1), trees.length * 2);
      const trunk = new THREE.InstancedMesh(cyl(0.16, 1.6, 7), M('#5b4636', 1), trees.length);
      const o = new THREE.Object3D(), col = new THREE.Color();
      trees.forEach(([x, z, k], i) => {
        for (let j = 0; j < 2; j++) {
          o.position.set(x, (2.9 + j * 1.9) * k, z); o.scale.setScalar(k * (1 - j * 0.3)); o.rotation.y = i; o.updateMatrix(); crown.setMatrixAt(i * 2 + j, o.matrix);
          crown.setColorAt(i * 2 + j, col.setHSL(0.27 + (i % 5) * 0.012, 0.28, 0.24 + (i % 7) * 0.012 + j * 0.03));
        }
        o.position.set(x, 0.7 * k, z); o.scale.setScalar(k); o.updateMatrix(); trunk.setMatrixAt(i, o.matrix);
      });
      crown.castShadow = trunk.castShadow = true; site.add(crown, trunk);
      const hill = (n, rad, h, c, seed) => {
        const v = [], idx = [];
        for (let i = 0; i <= n; i++) { const a = i / n * Math.PI * 2, y = h * (0.45 + 0.3 * Math.sin(a * 3 + seed) + 0.18 * Math.sin(a * 7 + seed * 2) + 0.07 * Math.sin(a * 17 + seed)); v.push(30 + Math.cos(a) * rad, -3, -16 + Math.sin(a) * rad, 30 + Math.cos(a) * (rad + 14), Math.max(1, y), -16 + Math.sin(a) * (rad + 14)); if (i < n) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2); }
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.setIndex(idx); g.computeVertexNormals();
        site.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: c, roughness: 1, side: THREE.DoubleSide })));
      };
      hill(160, 120, 26, '#6f8464', 1); hill(160, 165, 48, '#7f9690', 4);
      for (const [x, z] of [[0, 5.4], [27.5, 5.4], [54, 5.4], [0, -8], [30, -8], [58, -8], [0, -24], [30, -24], [58, -24]]) {
        put(site, cyl(0.07, 6, 10, 0.05), mat.steel, x, 3, z); put(site, rbox(0.3, 0.1, 1.5, 0.03), mat.graphite, x, 6, z - 0.6);
        const l = new THREE.Mesh(box(0.22, 0.02, 1.2), new THREE.MeshBasicMaterial()); l.position.set(x, 5.94, z - 0.65); site.add(l); lamps.push(l);
      }
    }

    // 움직이는 소품
    const propMeshes = sim.props.map(({ part: p, body }) => {
      const g = new THREE.Group();
      if (p.kind === 'cone') {
        put(g, new THREE.ConeGeometry(p.r * 0.82, p.h, 24), surf.cone); put(g, cyl(p.r * 0.5, 0.09, 24, p.r * 0.36), mat.shell, 0, 0.02, 0); put(g, rbox(p.r * 2, 0.03, p.r * 2, 0.01), surf.cone, 0, -p.h / 2 + 0.015, 0);
      } else put(g, box(...p.size), surf[p.mat]);
      scene.add(g); return [g, body];
    });

    // ---------- 로봇 ----------
    let rollers = [], pairs = [], robotRoot = null, straps = [], beacon = null, arrows = [], rams = [], pole = null;
    const wheelGeo = (() => { // 타이어 단면을 돌려 만든다
      const pts = [[0.125, 0.045], [0.17, 0.052], [0.195, 0.046], [0.207, 0.026], [0.21, 0], [0.207, -0.026], [0.195, -0.046], [0.17, -0.052], [0.125, -0.045]];
      const g = new THREE.LatheGeometry(pts.map((p) => new THREE.Vector2(...p)), 48); g.rotateX(Q); return g;
    })();
    function wheel(side, style) {
      const g = new THREE.Group();
      put(g, wheelGeo, mat.rubber);
      for (let i = 0; i < 28; i++) { const a = i / 28 * 6.283; put(g, box(0.012, 0.018, 0.075), mat.rubber, Math.cos(a) * 0.207, Math.sin(a) * 0.207, 0, 0, i % 2 ? 0.35 : -0.35, a).castShadow = false; }
      put(g, cyl(0.128, 0.08, 40), mat.graphite, 0, 0, 0, Q);
      put(g, cyl(0.06, 0.11, 28), mat.silver, 0, 0, 0, Q);
      for (let i = 0; i < 5; i++) { const a = i / 5 * 6.283; put(g, rbox(0.075, 0.03, 0.09, 0.008), style === 'atlas' ? mat.shell : mat.silver, Math.cos(a) * 0.088, Math.sin(a) * 0.088, 0, 0, 0, a); }
      put(g, cyl(0.035, 0.122, 24), mat.orange, 0, 0, 0, Q);
      g.scale.set(0.762, 0.762, 0.8);
      const o = new THREE.Group(); o.add(g); return o;
    }
    const ring = (g, r, x, y, z, m, t = 0.007) => { const o = put(g, new THREE.TorusGeometry(r, t, 10, 40), m, x, y, z); o.castShadow = false; return o; };

    // 다리는 안쪽 면에서 접히고 바퀴는 그 바로 바깥에 달린다. 바퀴 바깥 면까지 매트리스 폭 안이다
    function legModel(L, cfg, style) {
      const s = L.side, at = style === 'atlas';
      const thigh = new THREE.Group(), calf = new THREE.Group(), hub = new THREE.Group();
      const shell = at ? mat.shell : mat.silver, zi = -s * 0.024, zo = s * 0.023;
      const l1 = cfg.L1, l2 = cfg.L2, axle = TRACK - HIP.z;
      if (at) {
        put(thigh, cyl(0.078, 0.056, 40), mat.shell, 0, 0, zi, Q); put(thigh, cyl(0.055, 0.062, 40), mat.graphite, 0, 0, zi, Q); ring(thigh, 0.066, 0, 0, zi + s * 0.029, mat.led, 0.005);
        put(thigh, rbox(0.095, l1 - 0.08, 0.044, 0.021), mat.shell, 0, -l1 / 2, zi); put(thigh, rbox(0.045, l1 * 0.5, 0.05, 0.015), mat.graphite, 0, -l1 / 2, zi);
        put(thigh, cyl(0.056, 0.092, 40), mat.graphite, 0, -l1, 0, Q); put(thigh, cyl(0.04, 0.098, 40), mat.shell, 0, -l1, 0, Q); ring(thigh, 0.046, 0, -l1, s * 0.047, mat.led, 0.004);
        put(calf, plate([[-0.04, 0.02], [0.04, 0.02], [0.03, -l2 - 0.02], [-0.03, -l2 - 0.02]], 0.036, 0.014), mat.shell, 0, 0, zo);
      } else {
        put(thigh, cyl(0.08, 0.052, 40), mat.graphite, 0, 0, zi, Q); put(thigh, cyl(0.05, 0.058, 40), mat.orange, 0, 0, zi, Q); put(thigh, cyl(0.034, 0.062, 40), mat.graphite, 0, 0, zi, Q);
        put(thigh, plate([[-0.068, -0.02], [0.062, -0.02], [0.056, -l1 * 0.5], [0.042, -l1 - 0.03], [-0.042, -l1 - 0.03], [-0.052, -l1 * 0.55]], 0.04, 0.012), shell, 0, 0, zi);
        put(thigh, rbox(0.042, l1 * 0.5, 0.047, 0.01), mat.graphite, 0, -l1 * 0.48, zi); put(thigh, cyl(0.052, 0.092, 32), mat.graphite, 0, -l1, 0, Q);
        put(calf, plate([[-0.042, 0.02], [0.042, 0.02], [0.03, -l2 * 0.5], [0.036, -l2 - 0.02], [-0.036, -l2 - 0.02], [-0.03, -l2 * 0.5]], 0.034, 0.011), mat.orange, 0, 0, zo);
      }
      // 종아리 끝의 바퀴 축. 바퀴 안에 작은 조향 관절이 들어 있다
      put(calf, cyl(0.046, 0.04, 30), mat.graphite, 0, -l2, zo, Q); put(calf, cyl(0.026, axle, 24), mat.steel, 0, -l2, s * axle * 0.55, Q);
      put(hub, ball(0.04, 20), mat.silver);
      return [[thigh, L.thigh], [calf, L.calf], [hub, L.knuckle], [wheel(s, style), L.wheel]];
    }

    // 세 마디 동체. 등과 다리 마디의 원점은 접히는 축이고, 안쪽 도형은 폈을 때의 차체 좌표로 그린다
    function bodyModel(cfg, style) {
      const at = style === 'atlas', y = DECK, trim = at ? mat.shell : mat.orange;
      const mid = new THREE.Group(), backG = new THREE.Group(), footG = new THREE.Group(), back = new THREE.Group(), foot = new THREE.Group();
      back.position.set(-PIVOT.back[0], -PIVOT.back[1], 0); foot.position.set(-PIVOT.foot[0], -PIVOT.foot[1], 0); backG.add(back); footG.add(foot);
      // 가운데: 배터리와 네 고관절
      if (at) { put(mid, rbox(0.9, 0.15, 0.2, 0.05), mat.shell, 0.03, 0, 0); put(mid, rbox(0.42, 0.16, 0.21, 0.03), mat.graphite, 0.05, 0, 0); }
      else { put(mid, plate([[-0.42, -0.045], [-0.37, -0.075], [0.43, -0.075], [0.475, -0.03], [0.475, 0.04], [0.43, 0.075], [-0.38, 0.075], [-0.42, 0.045]], 0.19, 0.018), mat.graphite); put(mid, rbox(0.5, 0.1, 0.205, 0.025), mat.silver, 0.04, 0.008, 0); put(mid, rbox(0.5, 0.02, 0.21, 0.008), mat.orange, 0.04, -0.038, 0); }
      for (const x of [HIP.front, HIP.rear]) { put(mid, cyl(0.045, HIP.z * 2 - 0.04, 28), mat.graphite, x, 0, 0, Q); for (const e of [-1, 1]) put(mid, cyl(0.066, 0.016, 36), trim, x, 0, e * 0.105, Q); }
      if (at) { put(mid, cyl(0.085, 0.05, 44), mat.shell, 0.475, 0.0, 0, 0, 0, Q); put(mid, cyl(0.07, 0.054, 44), mat.glass, 0.477, 0, 0, 0, 0, Q); ring(mid, 0.06, 0.506, 0, 0, mat.led, 0.006).rotation.y = Q; }
      else { put(mid, rbox(0.03, 0.055, 0.16, 0.012), mat.glass, 0.485, 0.008, 0); for (const e of [-1, 1]) put(mid, cyl(0.02, 0.02, 24), mat.lamp, 0.498, 0.008, e * 0.052, 0, 0, Q); }
      for (const e of [-1, 1]) { const t = label('119', 0.26, 0.1, { fg: at ? '#fff' : '#1f1c19', size: 0.95 }); t.position.set(0.05, 0.012, e * 0.1075); if (e < 0) t.rotation.y = Math.PI; mid.add(t); }
      for (const x of [-0.12, 0.28]) for (const e of [-1, 1]) put(mid, rbox(0.06, 0.07, 0.04, 0.01), mat.graphite, x, 0.095, e * 0.07);

      // 마디마다 프레임, 매트리스
      const pad = (g, x0, x1) => {
        const w = x1 - x0, x = (x0 + x1) / 2;
        put(g, rbox(w - 0.012, 0.062, 0.585, 0.028), mat.pad, x, y - 0.033, 0); put(g, rbox(w - 0.03, 0.012, 0.592, 0.005), mat.padDark, x, y - 0.04, 0);
        for (const e of [-1, 1]) put(g, rbox(w - 0.01, 0.035, 0.03, 0.01), trim, x, y - 0.078, e * 0.292);
        for (let k = x0 + 0.08; k < x1 - 0.02; k += 0.2) put(g, box(0.04, 0.016, 0.57), mat.alu, k, y - 0.076, 0);
      };
      pad(mid, -0.215, 0.445); pad(back, -0.98, -0.225); pad(foot, 0.46, 0.985);
      const shut = (g, x0, x1) => { for (const e of [-1, 1]) put(g, cyl(0.004, x1 - x0, 6), mat.padDark, (x0 + x1) / 2, y - 0.001, e * 0.13, 0, 0, Q); };
      shut(mid, -0.2, 0.43); shut(back, -0.62, -0.24); shut(foot, 0.48, 0.96);
      put(back, rbox(0.27, 0.045, 0.36, 0.022), mat.shell, -0.81, y + 0.004, 0).scale.y = 0.35;
      for (const e of [-1, 1]) put(back, rbox(0.1, 0.15, 0.045, 0.02), mat.orange, -0.8, y + 0.07, e * 0.145); // 머리 고정대
      // 접히는 축: 가운데 마디에서 올라온 판과 원판
      for (const [g, P, dx] of [[back, PIVOT.back, -1], [foot, PIVOT.foot, 1]]) for (const e of [-1, 1]) {
        put(mid, plate([[P[0] - dx * 0.17, y - 0.09], [P[0] + dx * 0.015, y - 0.09], [P[0] + dx * 0.03, P[1]], [P[0] - dx * 0.03, P[1] + 0.025], [P[0] - dx * 0.1, y - 0.03]], 0.014, 0.003), mat.alu, 0, 0, e * 0.316);
        put(g, plate([[P[0] + dx * 0.2, y - 0.09], [P[0] - dx * 0.0, y - 0.075], [P[0] - dx * 0.028, P[1]], [P[0] + dx * 0.02, P[1] + 0.028], [P[0] + dx * 0.12, y - 0.02]], 0.014, 0.003), trim, 0, 0, e * 0.332);
        put(mid, cyl(0.032, 0.05, 30), mat.graphite, P[0], P[1], e * 0.326, Q); put(mid, cyl(0.017, 0.056, 20), mat.steel, P[0], P[1], e * 0.326, Q);
      }
      // 난간, 머리판, 발판, 손잡이
      const rail = (g, x0, x1) => { for (const e of [-1, 1]) { tube(g, [[x0, y - 0.05, e * 0.318], [x0 + 0.015, y + 0.11, e * 0.318], [x0 + 0.06, y + 0.13, e * 0.318], [x1 - 0.06, y + 0.13, e * 0.318], [x1 - 0.015, y + 0.11, e * 0.318], [x1, y - 0.05, e * 0.318]], 0.011, mat.graphite); put(g, cyl(0.008, 0.18, 10), mat.graphite, (x0 + x1) / 2, y + 0.04, e * 0.318); } };
      rail(mid, -0.1, 0.27); rail(back, -0.7, -0.33);
      put(foot, rbox(0.022, 0.15, 0.56, 0.01), mat.alu, 0.99, y + 0.05, 0); put(back, rbox(0.022, 0.075, 0.56, 0.01), mat.alu, -0.99, y + 0.005, 0);
      tube(back, [[-0.99, y - 0.01, -0.2], [-1.09, y - 0.03, -0.2], [-1.09, y - 0.03, 0.2], [-0.99, y - 0.01, 0.2]], 0.013, mat.graphite);
      // 보조 바퀴: 구급차 바닥에 먼저 얹힌다. 실을 때만 내려오고 평소에는 매트 밑에 올려 둔다
      rollers = [];
      const caster = (g, x, r, y0, z, red) => {
        const o = new THREE.Group(); g.add(o); rollers.push(o);
        for (const e of [-1, 1]) {
          put(g, rbox(0.05, 0.12, 0.034, 0.008), mat.graphite, x, y - 0.13, e * z); put(o, cyl(0.011, 0.24, 14), mat.steel, x, y0 + 0.13, e * z);
          put(o, cyl(r, 0.032, 30), mat.rubber, x, y0, e * z, Q); put(o, cyl(r * 0.52, 0.037, 24), red ? mat.red : mat.silver, x, y0, e * z, Q);
        }
      };
      caster(back, -0.93, 0.05, -0.035, 0.085, true); caster(mid, -0.18, 0.04, -0.032, 0.05); caster(mid, 0.1, 0.04, -0.032, 0.05); caster(mid, 0.31, 0.04, -0.018, 0.05);
      // 경광등과 늘었다 줄어드는 수액 걸이
      beacon = put(mid, cyl(0.03, 0.05, 24), new THREE.MeshStandardMaterial({ color: '#d62a12', emissive: '#ff2a08', emissiveIntensity: 1, roughness: 0.3 }), 0.36, y + 0.03, -0.35);
      put(mid, cyl(0.014, 0.1, 12), mat.steel, 0.36, y - 0.04, -0.35);
      pole = { rod: put(mid, cyl(0.009, 1, 12).translate(0, 0.5, 0), mat.steel, -0.14, y - 0.06, 0.345), top: new THREE.Group() }; mid.add(pole.top);
      put(mid, cyl(0.014, 0.34, 14), mat.alu, -0.14, y + 0.1, 0.345);
      tube(pole.top, [[-0.09, 0.02, 0], [-0.07, 0, 0], [0.07, 0, 0], [0.09, 0.02, 0]], 0.006, mat.steel);
      put(pole.top, rbox(0.1, 0.17, 0.035, 0.016), M('#dfeef2', 0.15, 0, { transparent: true, opacity: 0.72 }), 0.08, -0.1, 0); put(pole.top, cyl(0.012, 0.05, 12), mat.shell, 0.08, -0.21, 0);

      // 안전벨트
      straps = [];
      const bm = mat.belt.clone(); bm.side = THREE.DoubleSide;
      const strap = (g, x, w, h) => {
        const o = new THREE.Group(); g.add(o); straps.push(o);
        const pts = []; for (let i = 0; i <= 18; i++) { const a = Math.PI * i / 18, c = Math.cos(a); pts.push(new THREE.Vector3(x, y - 0.03 + (h + 0.03) * Math.pow(Math.sin(a), 0.42), Math.sign(c) * Math.pow(Math.abs(c), 0.75) * w)); }
        const v = [], ix = []; pts.forEach((p, i) => { v.push(p.x - 0.025, p.y, p.z, p.x + 0.025, p.y, p.z); if (i) { const k = i * 2; ix.push(k - 2, k - 1, k, k - 1, k + 1, k); } });
        const q = new THREE.BufferGeometry(); q.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); q.setIndex(ix); q.computeVertexNormals();
        const m = new THREE.Mesh(q, bm); m.castShadow = true; o.add(m); put(o, rbox(0.065, 0.018, 0.07, 0.006), mat.graphite, x, y + h + 0.004, 0);
      };
      strap(back, -0.42, 0.29, 0.222); strap(mid, -0.06, 0.29, 0.198); strap(foot, 0.67, 0.22, 0.13);
      { // 어깨끈
        const o = new THREE.Group(); back.add(o); straps.push(o);
        for (const e of [-1, 1]) { const b = put(o, rbox(0.2, 0.012, 0.04, 0.005), mat.belt, -0.53, y + 0.212, e * 0.09); b.rotation.y = e * 0.25; }
      }

      // 마디를 움직이는 실린더. [어느 마디, 자리]를 잇는다
      rams = [];
      const ram = (a, b, g, z) => {
        const o = new THREE.Group(), L = 0.2; put(o, cyl(0.024, L, 20).translate(0, L / 2, 0), mat.graphite); const rod = put(o, cyl(0.012, 1, 14).translate(0, 0.5, 0), mat.steel);
        const end = put(o, ball(0.02, 14), mat.graphite); robotRoot.add(o); rams.push({ o, rod, end, from: [mid, new THREE.Vector3(a[0], a[1], z)], to: [g, new THREE.Vector3(b[0], b[1], z)] });
      };
      for (const e of [-1, 1]) { ram([0.16, 0.04], [-0.42, y - 0.08], back, e * 0.075); ram([0.1, 0.02], [0.6, y - 0.08], foot, e * 0.04); }
      return [mid, backG, footG];
    }

    function patientModel(seg) {
      const g = new THREE.Group();
      if (seg.id === 'head') {
        const h = put(g, ball(0.098, 32), mat.skin); h.scale.set(1.12, 1, 0.86);
        const hair = put(g, new THREE.SphereGeometry(0.104, 30, 18, 0, 6.29, 0, 1.75), mat.hair, -0.012, -0.004, 0, 0, 0, 1.25); hair.scale.set(1, 1.1, 0.88);
        put(g, ball(0.016, 12), mat.skin, 0.006, 0.1, 0).scale.set(1.3, 1, 0.8);
        for (const s of [-1, 1]) { put(g, ball(0.017, 12), mat.skin, -0.012, 0.01, s * 0.086); put(g, box(0.006, 0.004, 0.026), mat.hair, -0.022, 0.093, s * 0.034); }
        put(g, box(0.006, 0.004, 0.034), M('#a5604f', 0.8), 0.045, 0.086, 0, 0, 0, -0.45); put(g, cyl(0.045, 0.12), mat.skin, 0.11, -0.02, 0, 0, 0, Q);
      } else if (seg.half) {
        const [a, b, c] = seg.half, chest = seg.id === 'chest';
        put(g, rbox(a * 2 + (chest ? 0.04 : 0.06), b * 2, c * 2 + 0.01, 0.075), chest ? mat.shirt : mat.pants, chest ? 0.01 : 0, 0, 0);
        if (!chest) put(g, rbox(0.1, b * 2 + 0.006, c * 2 + 0.016, 0.075), mat.shirt, -0.12, 0, 0);
      } else {
        const [hl, r] = seg.cap, arm = seg.id.startsWith('arm'), shin = seg.id.startsWith('shin');
        if (arm) {
          put(g, cap(r * 1.12, hl * 0.95), mat.shirt, -hl * 0.5, 0, 0, 0, 0, Q); put(g, cap(r * 0.85, hl * 0.95), mat.skin, hl * 0.42, 0, 0, 0, 0, Q);
          put(g, ball(0.042, 16), mat.skin, hl + 0.055, -0.005, 0).scale.set(1.35, 0.55, 0.9);
        } else {
          put(g, new THREE.CapsuleGeometry(r * (shin ? 1.08 : 1.1), hl * 2.05, 8, 18), mat.pants, 0, 0, 0, 0, 0, Q);
          if (shin) put(g, rbox(0.09, 0.21, 0.085, 0.036), mat.shoe, hl + 0.05, 0.045, 0, 0, 0, -0.14);
        }
      }
      return g;
    }

    function rebuild() {
      if (robotRoot) { scene.remove(robotRoot); robotRoot.traverse((o) => o.geometry && o.geometry !== wheelGeo && o.geometry.dispose()); }
      robotRoot = new THREE.Group(); scene.add(robotRoot); pairs = []; headlights.length = 0;
      const R = sim.robot, style = sim.settings.robot, [base, back, foot] = bodyModel(R.cfg, style);
      const spot = new THREE.SpotLight('#fff3d6', night ? 34 : 0, 30, 0.7, 1, 1.5); spot.position.set(0.46, 0.0, 0); spot.target.position.set(5, -0.9, 0); base.add(spot, spot.target); headlights.push(spot);
      pairs.push([back, R.back], [foot, R.foot]);
      pairs.push([base, R.base]);
      for (const L of R.legs) pairs.push(...legModel(L, R.cfg, style));
      for (const s of sim.patient.list) pairs.push([patientModel(s), s.body]);
      pairs.forEach(([g]) => robotRoot.add(g));
      const am = new THREE.MeshBasicMaterial({ color: '#0f62d6' });
      arrows = R.legs.map(() => { const g = new THREE.Group(); put(g, cyl(0.016, 1, 10).translate(0, 0.5, 0), am).castShadow = false; put(g, new THREE.ConeGeometry(0.045, 0.11, 16), am).castShadow = false; robotRoot.add(g); return g; });
    }

    // ---------- 카메라 ----------
    const cam = { mode: 'chase', yaw: 0, pitch: 0.3, dist: 4.6, heading: 0, look: new THREE.Vector3(), eye: new THREE.Vector3(), init: false, hold: 0 };
    const presets = { chase: [2.55, 0.32, 4.8], side: [Q, 0.14, 4.2], top: [Math.PI, 1.35, 6.5], free: [0.9, 0.3, 4.6] };
    function setCamera(mode) {
      cam.mode = mode; ease = null;
      if (presets[mode]) { [cam.yaw, cam.pitch, cam.dist] = presets[mode]; if (mode === 'free') cam.yaw += sim.state.yaw; }
    }
    // 싣고 내릴 때는 차 뒤쪽 옆에서 본다
    let ease = null;
    function focus(on) {
      if (cam.mode === 'patient') return;
      const to = on ? [0.4, 0.2, 5.4] : presets[cam.mode === 'free' ? 'chase' : cam.mode];
      if (on || cam.mode !== 'free') ease = { to, t: 0 };
    }
    const pointers = new Map(); let pinch = 0;
    canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); ease = null; pointers.set(e.pointerId, [e.clientX, e.clientY]); pinch = 0; });
    const drop = (e) => { pointers.delete(e.pointerId); pinch = 0; };
    canvas.addEventListener('pointerup', drop); canvas.addEventListener('pointercancel', drop);
    canvas.addEventListener('pointermove', (e) => {
      const p = pointers.get(e.pointerId); if (!p) return;
      const dx = e.clientX - p[0], dy = e.clientY - p[1]; pointers.set(e.pointerId, [e.clientX, e.clientY]);
      if (pointers.size === 1) { cam.yaw -= dx * 0.006; cam.pitch = Math.min(1.5, Math.max(0.03, cam.pitch + dy * 0.005)); }
      else if (pointers.size === 2) { const [a, b] = [...pointers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoom(pinch / d); pinch = d; }
    });
    const zoom = (k) => { cam.dist = Math.min(22, Math.max(1.8, cam.dist * k)); };
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.0022)); }, { passive: false });

    const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), up = new THREE.Vector3();
    let padBottom = 0, padRight = 0;
    function placeCamera(dt) {
      const b = sim.robot.base, p = b.translation(), q = b.rotation();
      if (cam.mode === 'patient') { // 머리 위치에서 발끝 너머로
        const h = sim.patient.segs.head.body, t = h.translation(), r = h.rotation();
        camera.position.copy(v1.set(-0.02, 0.3, 0).applyQuaternion(r).add(v2.set(t.x, t.y, t.z)));
        up.set(0, 1, 0).applyQuaternion(r); camera.up.copy(up);
        v1.set(3, -0.35, 0).applyQuaternion(r).add(camera.position); camera.lookAt(v1); camera.up.set(0, 1, 0); cam.init = false; return;
      }
      if (ease) {
        const f = 1 - Math.exp(-dt * 2.2); ease.t += dt; cam.yaw = Math.atan2(Math.sin(cam.yaw), Math.cos(cam.yaw));
        cam.yaw += (ease.to[0] - cam.yaw) * f; cam.pitch += (ease.to[1] - cam.pitch) * f; cam.dist += (ease.to[2] - cam.dist) * f; if (ease.t > 3) ease = null;
      }
      let d = sim.state.yaw - cam.heading; d = Math.atan2(Math.sin(d), Math.cos(d));
      const k = cam.init ? 1 - Math.exp(-dt * 2.6) : 1;
      cam.heading += d * k;
      const a = cam.yaw + (cam.mode === 'free' ? 0 : cam.heading), c = Math.cos(cam.pitch);
      const portrait = camera.aspect < 0.8 ? 1.35 : 1, D = cam.dist * portrait;
      cam.look.lerp(v1.set(p.x, p.y + 0.05, p.z), cam.init ? 1 - Math.exp(-dt * 9) : 1);
      v2.set(Math.cos(a) * c, Math.sin(cam.pitch), -Math.sin(a) * c).multiplyScalar(D).add(cam.look);
      cam.eye.lerp(v2, cam.init ? 1 - Math.exp(-dt * 12) : 1); if (cam.eye.y < 0.15) cam.eye.y = 0.15;
      camera.position.copy(cam.eye); camera.lookAt(cam.look); cam.init = true;
    }

    let W = 0, Hh = 0;
    function resize() {
      const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return;
      if (w !== W || h !== Hh) { W = w; Hh = h; renderer.setPixelRatio(Math.min(2, root.devicePixelRatio || 1)); renderer.setSize(w, h, false); }
      camera.aspect = w / h;
      // 아래쪽 계기판과 오른쪽 설정창에 가리지 않도록 화면 중심을 옮긴다
      camera.setViewOffset(w, h, padRight / 2, padBottom / 2, w, h);
      camera.updateProjectionMatrix();
    }

    const sync = ([g, b]) => { const p = b.translation(), q = b.rotation(); g.position.set(p.x, p.y, p.z); g.quaternion.set(q.x, q.y, q.z, q.w); };
    function render(dt, { arrows: showArrows }) {
      resize();
      pairs.forEach(sync); propMeshes.forEach(sync);
      for (const o of rollers) o.position.y = -ROLLER * sim.state.drop;
      for (const o of straps) o.visible = sim.settings.strapped && !sim.state.patientOff;
      for (const { o, rod, end, from, to } of rams) {
        from[0].updateMatrix(); to[0].parent.updateMatrix(); to[0].updateMatrix();
        v1.copy(from[1]).applyMatrix4(from[0].matrix); v2.copy(to[1]).applyMatrix4(to[0].matrix).applyMatrix4(to[0].parent.matrix).sub(v1);
        const l = v2.length(); o.position.copy(v1); o.quaternion.setFromUnitVectors(up.set(0, 1, 0), v2.divideScalar(l)); rod.scale.y = l; end.position.y = l;
      }
      const tall = 0.24 + 0.64 * Math.min(1, Math.max(0, (sim.state.H - 0.06) / 0.14)); pole.rod.scale.y = tall; pole.top.position.set(-0.14, DECK - 0.06 + tall, 0.345);
      beacon.material.emissiveIntensity = 0.4 + 2.6 * Math.pow(Math.max(0, Math.sin(sim.state.t * 7)), 6);
      sim.robot.legs.forEach((L, i) => {
        const a = arrows[i]; a.visible = showArrows && L.load > 20; if (!a.visible) return;
        const w = L.wheel.translation(), h = Math.min(1.6, L.show / 1100);
        a.position.set(w.x, w.y - 0.15, w.z); a.position.addScaledVector(v1.set(-Math.sin(sim.state.yaw), 0, -Math.cos(sim.state.yaw)), -L.side * 0.16);
        a.children[0].scale.y = h; a.children[1].position.y = h + 0.05;
      });
      placeCamera(dt);
      const p = sim.robot.base.translation();
      sun.target.position.set(p.x, 0, p.z); sun.position.copy(sun.target.position).addScaledVector(sunDir, 30);
      sky.position.set(camera.position.x, 0, camera.position.z);
      renderer.render(scene, camera);
    }

    rebuild(); setNight(false); setCamera('chase');
    return { render, rebuild, setNight, setCamera, focus, zoom, cam, renderer, setPad: (b, r) => { padBottom = b; padRight = r; }, get night() { return night; } };
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
