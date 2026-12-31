// Fundo da página de download: o olho do Vizion, com a pupila lisa do logo.
// Segue o ponteiro, olha para o sistema escolhido e, quando o download começa,
// a pupila contrai e a íris (lima) preenche. Sem WebGL, o SVG faz o mesmo papel.
(function () {
	'use strict';
	var box = document.getElementById('eye');
	if (!box) return;
	var svg = box.querySelector('svg'), canvas = box.querySelector('canvas'), gazeEl = box.querySelector('.gaze');
	var still = matchMedia('(prefers-reduced-motion: reduce)').matches;
	var VB = { x: 108.794, y: 0, w: 49.65, h: 34.004 }, PAD = 1.04, TEX = 2048;
	var MAXG = [7, 2.6];

	var S = { tx: 0, ty: 0, gx: 0, gy: 0, lid: still ? 1 : 0, lidTo: 1, shut: 0, shutTo: 0, fill: 0, fillTo: 0 };
	var target = null, fallbackTarget = null, pointerAt = -1e9, pointer = null, nextBlink = 4, t0 = performance.now(), last = t0;
	var gl = null, prog = null, U = {}, raf = 0, visible = true, onScreen = true, lost = false;

	var VERT = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
	var FRAG = [
		'precision highp float;',
		'uniform vec2 uRes,uC,uG;uniform float uS,uLid,uShut,uFill,uMag;uniform sampler2D uMask;',
		'const vec2 R=vec2(9.08,12.06);const vec2 HALF=vec2(24.825,17.002);',
		'void main(){',
		' vec2 px=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y);',
		' vec2 p=(px-uC)/uS;',
		' vec2 m=vec2(p.x,p.y/max(uLid,.002));',
		' vec2 uv=m/(HALF*2.*' + PAD.toFixed(2) + ')+.5;',
		' if(uv.x<0.||uv.x>1.||uv.y<0.||uv.y>1.){gl_FragColor=vec4(0.);return;}',
		' float a=clamp((texture2D(uMask,uv).a-.5)*uMag+.5,0.,1.);',
		' if(a<=0.){gl_FragColor=vec4(0.);return;}',
		' float e=length(p/HALF);',
		// esclera: branco da marca, com volume leve nas bordas
		' vec3 col=vec3(.961)-vec3(.05,.04,.026)*smoothstep(.45,1.08,e);',
		' vec2 pc=vec2(-.22,.2)+uG;',
		' vec2 q=(p-pc)/R;float d=length(q);',
		' col*=1.-.13*smoothstep(1.55,1.,d);',
		' float aa=1.4/(uS*10.5);',
		' vec3 dark=vec3(.043,.047,.035);vec3 lime=vec3(.839,1.,.569);',
		// íris: anel entre a pupila contraída e o contorno do logo, preenchido no sentido horário
		' float rp=mix(1.,.7,uShut);',
		' float sw=fract(atan(q.x,-q.y)/6.2831853+1.);',
		' float filled=1.-smoothstep(uFill*1.02-.012,uFill*1.02,sw);',
		' vec3 iris=mix(vec3(.11,.125,.1),lime*(.93+.07*smoothstep(1.,rp,d)),filled);',
		' iris*=1.-.35*smoothstep(rp+.07,rp,d);',
		// pupila: preto liso, como no logo
		' float dl=d/rp;',
		' col=mix(col,iris,1.-smoothstep(1.-aa,1.+aa,d));',
		' col=mix(col,dark,1.-smoothstep(1.-aa/rp,1.+aa/rp,dl));',
		' gl_FragColor=vec4(col*a,a);',
		'}'
	].join('\n');

	function mask() {
		var c = document.createElement('canvas');
		c.width = TEX; c.height = Math.round(TEX * VB.h / VB.w);
		var x = c.getContext('2d'), k = TEX / (VB.w * PAD);
		x.setTransform(k, 0, 0, k, TEX / 2 - (VB.x + VB.w / 2) * k, c.height / 2 - (VB.y + VB.h / 2) * k);
		x.fillStyle = '#fff';
		x.fill(new Path2D(svg.querySelector('.sclera').getAttribute('d')));
		return c;
	}

	function build() {
		gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' }) || canvas.getContext('experimental-webgl');
		if (!gl) return false;
		function sh(type, src) { var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null; }
		var v = sh(gl.VERTEX_SHADER, VERT), f = sh(gl.FRAGMENT_SHADER, FRAG);
		if (!v || !f) return false;
		prog = gl.createProgram(); gl.attachShader(prog, v); gl.attachShader(prog, f); gl.linkProgram(prog);
		if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
		gl.useProgram(prog);
		gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
		var loc = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
		['uRes', 'uC', 'uG', 'uS', 'uLid', 'uShut', 'uFill', 'uMag', 'uMask'].forEach(function (n) { U[n] = gl.getUniformLocation(prog, n); });
		gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask());
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.uniform1i(U.uMask, 0);
		gl.clearColor(0, 0, 0, 0);
		return true;
	}

	var L = null;
	function layout() {
		var b = box.getBoundingClientRect(), r = svg.getBoundingClientRect();
		var dpr = Math.min(window.devicePixelRatio || 1, 2);
		var w = Math.max(1, Math.round(b.width * dpr)), h = Math.max(1, Math.round(b.height * dpr));
		if (gl && (canvas.width !== w || canvas.height !== h)) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
		L = { dpr: dpr, w: w, h: h, cx: r.left + r.width / 2, cy: r.top + r.height / 2, bx: b.left, by: b.top, s: r.width / VB.w };
	}

	// para onde olhar: ponto da tela -> deslocamento da pupila em unidades do logo
	function aim(x, y) {
		var vx = (x - L.cx) / (innerWidth * .38), vy = (y - L.cy) / (innerHeight * .38);
		S.tx = MAXG[0] * Math.tanh(vx); S.ty = MAXG[1] * Math.tanh(vy);
	}
	function retarget(now) {
		if (!L) return;
		// layout pode ter mudado (troca de tela): mede de novo o centro do olho
		var r = svg.getBoundingClientRect(), b = box.getBoundingClientRect();
		L.cx = r.left + r.width / 2; L.cy = r.top + r.height / 2; L.bx = b.left; L.by = b.top; L.s = r.width / VB.w;
		var el = target || (pointer && now - pointerAt < 2600 ? null : fallbackTarget);
		if (el && el.getClientRects().length) { var q = el.getBoundingClientRect(); aim(q.left + q.width / 2, q.top + q.height / 2); }
		else if (pointer && now - pointerAt < 2600) aim(pointer[0], pointer[1]);
		else { S.tx = 0; S.ty = 0; }
	}

	function draw(now) {
		if (!gl || lost) return;
		gl.clear(gl.COLOR_BUFFER_BIT);
		gl.uniform2f(U.uRes, L.w, L.h);
		gl.uniform2f(U.uC, (L.cx - L.bx) * L.dpr, (L.cy - L.by) * L.dpr);
		gl.uniform1f(U.uS, L.s * L.dpr);
		gl.uniform2f(U.uG, S.gx, S.gy);
		gl.uniform1f(U.uLid, S.lid);
		gl.uniform1f(U.uShut, S.shut);
		gl.uniform1f(U.uFill, S.fill);
		gl.uniform1f(U.uMag, Math.max(1, VB.w * PAD * L.s * L.dpr / TEX));
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
	}
	function svgSync() {
		// sem WebGL: o SVG acompanha o olhar
		gazeEl.style.transform = 'translate(' + S.tx.toFixed(2) + 'px,' + S.ty.toFixed(2) + 'px)'; // px aqui são unidades do viewBox
	}

	function settle() {
		S.gx = S.tx; S.gy = S.ty; S.lid = 1; S.shut = S.shutTo; S.fill = S.fillTo;
	}
	function frame(now) {
		raf = 0;
		var dt = Math.min(.05, (now - last) / 1000); last = now;
		var t = (now - t0) / 1000;
		retarget(now);
		var k = 1 - Math.exp(-dt * 7);
		S.gx += (S.tx - S.gx) * k; S.gy += (S.ty - S.gy) * k;
		S.shut += (S.shutTo - S.shut) * (1 - Math.exp(-dt * 5));
		if (S.fill < S.fillTo) S.fill = Math.min(S.fillTo, S.fill + dt / 1.5); else S.fill += (S.fillTo - S.fill) * (1 - Math.exp(-dt * 6));
		// abre ao chegar e pisca de vez em quando
		if (t > nextBlink) { S.lidTo = .04; if (t > nextBlink + .11) { S.lidTo = 1; nextBlink = t + 4.5 + Math.random() * 5; } }
		S.lid += (S.lidTo - S.lid) * (1 - Math.exp(-dt * (S.lidTo < S.lid ? 30 : 9)));
		draw(now);
		loop();
	}
	function loop() { if (!raf && visible && onScreen && !still && gl && !lost) { last = performance.now(); raf = requestAnimationFrame(frame); } }
	function once() { if (!L) return; retarget(performance.now()); if (gl) { if (still) settle(); draw(performance.now()); } else svgSync(); }

	function start() {
		var ok = false;
		try { ok = build(); } catch (e) { ok = false; }
		if (!ok) gl = null;
		layout();
		if (gl) { box.classList.add('gl'); if (still) once(); else loop(); }
	}

	canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); lost = true; box.classList.remove('gl'); });
	canvas.addEventListener('webglcontextrestored', function () { lost = false; try { if (build()) { canvas.width = 0; layout(); box.classList.add('gl'); if (still) once(); else loop(); } } catch (e) { /* fica o SVG */ } });
	addEventListener('resize', function () { layout(); once(); });
	document.addEventListener('visibilitychange', function () { visible = !document.hidden; loop(); });
	if ('IntersectionObserver' in window) new IntersectionObserver(function (es) { onScreen = es[0].isIntersecting; loop(); }).observe(box);
	if (!still) addEventListener('pointermove', function (e) {
		if (e.pointerType && e.pointerType !== 'mouse') return;
		pointer = [e.clientX, e.clientY]; pointerAt = performance.now();
		if (!gl || lost) { retarget(pointerAt); svgSync(); }
	}, { passive: true });

	// O que a página pede ao olho.
	window.GravadorOlho = {
		// elemento para onde olhar agora (ou null para voltar ao ponteiro / ao padrão)
		look: function (el) { target = el || null; once(); },
		rest: function (el) { fallbackTarget = el || null; once(); },
		// download começou: a pupila contrai e a íris preenche
		got: function (on) { S.shutTo = on ? 1 : 0; S.fillTo = on ? 1 : 0; if (!on) S.fill = 0; box.classList.toggle('got', !!on); once(); },
		refresh: function () { layout(); once(); }
	};
	start();
})();
