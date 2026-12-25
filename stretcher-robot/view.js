/* 화면: three.js 장면, 로봇·환자·코스 모델, 카메라. 물리 상태를 읽기만 하고 바꾸지 않는다. */
(function (root) {
  'use strict';

  root.createView = function createView(THREE, canvas, sim, COURSE) {
    const { DECK } = root.SIM;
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
      orange: M('#e2491b', 0.5), pad: M('#c93a16', 0.62), padDark: M('#8f2810', 0.65), belt: M('#f0c419', 0.7), skin: M('#d9a27e', 0.7),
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
      brick: M('#a4472c', 0.9), wood: M('#b98d57', 0.85), cone: M('#ea4b14', 0.6),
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
      word('방지턱', 7, 0); word('엇갈린 턱', 16.2, 0); word('연석', 30, 0); word('옆경사', 43, 0);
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

      // 구급차
      const amb = new THREE.Group(); amb.position.set(-5.6, 0, 4.9); amb.rotation.y = 0.12; site.add(amb);
      put(amb, rbox(3.6, 1.95, 2, 0.12), mat.shell, -0.6, 1.45, 0);
      put(amb, plate([[1.2, 0.48], [2.75, 0.48], [2.8, 1.1], [2.2, 1.28], [1.65, 2.05], [1.2, 2.05]], 1.94, 0.05), mat.shell);
      put(amb, plate([[1.5, 1.3], [2.1, 1.3], [1.62, 1.92], [1.5, 1.92]], 1.98, 0.01), mat.glass);
      put(amb, box(0.03, 0.72, 1.66), mat.glass, 1.96, 1.66, 0, 0, 0, 0.62);
      put(amb, box(3.6, 0.34, 2.03), mat.orange, -0.6, 1.02, 0); put(amb, box(1.5, 0.2, 1.985), mat.orange, 1.95, 0.92, 0);
      for (const x of [-1.6, 1.95]) for (const z of [-0.9, 0.9]) { put(amb, cyl(0.37, 0.24), mat.rubber, x, 0.37, z, Q); put(amb, cyl(0.2, 0.26), mat.steel, x, 0.37, z, Q); }
      put(amb, rbox(0.3, 0.14, 1.5, 0.05), M('#d02414', 0.25, 0, { emissive: '#7a0f05' }), 1.1, 2.48, 0);
      for (const s of [-1, 1]) { const t = label('119 구급훈련', 2.3, 0.5, { fg: '#c9330f', size: 0.72 }); t.position.set(-0.6, 1.72, s * 1.012); if (s < 0) t.rotation.y = Math.PI; amb.add(t); }

      // 병원(도착점)
      const hos = new THREE.Group(); hos.position.set(74, 0, -32); site.add(hos);
      const wall = M('#ebe6da', 0.85);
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
      for (const [x, z] of [[0, 5.4], [24, 5.4], [54, 5.4], [0, -8], [30, -8], [58, -8], [0, -24], [30, -24], [58, -24]]) {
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
    let pairs = [], robotRoot = null, straps = null, beacon = null, arrows = [];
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
      return g;
    }
    const ring = (g, r, x, y, z, m, t = 0.007) => { const o = put(g, new THREE.TorusGeometry(r, t, 10, 40), m, x, y, z); o.castShadow = false; return o; };

    function legModel(L, cfg, style) {
      const s = L.side, at = style === 'atlas';
      const yaw = new THREE.Group(), roll = new THREE.Group(), thigh = new THREE.Group(), calf = new THREE.Group();
      put(yaw, cyl(0.095, 0.13, 36), at ? mat.shell : mat.graphite, 0, 0.07, 0);
      put(yaw, cyl(0.075, 0.03, 36), at ? mat.graphite : mat.silver, 0, 0.15, 0);
      if (at) { const o = ring(yaw, 0.096, 0, 0.035, 0, mat.led, 0.005); o.rotation.x = Q; }
      put(roll, cyl(0.07, 0.19, 30), mat.graphite, 0, 0, 0, 0, 0, Q);
      const shell = at ? mat.shell : mat.silver;
      const zo = s * 0.012;
      if (at) {
        put(thigh, cyl(0.098, 0.15, 40), mat.shell, 0, 0, zo, Q); put(thigh, cyl(0.07, 0.156, 40), mat.graphite, 0, 0, zo, Q); ring(thigh, 0.084, 0, 0, zo + s * 0.077, mat.led);
        put(thigh, cap(0.062, cfg.L1 - 0.2), mat.shell, 0, -cfg.L1 / 2, zo); put(thigh, rbox(0.075, cfg.L1 * 0.42, 0.135, 0.03), mat.graphite, 0.012, -cfg.L1 * 0.5, zo);
        put(thigh, cyl(0.078, 0.13, 40), mat.graphite, 0, -cfg.L1, zo, Q); put(thigh, cyl(0.055, 0.137, 40), mat.shell, 0, -cfg.L1, zo, Q); ring(thigh, 0.064, 0, -cfg.L1, zo + s * 0.066, mat.led, 0.005);
      } else {
        put(thigh, cyl(0.1, 0.13, 40), mat.graphite, 0, 0, zo, Q); put(thigh, cyl(0.062, 0.14, 40), mat.orange, 0, 0, zo, Q); put(thigh, cyl(0.045, 0.146, 40), mat.graphite, 0, 0, zo, Q);
        put(thigh, plate([[-0.085, -0.02], [0.08, -0.02], [0.072, -cfg.L1 * 0.5], [0.05, -cfg.L1 - 0.03], [-0.045, -cfg.L1 - 0.03], [-0.062, -cfg.L1 * 0.55]], 0.095, 0.018), shell, 0, 0, zo);
        put(thigh, rbox(0.05, cfg.L1 * 0.5, 0.1, 0.012), mat.graphite, 0.004, -cfg.L1 * 0.48, zo);
        put(thigh, cyl(0.062, 0.11, 32), mat.graphite, 0, -cfg.L1, zo, Q);
      }
      // 종아리는 안쪽으로 비켜 바퀴를 한쪽에서 잡는다
      const zi = -s * 0.088;
      put(calf, cyl(0.05, 0.13, 30), at ? mat.shell : mat.silver, 0, 0, -s * 0.045, Q);
      put(calf, plate([[-0.042, 0.02], [0.042, 0.02], [0.034, -cfg.L2 * 0.6], [0.05, -cfg.L2 - 0.03], [-0.05, -cfg.L2 - 0.03], [-0.03, -cfg.L2 * 0.6]], 0.04, 0.012), at ? mat.shell : mat.graphite, 0, 0, zi);
      put(calf, cyl(0.07, 0.05, 36), mat.graphite, 0, -cfg.L2, zi, Q); if (at) ring(calf, 0.058, 0, -cfg.L2, zi - s * 0.026, mat.led, 0.004);
      return [[yaw, L.yaw], [roll, L.roll], [thigh, L.thigh], [calf, L.calf], [wheel(s, style), L.wheel]];
    }

    function baseModel(cfg, style) {
      const g = new THREE.Group(), at = style === 'atlas', X = cfg.hipX, Zh = cfg.hipZ;
      // 몸통
      if (at) {
        put(g, rbox(1.18, 0.2, 0.36, 0.08), mat.shell, 0, 0.03, 0); put(g, rbox(0.62, 0.226, 0.39, 0.03), mat.graphite, 0, 0.03, 0);
        for (const e of [-1, 1]) { put(g, cyl(0.12, 0.4, 40), mat.shell, e * X, 0.05, 0, Q); for (const s of [-1, 1]) ring(g, 0.095, e * X, 0.05, s * 0.201, mat.led, 0.005); }
        // 둥근 얼굴
        put(g, cyl(0.05, 0.12, 20), mat.graphite, 0.84, 0.05, 0, 0, 0, Q); put(g, cyl(0.115, 0.07, 44), mat.shell, 0.92, 0.06, 0, 0, 0, Q); put(g, cyl(0.095, 0.074, 44), mat.glass, 0.922, 0.06, 0, 0, 0, Q);
        const o = ring(g, 0.082, 0.962, 0.06, 0, mat.led, 0.007); o.rotation.y = Q;
      } else {
        put(g, plate([[-0.76, 0.0], [-0.68, -0.09], [0.68, -0.09], [0.86, -0.02], [0.86, 0.07], [0.74, 0.14], [-0.7, 0.14], [-0.76, 0.08]], 0.34, 0.03), mat.graphite);
        put(g, rbox(1.02, 0.16, 0.37, 0.05), mat.silver, -0.02, 0.03, 0); put(g, rbox(0.5, 0.05, 0.378, 0.015), mat.orange, -0.02, 0.03, 0);
        put(g, rbox(0.03, 0.075, 0.24, 0.012), mat.glass, 0.885, 0.025, 0); for (const s of [-1, 1]) put(g, cyl(0.026, 0.02, 24), mat.lamp, 0.898, 0.025, s * 0.08, 0, 0, Q);
        put(g, cyl(0.055, 0.075, 30, 0.045), mat.glass, 0.79, 0.17, 0); put(g, cyl(0.058, 0.016, 30), mat.graphite, 0.79, 0.215, 0);
      }
      for (const e of [-1, 1]) put(g, rbox(0.12, 0.09, Zh * 2, 0.03), at ? mat.graphite : mat.graphite, e * X, 0.11, 0);
      // 들것 받침과 프레임
      const y = DECK;
      for (const x of [-0.5, 0, 0.5]) { put(g, rbox(0.09, 0.07, 0.42, 0.02), mat.graphite, x, 0.17, 0); for (const s of [-1, 1]) put(g, cyl(0.02, 0.09, 14), mat.steel, x, 0.2, s * 0.16); }
      tube(g, [[-0.98, y - 0.085, -0.28], [0.98, y - 0.085, -0.28], [0.98, y - 0.085, 0.28], [-0.98, y - 0.085, 0.28]], 0.017, mat.alu, true);
      for (const x of [-0.7, -0.25, 0.25, 0.7]) put(g, box(0.05, 0.02, 0.56), mat.alu, x, y - 0.085, 0);
      // 매트리스 세 조각
      for (const [x, w] of [[-0.62, 0.7], [0.06, 0.64], [0.68, 0.58]]) { put(g, rbox(w, 0.066, 0.585, 0.03), mat.pad, x, y - 0.034, 0); put(g, rbox(w - 0.02, 0.01, 0.59, 0.004), mat.padDark, x, y - 0.045, 0); }
      put(g, rbox(0.3, 0.045, 0.36, 0.022), mat.shell, -0.8, y + 0.004, 0).scale.y = 0.35;
      // 옆 난간
      for (const s of [-1, 1]) {
        tube(g, [[-0.7, y - 0.05, s * 0.318], [-0.68, y + 0.11, s * 0.318], [-0.55, y + 0.13, s * 0.318], [0.35, y + 0.13, s * 0.318], [0.48, y + 0.11, s * 0.318], [0.5, y - 0.05, s * 0.318]], 0.012, mat.alu);
        for (const x of [-0.4, -0.1, 0.2]) put(g, cyl(0.008, 0.18, 10), mat.alu, x, y + 0.04, s * 0.318);
        put(g, rbox(0.1, 0.16, 0.045, 0.02), mat.orange, -0.8, y + 0.075, s * 0.145); // 머리 고정대
        const t = label('119', 0.3, 0.12, { fg: '#fff', size: 0.95 }); t.position.set(0.02, 0.03, s * 0.2); if (s < 0) t.rotation.y = Math.PI; g.add(t);
      }
      put(g, rbox(0.022, 0.15, 0.56, 0.01), mat.alu, 0.99, y + 0.05, 0); put(g, rbox(0.022, 0.15, 0.56, 0.01), mat.alu, -0.99, y + 0.05, 0);
      tube(g, [[-0.99, y + 0.02, -0.2], [-1.13, y + 0.06, -0.2], [-1.13, y + 0.06, 0.2], [-0.99, y + 0.02, 0.2]], 0.014, mat.graphite);
      // 수액 걸이와 경광등
      tube(g, [[-0.95, y - 0.06, 0.29], [-0.95, y + 0.86, 0.29], [-0.93, y + 0.9, 0.24], [-0.9, y + 0.88, 0.2]], 0.009, mat.steel);
      put(g, rbox(0.09, 0.15, 0.03, 0.013), new THREE.MeshPhysicalMaterial({ color: '#dff0f2', roughness: 0.15, transparent: true, opacity: 0.72 }), -0.9, y + 0.79, 0.2);
      tube(g, [[-0.9, y + 0.71, 0.2], [-0.86, y + 0.45, 0.24], [-0.6, y + 0.18, 0.27], [-0.4, y + 0.1, 0.24]], 0.003, mat.shell);
      beacon = put(g, cyl(0.035, 0.06, 24), new THREE.MeshStandardMaterial({ color: '#d62a12', emissive: '#ff2a08', emissiveIntensity: 1, roughness: 0.3 }), -1.02, y + 0.17, -0.24);
      put(g, cyl(0.012, 0.14, 12), mat.steel, -1.02, y + 0.08, -0.24);
      // 안전벨트
      straps = new THREE.Group(); g.add(straps);
      const strap = (x, w, h, m) => {
        const pts = []; for (let i = 0; i <= 18; i++) { const a = Math.PI * i / 18, c = Math.cos(a); pts.push(new THREE.Vector3(x, y - 0.03 + (h + 0.03) * Math.pow(Math.sin(a), 0.42), Math.sign(c) * Math.pow(Math.abs(c), 0.75) * w)); }
        const v = [], ix = []; pts.forEach((p, i) => { v.push(p.x - 0.027, p.y, p.z, p.x + 0.027, p.y, p.z); if (i) { const k = i * 2; ix.push(k - 2, k - 1, k, k - 1, k + 1, k); } });
        const q = new THREE.BufferGeometry(); q.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); q.setIndex(ix); q.computeVertexNormals();
        const o = new THREE.Mesh(q, m); o.castShadow = true; straps.add(o);
        put(straps, rbox(0.07, 0.018, 0.075, 0.006), mat.graphite, x, y + h + 0.004, 0);
      };
      const bm = mat.belt.clone(); bm.side = THREE.DoubleSide;
      strap(-0.42, 0.29, 0.222, bm); strap(-0.08, 0.29, 0.198, bm); strap(0.67, 0.22, 0.13, bm);
      return g;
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
      const R = sim.robot, style = sim.settings.robot, base = baseModel(R.cfg, style);
      const spot = new THREE.SpotLight('#fff3d6', night ? 34 : 0, 30, 0.7, 1, 1.5); spot.position.set(0.95, 0.05, 0); spot.target.position.set(5, -0.9, 0); base.add(spot, spot.target); headlights.push(spot);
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
      cam.mode = mode;
      if (presets[mode]) { [cam.yaw, cam.pitch, cam.dist] = presets[mode]; if (mode === 'free') cam.yaw += sim.state.yaw; }
    }
    const pointers = new Map(); let pinch = 0;
    canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, [e.clientX, e.clientY]); pinch = 0; });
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
      straps.visible = sim.settings.strapped && !sim.state.patientOff;
      beacon.material.emissiveIntensity = 0.4 + 2.6 * Math.pow(Math.max(0, Math.sin(sim.state.t * 7)), 6);
      sim.robot.legs.forEach((L, i) => {
        const a = arrows[i]; a.visible = showArrows && L.load > 20; if (!a.visible) return;
        const w = L.wheel.translation(), h = Math.min(1.6, L.show / 1100);
        a.position.set(w.x, w.y - 0.2, w.z); a.position.addScaledVector(v1.set(-Math.sin(sim.state.yaw), 0, -Math.cos(sim.state.yaw)), -L.side * 0.16);
        a.children[0].scale.y = h; a.children[1].position.y = h + 0.05;
      });
      placeCamera(dt);
      const p = sim.robot.base.translation();
      sun.target.position.set(p.x, 0, p.z); sun.position.copy(sun.target.position).addScaledVector(sunDir, 30);
      sky.position.set(camera.position.x, 0, camera.position.z);
      renderer.render(scene, camera);
    }

    rebuild(); setNight(false); setCamera('chase');
    return { render, rebuild, setNight, setCamera, zoom, cam, renderer, setPad: (b, r) => { padBottom = b; padRight = r; }, get night() { return night; } };
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
