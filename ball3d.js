/* Bolas de Navidad en 3D real (three.js).
   - Bolas redondas: esfera con el dibujo de la bola envuelto alrededor (delante y detrás)
     y el casquillo dorado dibujado aparte, para que la esfera gire bajo él.
   - Bolas tipo medallón: pieza recortada con grosor (varias capas), que gira como un objeto 3D.
   Si no hay WebGL o three.js no ha cargado, la página usa la bola 2D de siempre. */
window.Ball3D = (() => {
  'use strict';
  if (!window.THREE) return null;
  const T = window.THREE;
  let renderer, scene, camera, pivot, holder, canvas;
  let running = false, raf = 0, current = null;
  const cache = new Map();
  // giro: ángulo base + animaciones
  let spinFrom = 0, spinTo = 0, spinT0 = 0, spinDur = 1, spinEase = t => t;
  let idle = false, idleT0 = 0, lastTurn = 0;

  function init(cv) {
    try {
      canvas = cv;
      renderer = new T.WebGLRenderer({canvas, alpha: true, antialias: true, premultipliedAlpha: true});
      renderer.outputEncoding = T.sRGBEncoding;
      renderer.toneMapping = T.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 0.95;
      renderer.setClearColor(0x000000, 0);
    } catch (e) { return false; }
    scene = new T.Scene();
    camera = new T.PerspectiveCamera(22, 1, 0.1, 100);
    scene.add(new T.HemisphereLight(0xfff4dd, 0x30283a, 0.55));
    const key = new T.DirectionalLight(0xffffff, 1.0); key.position.set(-2.5, 3, 5); scene.add(key);
    const rim = new T.DirectionalLight(0xffe2a8, 0.7); rim.position.set(3, -1, -2); scene.add(rim);
    const fill = new T.PointLight(0xffffff, 0.5); fill.position.set(2, 1, 6); scene.add(fill);
    pivot = new T.Group(); holder = new T.Group(); pivot.add(holder); scene.add(pivot);
    return true;
  }

  function loadImg(src) {
    return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
  }

  /* Textura equirectangular a partir de la vista frontal de la bola */
  function sphereTexture(img, p) {
    const N = img.naturalWidth, c0 = document.createElement('canvas');
    c0.width = c0.height = N; const x0 = c0.getContext('2d'); x0.drawImage(img, 0, 0);
    const src = x0.getImageData(0, 0, N, N).data;
    const W = 1024, H = 512, out = new ImageData(W, H), o = out.data;
    const cx = p.cx * N, cy = p.cy * N, R = p.R * N * 0.985, yMin = cy - R * (0.94 - (p.cap || 0.2));
    for (let v = 0; v < H; v++) {
      const lat = Math.PI / 2 - (v + 0.5) / H * Math.PI, cl = Math.cos(lat);
      let iy = cy - R * Math.sin(lat); if (iy < yMin) iy = yMin;
      const yi = Math.min(N - 1, Math.max(0, Math.round(iy)));
      for (let u = 0; u < W; u++) {
        let lon = ((u + 0.5) / W - 0.25) * Math.PI * 2;      // u=0.25 -> frente
        if (lon > Math.PI) lon -= 2 * Math.PI;
        if (lon > Math.PI / 2) lon -= Math.PI; else if (lon < -Math.PI / 2) lon += Math.PI; // detrás: se repite el dibujo
        const xi = Math.min(N - 1, Math.max(0, Math.round(cx + R * Math.sin(lon) * cl)));
        const si = (yi * N + xi) * 4, di = (v * W + u) * 4;
        o[di] = src[si]; o[di + 1] = src[si + 1]; o[di + 2] = src[si + 2]; o[di + 3] = 255;
      }
    }
    const c = document.createElement('canvas'); c.width = W; c.height = H; c.getContext('2d').putImageData(out, 0, 0);
    const t = new T.CanvasTexture(c); t.encoding = T.sRGBEncoding; t.anisotropy = 4; return t;
  }

  /* Casquillo: lo que queda por encima de la esfera + la parte baja de la corona */
  function capTexture(img, p) {
    const N = img.naturalWidth, cx = p.cx * N, cy = p.cy * N, R = p.R * N;
    const top = cy - R, crownBottom = cy - R * (1 - (p.cap || 0.2));
    // anchura de la corona justo encima de la esfera
    const c0 = document.createElement('canvas'); c0.width = c0.height = N; const x0 = c0.getContext('2d'); x0.drawImage(img, 0, 0);
    const row = x0.getImageData(0, Math.max(0, Math.round(top - N * 0.015)), N, 1).data;
    let l = N, r = 0; for (let x = 0; x < N; x++) if (row[x * 4 + 3] > 120) { l = Math.min(l, x); r = Math.max(r, x); }
    if (r <= l) { l = cx - R * 0.25; r = cx + R * 0.25; }
    const half = Math.max(cx - l, r - cx) * 1.04;
    const h = Math.ceil(crownBottom), c = document.createElement('canvas'); c.width = N; c.height = h;
    const x = c.getContext('2d');
    x.save(); x.beginPath(); x.rect(0, 0, N, top); x.rect(cx - half, top - 1, half * 2, crownBottom - top + 1); x.clip();
    x.drawImage(img, 0, 0); x.restore();
    const t = new T.CanvasTexture(c); t.encoding = T.sRGBEncoding;
    return {tex: t, w: N, h};
  }

  function clearHolder() {
    while (holder.children.length) {
      const m = holder.children.pop();
      m.geometry && m.geometry.dispose();
      (Array.isArray(m.material) ? m.material : [m.material]).forEach(mt => mt && mt.dispose());
    }
  }

  async function build(src, p) {
    const img = await loadImg(src);
    clearHolder();
    const N = img.naturalWidth, unit = 1 / (p.R * N);        // unidades de mundo por píxel (radio de la esfera = 1)
    const imgCx = p.cx * N, imgCy = p.cy * N;
    if (p.type === 'medal') {
      if (!cache.has(src)) { const t = new T.Texture(img); t.encoding = T.sRGBEncoding; t.needsUpdate = true; t.anisotropy = 4; cache.set(src, t); }
      const tex = cache.get(src), side = N * unit;
      const geo = new T.PlaneGeometry(side, side);
      const layers = 16, depth = 0.16;
      for (let k = 0; k < layers; k++) {
        const f = k / (layers - 1), edge = k > 0 && k < layers - 1;
        const mat = new T.MeshStandardMaterial({map: tex, alphaTest: 0.5, transparent: false, roughness: edge ? 0.35 : 0.3, metalness: edge ? 0.7 : 0.1,
          color: edge ? 0xb08a3a : 0xffffff, side: k === layers - 1 ? T.BackSide : (k === 0 ? T.FrontSide : T.DoubleSide)});
        const m = new T.Mesh(geo, mat);
        m.position.set((N / 2 - imgCx) * unit, (imgCy - N / 2) * unit, depth / 2 - f * depth);
        if (k === layers - 1) { m.scale.x = -1; }           // el reverso se lee al derecho
        holder.add(m);
      }
    } else {
      const key = src + '|s';
      if (!cache.has(key)) cache.set(key, {s: sphereTexture(img, p), c: capTexture(img, p)});
      const {s, c} = cache.get(key);
      const sphere = new T.Mesh(new T.SphereGeometry(1, 96, 64),
        new T.MeshPhysicalMaterial({map: s, roughness: 0.32, metalness: 0.05, clearcoat: 1, clearcoatRoughness: 0.06, reflectivity: 0.5}));
      sphere.name = 'spin';
      holder.add(sphere);
      const capH = c.h * unit, capW = c.w * unit;
      const cap = new T.Mesh(new T.PlaneGeometry(capW, capH),
        new T.MeshBasicMaterial({map: c.tex, transparent: true, depthTest: false, toneMapped: false}));
      cap.renderOrder = 5;
      cap.position.set((N / 2 - imgCx) * unit, (imgCy - c.h / 2) * unit, 0);
      holder.add(cap);
    }
    // encuadre: el cuadrado de la imagen ocupa el lienzo; pivote en lo alto del casquillo
    const half = N * unit / 2, offY = (imgCy - N / 2) * unit, offX = (N / 2 - imgCx) * unit;
    const topY = imgCy * unit;                                 // del centro de la esfera al borde superior de la imagen
    pivot.position.set(0, half, 0);          // borde superior de la imagen = punto del que cuelga
    holder.position.set(-offX, -topY, 0);    // centro de la esfera respecto a ese punto
    const dist = (half * 2 * 1.06) / (2 * Math.tan(T.MathUtils.degToRad(camera.fov / 2)));
    camera.position.set(0, 0, dist + 1); camera.lookAt(0, 0, 0);
    current = holder.children.find(m => m.name === 'spin') ? 'sphere' : 'medal';
  }

  function setSize(px) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    renderer.setPixelRatio(dpr); renderer.setSize(px, px, false);
    camera.aspect = 1; camera.updateProjectionMatrix();
  }

  function rotTarget() { return current === 'sphere' ? holder.children.find(m => m.name === 'spin') : holder; }
  function angleNow(now) {
    const t = Math.min(1, (now - spinT0) / spinDur);
    return spinFrom + (spinTo - spinFrom) * spinEase(t);
  }
  const easeOut = t => 1 - Math.pow(1 - t, 3.2), easeInOut = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  function spin(turns, ms, kind) {
    const now = performance.now(), a = angleNow(now);
    spinFrom = a; spinTo = Math.round(a / (Math.PI * 2)) * Math.PI * 2 + turns * Math.PI * 2;
    spinT0 = now; spinDur = ms; spinEase = kind === 'inout' ? easeInOut : easeOut;
  }

  function frame(now) {
    if (!running) return;
    const tgt = rotTarget();
    let a = angleNow(now), sway = 0;
    if (idle) {
      const t = (now - idleT0) / 1000;
      sway = Math.sin(t * 1.4) * 0.06;
      a += Math.sin(t * 0.9) * 0.45;                           // balanceo suave a un lado y a otro
      if (now - lastTurn > 7000 && now - spinT0 > spinDur) { lastTurn = now; spin(1, 2200, 'inout'); } // y cada 7 s, una vuelta completa
    }
    if (tgt) tgt.rotation.y = a;
    pivot.rotation.z = sway;
    renderer.render(scene, camera);
    raf = requestAnimationFrame(frame);
  }

  return {
    init,
    async show(src, p, px) {
      setSize(px); await build(src, p);
      spinFrom = spinTo = 0; spinT0 = performance.now(); spinDur = 1; idle = false;
      if (!running) { running = true; raf = requestAnimationFrame(frame); }
    },
    spin,
    idle(on) { idle = on; idleT0 = performance.now(); lastTurn = performance.now(); },
    stop() { running = false; cancelAnimationFrame(raf); idle = false; },
  };
})();
