/*
 * Gravador, página de apresentação.
 *
 * Abertura: a Terra (texturas da NASA num shader WebGL) é vista da órbita. Ao rolar, ela sobe
 * e gira em torno do eixo horizontal. O hemisfério de trás é branco e tem a pupila do logo
 * pintada: o giro traz o olho para a frente. Depois o disco branco é trocado por um <path>
 * que vira o O do logo Vizion, com a geometria tirada do próprio SVG.
 *
 * Sem bibliotecas. Sem JS ou com movimento reduzido, o CSS mostra tudo pronto e parado.
 */
(function () {
	'use strict';

	var root = document.documentElement;
	var motion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
	var animated = !(motion && motion.matches) && !!window.requestAnimationFrame && !!window.IntersectionObserver;
	if (animated) root.classList.add('anim');

	/* ---------- utilidades ---------- */
	var PI = Math.PI;
	function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
	function range(x, a, b) { return clamp01((x - a) / (b - a)); }
	function lerp(a, b, t) { return a + (b - a) * t; }
	function inOut(x) { return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; }
	function soft(x) { return x * x * (3 - 2 * x); }
	function out(x) { return 1 - Math.pow(1 - x, 3); }
	function $(sel, el) { return (el || document).querySelector(sel); }
	function $$(sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); }

	// matrizes 3x3 em ordem de linhas
	function mul(a, b) {
		var r = [];
		for (var i = 0; i < 3; i++) for (var j = 0; j < 3; j++)
			r.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]);
		return r;
	}
	function rotX(t) { var c = Math.cos(t), s = Math.sin(t); return [1, 0, 0, 0, c, -s, 0, s, c]; }
	function rotY(t) { var c = Math.cos(t), s = Math.sin(t); return [c, 0, s, 0, 1, 0, -s, 0, c]; }
	function tr(m) { return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]; }
	function norm(v) { var l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]); return [v[0] / l, v[1] / l, v[2] / l]; }
	function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
	function cols(a, b, c) { return [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]]; }

	/* ---------- geometria do logo ---------- */
	// Converte um path (comandos absolutos M L H V C Z) em polígonos, um por subcaminho.
	function flatten(d) {
		var STEP = 0.5, subs = [], cur = null, x = 0, y = 0, cmd = '', nums = [];
		function dist(ax, ay, bx, by) { return Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay)); }
		function line(x1, y1) {
			var n = Math.max(1, Math.ceil(dist(x, y, x1, y1) / STEP));
			for (var i = 1; i <= n; i++) cur.push([x + (x1 - x) * i / n, y + (y1 - y) * i / n]);
			x = x1; y = y1;
		}
		function cubic(a, b, c, e, f, g) {
			var n = Math.max(3, Math.ceil((dist(x, y, a, b) + dist(a, b, c, e) + dist(c, e, f, g)) / STEP));
			for (var i = 1; i <= n; i++) {
				var t = i / n, u = 1 - t;
				cur.push([u * u * u * x + 3 * u * u * t * a + 3 * u * t * t * c + t * t * t * f,
					u * u * u * y + 3 * u * u * t * b + 3 * u * t * t * e + t * t * t * g]);
			}
			x = f; y = g;
		}
		function flush() {
			var need = { M: 2, L: 2, H: 1, V: 1, C: 6 }[cmd];
			if (!need) return;
			for (var i = 0; i + need <= nums.length; i += need) {
				if (cmd === 'M') { x = nums[i]; y = nums[i + 1]; cur = [[x, y]]; subs.push(cur); cmd = 'L'; need = 2; }
				else if (cmd === 'L') line(nums[i], nums[i + 1]);
				else if (cmd === 'H') line(nums[i], y);
				else if (cmd === 'V') line(x, nums[i]);
				else cubic(nums[i], nums[i + 1], nums[i + 2], nums[i + 3], nums[i + 4], nums[i + 5]);
			}
			nums = [];
		}
		var re = /([MLHVCZ])|(-?\d*\.?\d+(?:e[-+]?\d+)?)/g, m;
		while ((m = re.exec(d))) {
			if (m[1]) { flush(); cmd = m[1]; nums = []; }
			else nums.push(parseFloat(m[2]));
		}
		flush();
		subs.forEach(function (pts) {
			var a = pts[0], b = pts[pts.length - 1];
			if (pts.length > 2 && dist(a[0], a[1], b[0], b[1]) < 0.02) pts.pop();
		});
		return subs;
	}
	function bbox(pts) {
		var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		pts.forEach(function (q) {
			if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0];
			if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1];
		});
		return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, hw: (x1 - x0) / 2, hh: (y1 - y0) / 2 };
	}

	/* ---------- shader da Terra ---------- */
	var PUP = [0.37, 0.5];            // meia largura e meia altura da pupila pintada, em raios
	var SUN = norm([-0.86, 0.36, 0.36]);
	var VERT = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
	var FRAG = [
		'precision highp float;',
		'uniform vec2 uRes;uniform vec3 uGlobe;uniform mat3 uObj,uEarth;uniform vec3 uSun;',
		'uniform float uCloud,uFlat,uTex,uAux,uLid,uEdge;uniform vec2 uPupil;',
		'uniform sampler2D uDay,uMap;',
		'const float PI=3.14159265;',
		'vec2 eq(vec3 e){return vec2(atan(e.x,e.z)/(2.*PI)+.5,.5-asin(clamp(e.y,-1.,1.))/PI);}',
		// Na emenda leste/oeste a derivada de u dá um salto; calcula-se a derivada pelos dois
		// lados e usa-se a menor, para não aparecer uma linha no mapa.
		'vec4 look(sampler2D m,vec2 c,vec2 sc,vec2 of){',
		'#ifdef GRAD',
		' float v=fract(c.x+.5);vec2 a=vec2(dFdx(c.x),dFdy(c.x)),b=vec2(dFdx(v),dFdy(v));',
		' a.x=abs(a.x)<abs(b.x)?a.x:b.x;a.y=abs(a.y)<abs(b.y)?a.y:b.y;',
		' return texture2DGradEXT(m,c*sc+of,vec2(a.x,dFdx(c.y))*sc,vec2(a.y,dFdy(c.y))*sc);',
		'#else',
		' return texture2D(m,c*sc+of);',
		'#endif',
		'}',
		'vec3 spin(vec3 e,float a){float c=cos(a),s=sin(a);return vec3(e.x*c+e.z*s,e.y,-e.x*s+e.z*c);}',
		'float h3(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}',
		'float vn(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);',
		' return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),',
		'  mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z);}',
		'float cloudRaw(vec3 e){vec2 c=eq(e);c.y=clamp(c.y,.004,.996);return look(uMap,c,vec2(1.,.5),vec2(0.,.5)).r;}',
		// o mapa dá a forma; o ruído desfia as bordas e dá relevo de perto
		'float puff(float m,float n){return clamp(m*1.12-(1.-m)*n*.62*step(.004,m),0.,1.);}',
		'void main(){',
		' vec2 f=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y);',
		' vec2 d=(f-uGlobe.xy)/uGlobe.z;d.y=-d.y;',
		' float r=length(d),px=1./uGlobe.z;',
		' if(r>1.16){gl_FragColor=vec4(0.);return;}',
		' float disc=clamp((1.-r)/px+.5,0.,1.);',
		' vec2 dc=r>1.?d/r:d;',
		' float z=sqrt(max(0.,1.-dot(dc,dc)));',
		' vec3 n=vec3(dc,z);',
		' vec3 o=uObj*n;',
		' float ndl=dot(n,uSun);',
		' vec3 col=vec3(0.);',
		' if(disc>0.){',
		// Terra
		'  vec3 e=uEarth*o;',
		'  vec2 uv=eq(e);',
		'  vec3 alb=look(uDay,uv,vec2(1.),vec2(0.)).rgb;alb*=alb;',
		'  vec3 proc=mix(vec3(.004,.018,.06),vec3(.012,.05,.13),.5+.5*sin(e.y*3.+e.x*2.));',
		'  alb=mix(proc,alb,uTex);',
		'  vec3 ec=spin(e,uCloud);',
		'  vec3 se=spin(uEarth*(uObj*uSun),uCloud);',
		'  vec3 np=ec*34.;np+=vn(ec*13.)*1.6;',
		'  float fb=vn(np)*.5+vn(np*2.3)*.28+vn(np*5.1)*.15+vn(np*10.7)*.07;',
		'  float cr=cloudRaw(ec),cs=cloudRaw(normalize(ec+se*.009));',
		'  float cl=puff(cr,fb)*uAux;',
		'  float sh=cs*uAux;',
		// a face virada para o sol clareia; a oposta escurece
		'  float relief=clamp(1.+(cr-cs)*.9+(fb-.5)*.42*cr,.62,1.18);',
		'  float lights=look(uMap,vec2(uv.x,clamp(uv.y,.004,.996)),vec2(1.,.5),vec2(0.)).r*uAux;',
		'  float ocean=smoothstep(.0,.035,alb.b-max(alb.r,alb.g)*1.02)*uTex;',
		'  float day=smoothstep(-.12,.24,ndl);',
		'  float dif=max(ndl,0.);',
		'  vec3 warm=mix(vec3(1.,.50,.26),vec3(1.),smoothstep(.0,.34,ndl));',
		'  vec3 surf=alb*dif*2.5*warm;',
		'  surf*=1.-.5*sh*(1.-cl);',
		'  float spec=pow(max(reflect(-uSun,n).z,0.),26.)*ocean*(1.-cl)*(.55+.9*fb);',
		'  surf+=vec3(1.,.93,.80)*spec*.15*day;',
		'  surf=mix(surf,warm*vec3(.94,.97,1.)*(dif*1.02*relief+.012),cl*.94);',
		'  float night=1.-day;',
		'  surf+=vec3(1.,.70,.36)*pow(lights,1.25)*1.9*night*(1.-cl*.75);',
		'  surf+=vec3(.0011,.0014,.0020)*night;',
		'  float rim=pow(1.-z,3.);',
		'  float tw=exp(-pow(ndl/.2,2.));',
		'  vec3 sky=vec3(.20,.47,1.);',
		'  surf+=sky*day*(.035+rim*.95)+vec3(1.,.42,.14)*tw*rim*.42;',
		'  surf=sqrt(1.-exp(-surf*1.7));',
		// lado branco, com a pupila
		'  float wm=smoothstep(uEdge,uEdge+.26,-o.z+cl*.06);',
		'  float s=.56+.44*smoothstep(-.9,.75,dot(n,normalize(vec3(-.42,.5,.76))));',
		'  vec3 wc=mix(vec3(.9608)*vec3(s*.94,s*.97,s),vec3(.9608),uFlat);',
		'  vec2 q=o.xy/uPupil;float pf=length(q);',
		'#ifdef DERIV',
		'  float aw=max(fwidth(pf),1e-4);',
		'#else',
		'  float aw=1.5*px/min(uPupil.x,uPupil.y);',
		'#endif',
		'  float pm=clamp((1.-pf)/aw+.5,0.,1.)*step(o.z,0.);',
		'  wc=mix(wc,vec3(.0431,.0471,.0353),pm);',
		'  col=mix(surf,wc,wm);',
		' }',
		' float a=disc;col*=disc;',
		// atmosfera por fora do disco
		' if(r>1.-2.*px&&uFlat<1.){',
		'  vec3 nl=vec3(d/max(r,1e-4),0.);',
		'  float wl=smoothstep(uEdge,uEdge+.26,-(uObj*nl).z);',
		'  float nd=dot(nl,uSun);',
		'  float h=exp(-max(r-1.,0.)/.016)*(1.-wl)*(1.-uFlat);',
		'  vec3 hc=(vec3(.24,.52,1.)*smoothstep(-.3,.4,nd)*1.25+vec3(1.,.44,.14)*exp(-pow(nd/.24,2.))*.3)*h;',
		'  hc=sqrt(1.-exp(-hc*1.6));',
		'  col+=hc*(1.-disc);a+=max(hc.r,max(hc.g,hc.b))*(1.-disc);',
		' }',
		// pálpebras: só durante a piscada
		' if(uLid<1.){float lid=clamp((uLid*1.03*sqrt(max(0.,1.-d.x*d.x))-abs(d.y))/px+.5,0.,1.);col*=lid;a*=lid;}',
		' gl_FragColor=vec4(col,min(a,1.));',
		'}'
	].join('\n');

	function setupGL(canvas) {
		var gl = null;
		try { gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false }); } catch (e) { gl = null; }
		if (!gl) return null;
		var deriv = !!gl.getExtension('OES_standard_derivatives');
		var grad = deriv && !!gl.getExtension('EXT_shader_texture_lod');
		var aniso = gl.getExtension('EXT_texture_filter_anisotropic');
		function compile(type, src) {
			var s = gl.createShader(type);
			gl.shaderSource(s, src); gl.compileShader(s);
			return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
		}
		var vs = compile(gl.VERTEX_SHADER, VERT);
		var fs = compile(gl.FRAGMENT_SHADER, (deriv ? '#extension GL_OES_standard_derivatives : enable\n#define DERIV\n' : '') +
			(grad ? '#extension GL_EXT_shader_texture_lod : enable\n#define GRAD\n' : '') + FRAG);
		if (!vs || !fs) return null;
		var prog = gl.createProgram();
		gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
		if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
		gl.useProgram(prog);
		gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
		var loc = gl.getAttribLocation(prog, 'a');
		gl.enableVertexAttribArray(loc);
		gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
		var u = {};
		['uRes', 'uGlobe', 'uObj', 'uEarth', 'uSun', 'uCloud', 'uFlat', 'uTex', 'uAux', 'uLid', 'uEdge', 'uPupil', 'uDay', 'uMap']
			.forEach(function (n) { u[n] = gl.getUniformLocation(prog, n); });
		function tex(unit) {
			var t = gl.createTexture();
			gl.activeTexture(gl.TEXTURE0 + unit);
			gl.bindTexture(gl.TEXTURE_2D, t);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
			return t;
		}
		var texes = [tex(0), tex(1)];
		gl.uniform1i(u.uDay, 0); gl.uniform1i(u.uMap, 1);
		gl.uniform3fv(u.uSun, SUN);
		gl.uniform2fv(u.uPupil, PUP);
		gl.clearColor(0, 0, 0, 0);
		var maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
		return {
			webgl: true,
			maxTex: maxTex,
			lost: function () { return gl.isContextLost(); },
			upload: function (unit, img) {
				gl.activeTexture(gl.TEXTURE0 + unit);
				gl.bindTexture(gl.TEXTURE_2D, texes[unit]);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
				if (grad) {
					// com mipmaps, a emenda do mapa é corrigida no shader pelas derivadas
					gl.generateMipmap(gl.TEXTURE_2D);
					gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
					if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
				} else {
					gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
				}
			},
			draw: function (st) {
				gl.viewport(0, 0, canvas.width, canvas.height);
				gl.uniform2f(u.uRes, canvas.width, canvas.height);
				gl.uniform3f(u.uGlobe, st.cx * st.k, st.cy * st.k, st.R * st.k);
				gl.uniformMatrix3fv(u.uObj, false, tr(st.obj));
				gl.uniformMatrix3fv(u.uEarth, false, tr(st.earth));
				gl.uniform1f(u.uCloud, st.cloud);
				gl.uniform1f(u.uFlat, st.flat);
				gl.uniform1f(u.uTex, st.tex);
				gl.uniform1f(u.uAux, st.aux);
				gl.uniform1f(u.uLid, st.lid);
				gl.uniform1f(u.uEdge, st.edge);
				gl.clear(gl.COLOR_BUFFER_BIT);
				gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
			}
		};
	}

	// Sem WebGL: o mesmo movimento, desenhado em 2D com um planeta simples.
	function setup2D(canvas) {
		var g = canvas.getContext('2d');
		if (!g) return null;
		return {
			webgl: false, maxTex: 0,
			lost: function () { return false; },
			upload: function () {},
			draw: function (st) {
				var k = st.k, cx = st.cx * k, cy = st.cy * k, R = st.R * k, th = st.theta, c = Math.cos(th);
				g.setTransform(1, 0, 0, 1, 0, 0);
				g.clearRect(0, 0, canvas.width, canvas.height);
				if (st.flat < 1) {
					var halo = g.createRadialGradient(cx, cy, R * .97, cx, cy, R * 1.07);
					var ha = .55 * (1 - st.flat) * clamp01(1 - th / 2.4);
					halo.addColorStop(0, 'rgba(90,160,255,' + ha.toFixed(3) + ')'); halo.addColorStop(1, 'rgba(90,160,255,0)');
					g.fillStyle = halo; g.beginPath(); g.arc(cx, cy, R * 1.07, 0, 2 * PI); g.fill();
				}
				g.save();
				g.beginPath(); g.arc(cx, cy, R, 0, 2 * PI); g.clip();
				var e = g.createRadialGradient(cx - R * .5, cy - R * .55, R * .05, cx - R * .1, cy - R * .1, R * 1.25);
				e.addColorStop(0, '#4f93d8'); e.addColorStop(.45, '#16407c'); e.addColorStop(.8, '#061327'); e.addColorStop(1, '#020509');
				g.fillStyle = e; g.fillRect(cx - R, cy - R, 2 * R, 2 * R);
				// parte branca: abaixo do grande círculo que separa os dois hemisférios
				g.fillStyle = '#f5f5f5';
				if (st.flat >= 1) g.fillRect(cx - R, cy - R, 2 * R, 2 * R);
				else {
					g.beginPath();
					g.ellipse(cx, cy, R, R, 0, 0, PI, false);
					g.ellipse(cx, cy, R, Math.max(R * Math.abs(c), .01), 0, PI, 0, c > 0);
					g.closePath(); g.fill();
				}
				if (c < 0) {
					g.fillStyle = '#0b0c09';
					g.beginPath();
					g.ellipse(cx + st.gx * R, cy + (Math.sin(th) - st.gy) * R, PUP[0] * R, PUP[1] * R * -c, 0, 0, 2 * PI);
					g.fill();
				}
				g.restore();
				if (st.lid < 1) {
					g.globalCompositeOperation = 'destination-in';
					g.beginPath(); g.ellipse(cx, cy, R * 1.03, Math.max(R * 1.03 * st.lid, .01), 0, 0, 2 * PI); g.fill();
					g.globalCompositeOperation = 'source-over';
				}
			}
		};
	}

	/* ---------- abertura ---------- */
	var stopHero = null;

	function initHero() {
		var hero = $('.hero'), stage = $('.stage', hero), opening = $('.opening', stage);
		var mark = $('.mark', stage), eye = $('.eye', mark), letters = $$('.letter', mark);
		var wordmark = $('.wordmark', stage), canvas = $('.globe', stage), header = $('.top');
		if (!eye || letters.length !== 5 || !canvas || !wordmark || !opening) throw new Error('estrutura');

		// Geometria do O: contorno externo e contraforma (pupila), tirados do próprio path.
		var EYE_D = eye.getAttribute('d');
		var subs = flatten(EYE_D);
		if (subs.length !== 2 || subs[0].length < 40 || subs[1].length < 20) throw new Error('path');
		var O = bbox(subs[0]), P = bbox(subs[1]);
		// Cada ponto do contorno tem um par no círculo, na mesma direção a partir do centro.
		var hat = subs[0].map(function (q) { return [(q[0] - O.cx) / O.hw, (q[1] - O.cy) / O.hh]; });
		var ell = hat.map(function (q) { var l = Math.sqrt(q[0] * q[0] + q[1] * q[1]) || 1; return [q[0] / l, q[1] / l]; });
		// E cada ponto da contraforma tem um par na elipse da pupila pintada no globo.
		var pup = subs[1].map(function (q) { return [q[0] - P.cx, q[1] - P.cy]; });
		var pell = pup.map(function (q) {
			var l = Math.sqrt(q[0] * q[0] + q[1] * q[1]) || 1, c = q[0] / l, s = q[1] / l;
			var rr = 1 / Math.sqrt(c * c / (PUP[0] * PUP[0]) + s * s / (PUP[1] * PUP[1]));
			return [c * rr, s * rr];
		});

		// m = 0: disco de raio r0 com a pupila elíptica. m = 1: o O do logo, ponto por ponto.
		function eyePath(c0x, c0y, r0, m) {
			var cx = lerp(c0x, O.cx, m), cy = lerp(c0y, O.cy, m);
			var a = lerp(r0, O.hw, m), b = lerp(r0, O.hh, m);
			var s = 'M', i, x, y;
			for (i = 0; i < hat.length; i++) {
				x = cx + lerp(ell[i][0], hat[i][0], m) * a;
				y = cy + lerp(ell[i][1], hat[i][1], m) * b;
				s += (i ? 'L' : '') + x.toFixed(2) + ' ' + y.toFixed(2);
			}
			s += 'ZM';
			var px = lerp(c0x, P.cx, m), py = lerp(c0y, P.cy, m);
			for (i = 0; i < pup.length; i++) {
				x = px + lerp(pell[i][0] * r0, pup[i][0], m);
				y = py + lerp(pell[i][1] * r0, pup[i][1], m);
				s += (i ? 'L' : '') + x.toFixed(2) + ' ' + y.toFixed(2);
			}
			return s + 'Z';
		}

		// As letras deslizam para dentro da linha, uma a uma a partir do O, alternando cima e baixo.
		// O recorte fica no grupo, parado; só a letra se move.
		var NS = 'http://www.w3.org/2000/svg';
		var clip = document.createElementNS(NS, 'clipPath'), line = document.createElementNS(NS, 'rect');
		clip.setAttribute('id', 'lp-linha');
		line.setAttribute('x', '-2'); line.setAttribute('y', '0'); line.setAttribute('width', '200'); line.setAttribute('height', '34.01');
		clip.appendChild(line);
		var row = document.createElementNS(NS, 'g');
		row.setAttribute('clip-path', 'url(#lp-linha)');
		mark.insertBefore(clip, mark.firstChild);
		mark.insertBefore(row, eye);
		letters.forEach(function (el) { row.appendChild(el); });
		var ENTER = [[.075, -1], [.05, 1], [.025, -1], [0, 1], [.012, -1]]; // atraso e lado: V I Z I N

		// Orientação da Terra: o ponto (lon, lat) fica no meio do arco visível na abertura.
		var lon = (parseFloat(canvas.getAttribute('data-lon')) || -58) * PI / 180;
		var lat = (parseFloat(canvas.getAttribute('data-lat')) || -13) * PI / 180;
		var Pe = [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
		var Nt = norm([-Pe[1] * Pe[0], 1 - Pe[1] * Pe[1], -Pe[1] * Pe[2]]);
		var Et = cross(Nt, Pe);
		var c0 = norm([0, .82, .57]), u0 = norm([0, c0[2], -c0[1]]), r0v = [1, 0, 0];
		var roll = -0.2, cr = Math.cos(roll), sr = Math.sin(roll);
		var r1 = [r0v[0] * cr + u0[0] * sr, r0v[1] * cr + u0[1] * sr, r0v[2] * cr + u0[2] * sr];
		var u1 = [-r0v[0] * sr + u0[0] * cr, -r0v[1] * sr + u0[1] * cr, -r0v[2] * sr + u0[2] * cr];
		var M0 = mul(cols(Et, Nt, Pe), tr(cols(r1, u1, c0)));

		var painter = setupGL(canvas);
		if (!painter) {
			var flat2d = canvas.cloneNode(false);
			canvas.parentNode.replaceChild(flat2d, canvas);
			canvas = flat2d;
			painter = setup2D(canvas);
		}
		if (!painter) throw new Error('canvas');

		/* texturas: primeiro uma leve; no desktop, depois a grande */
		var texT = 0, auxT = 0, gotDay = false, gotAux = false;
		function fetchImg(url, cb) {
			var img = new Image();
			img.decoding = 'async';
			img.onload = function () { cb(img); };
			img.onerror = function () { cb(null); };
			img.src = url;
		}
		function loadTextures() {
			if (!painter.webgl) return;
			var p = painter;
			var conn = navigator.connection;
			var big = Math.max(window.innerWidth, window.innerHeight) * (window.devicePixelRatio || 1) >= 1300 &&
				window.innerWidth >= 900 && p.maxTex >= 4096 && !(conn && conn.saveData);
			function put(unit, img) {
				if (!img || p !== painter || p.lost()) return false;
				try { p.upload(unit, img); } catch (e) { return false; }
				return true;
			}
			fetchImg(big ? '/earth/dia-1k.jpg' : '/earth/dia-2k.jpg', function (img) {
				if (put(0, img)) gotDay = true;
				if (big) fetchImg('/earth/dia-4k.webp', function (img4) { if (put(0, img4)) gotDay = true; });
			});
			fetchImg(big ? '/earth/aux-2k.jpg' : '/earth/aux-1k.jpg', function (img) { if (put(1, img)) gotAux = true; });
		}
		loadTextures();

		var L = null, target = 0, cur = -1, applied = -1, raf = 0, last = 0, clock = 0;
		var inView = true, alive = true, finalSet = false;
		var mouse = null, mouseAt = -9, gx = 0, gy = 0, blinkAt = -9, blinked = false, nextBlink = 0;
		var GLOBE_END = .70;
		// Ritmo: a rolagem demora no giro e passa mais rápido pelo olho parado.
		var PACE = [[0, 0], [.60, .53], [.665, .62], [.715, .70], [1, 1]];
		function pace(p) {
			for (var i = 1; i < PACE.length; i++)
				if (p <= PACE[i][0]) return lerp(PACE[i - 1][1], PACE[i][1], range(p, PACE[i - 1][0], PACE[i][0]));
			return 1;
		}

		function layout() {
			var sr = stage.getBoundingClientRect(), mr = mark.getBoundingClientRect(), or = opening.getBoundingClientRect();
			if (!mr.width || !sr.height) return;
			var W = sr.width, H = sr.height, s = mr.width / 196;
			var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
			var k = Math.min(dpr, Math.sqrt(2400000 / (W * H)));
			var cw = Math.round(W * k), ch = Math.round(H * k);
			if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
			var R0 = Math.max(.62 * W, .56 * H);
			var arcTop = Math.max(or.bottom - sr.top + .04 * H, .59 * H);
			var ox = mr.left - sr.left, oy = mr.top - sr.top;
			L = {
				W: W, H: H, k: cw / W, s: s, ox: ox, oy: oy,
				R0: R0, cy0: arcTop + R0,
				R1: Math.min(.29 * H, .36 * W), cy1: oy + 17 * s
			};
			applied = -1;
		}

		function readScroll() {
			var hr = hero.getBoundingClientRect();
			var total = hr.height - stage.offsetHeight;
			target = total > 0 ? clamp01(-hr.top / total) : 0;
		}

		var st = { k: 1, cx: 0, cy: 0, R: 1, theta: 0, obj: null, earth: null, cloud: 0, flat: 0, tex: 0, aux: 0, lid: 1, edge: .04, gx: 0, gy: 0 };

		function apply(p, dt) {
			// título e botões da abertura saem para cima
			var o = range(p, .02, .13);
			opening.style.opacity = (1 - o).toFixed(3);
			opening.style.transform = 'translate3d(0,' + (-o * L.H * .12).toFixed(1) + 'px,0)';
			opening.style.visibility = o >= 1 ? 'hidden' : 'visible';

			// a Terra sobe, encolhe e gira para cima
			var rise = soft(range(p, .015, .47));
			var theta = PI * soft(range(p, .05, .56));
			var R = Math.exp(lerp(Math.log(L.R0), Math.log(L.R1), rise));
			var cy = lerp(L.cy0, L.cy1, rise), cx = L.W / 2;
			var flat = soft(range(p, .63, .685));

			// o olho acompanha o ponteiro (ou passeia sozinho) enquanto encara a pessoa
			var life = soft(range(p, .52, .58)) * (1 - soft(range(p, .625, .675)));
			var tx = 0, ty = 0;
			if (life > 0) {
				if (mouse && clock - mouseAt < 4) {
					tx = Math.max(-1, Math.min(1, (mouse[0] - cx) / (L.W * .5))) * .34;
					ty = Math.max(-1, Math.min(1, (cy - mouse[1]) / (L.H * .5))) * .26;
				} else {
					tx = .2 * Math.sin(clock * .8) + .06 * Math.sin(clock * 2.3);
					ty = .1 * Math.sin(clock * 1.1 + 1.3);
				}
			}
			var follow = 1 - Math.exp(-dt * 7);
			gx += (tx * life - gx) * follow; gy += (ty * life - gy) * follow;
			if (life === 0 && Math.abs(gx) + Math.abs(gy) < .002) { gx = 0; gy = 0; }

			// piscada: uma ao chegar e depois de vez em quando
			if (p < .45) blinked = false;
			if (life > .9 && (!blinked || clock > nextBlink)) { blinked = true; blinkAt = clock; nextBlink = clock + 3.5 + Math.random() * 3; }
			var bt = (clock - blinkAt) / .3, lid = 1;
			if (bt >= 0 && bt < 1 && life > 0) lid = Math.abs(Math.cos(bt * PI)) * .96 + .04;

			if (p < GLOBE_END) {
				canvas.style.visibility = 'visible';
				st.k = L.k; st.cx = cx; st.cy = cy; st.R = R; st.theta = theta; st.flat = flat; st.lid = lid; st.gx = gx; st.gy = gy;
				st.obj = tr(mul(mul(rotY(gx), rotX(-gy)), rotX(-theta)));
				st.earth = mul(rotY(-clock * .012), M0);
				st.cloud = clock * .004;
				st.edge = lerp(.04, -.5, range(theta / PI, .5, .96));
				texT += ((gotDay ? 1 : 0) - texT) * (1 - Math.exp(-dt * 2.2));
				auxT += ((gotAux ? 1 : 0) - auxT) * (1 - Math.exp(-dt * 2.2));
				st.tex = texT > .995 ? 1 : texT; st.aux = auxT > .995 ? 1 : auxT;
				painter.draw(st);
			} else {
				canvas.style.visibility = 'hidden';
			}

			// o <path> entra por cima do disco já plano, vira o O e abre a contraforma exata
			var eyeOn = range(p, .685, .698);
			eye.style.opacity = eyeOn.toFixed(3);
			if (eyeOn > 0) {
				var m = inOut(range(p, .70, .835));
				if (m >= 1) {
					if (!finalSet) { eye.setAttribute('d', EYE_D); finalSet = true; }
				} else {
					eye.setAttribute('d', eyePath((cx - L.ox) / L.s, (L.cy1 - L.oy) / L.s, L.R1 / L.s, m));
					finalSet = false;
				}
			}

			// letras e nome
			for (var i = 0; i < 5; i++) {
				var at = .80 + ENTER[i][0], w = 1 - Math.pow(1 - range(p, at, at + .085), 4);
				letters[i].style.opacity = w > 0 ? '1' : '0';
				letters[i].setAttribute('transform', 'translate(0 ' + ((1 - w) * 35 * ENTER[i][1]).toFixed(2) + ')');
			}
			var wt = out(range(p, .905, .975));
			wordmark.style.opacity = wt.toFixed(3);
			wordmark.style.transform = 'translate3d(0,' + ((1 - wt) * 18).toFixed(2) + 'px,0)';
		}

		function frame(now) {
			raf = 0;
			if (!alive) return;
			var dt = Math.min((now - (last || now)) / 1000, .1);
			last = now; clock += dt;
			if (!L) layout();
			if (L) {
				readScroll();
				if (cur < 0) cur = target;
				cur += (target - cur) * (1 - Math.exp(-dt * 10));
				if (Math.abs(target - cur) < .0003) cur = target;
				// Depois que o globo some, só redesenha quando o progresso muda.
				if (pace(cur) < GLOBE_END || cur !== applied) { apply(pace(cur), dt); applied = cur; }
			}
			schedule();
		}
		function schedule() {
			if (alive && !raf && inView && !document.hidden) raf = requestAnimationFrame(frame);
		}

		var io = new IntersectionObserver(function (es) { inView = es[es.length - 1].isIntersecting; last = 0; schedule(); });
		io.observe(hero);
		function onVis() { last = 0; schedule(); }
		function onResize() { L = null; schedule(); }
		function onMove(e) { var sr = stage.getBoundingClientRect(); mouse = [e.clientX - sr.left, e.clientY - sr.top]; mouseAt = clock; }
		document.addEventListener('visibilitychange', onVis);
		window.addEventListener('resize', onResize);
		window.addEventListener('pointermove', onMove, { passive: true });
		var ro = window.ResizeObserver ? new ResizeObserver(onResize) : null;
		if (ro) ro.observe(stage);
		canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); });
		canvas.addEventListener('webglcontextrestored', function () {
			var again = setupGL(canvas);
			if (again) { painter = again; gotDay = gotAux = false; texT = auxT = 0; loadTextures(); applied = -1; schedule(); }
		});
		schedule();

		stopHero = function () {
			alive = false;
			if (raf) cancelAnimationFrame(raf);
			io.disconnect();
			if (ro) ro.disconnect();
			document.removeEventListener('visibilitychange', onVis);
			window.removeEventListener('resize', onResize);
			window.removeEventListener('pointermove', onMove);
			eye.setAttribute('d', EYE_D);
			letters.forEach(function (el) { mark.insertBefore(el, eye); el.removeAttribute('transform'); });
			if (clip.parentNode) clip.parentNode.removeChild(clip);
			if (row.parentNode) row.parentNode.removeChild(row);
			[eye, wordmark, canvas, opening].concat(letters).forEach(function (el) {
				el.removeAttribute('style');
			});
		};
	}

	/* ---------- cenas ligadas à rolagem ---------- */
	var SCENES = {
		// gravação: marca a área, grava com o envio subindo junto, para e copia o link
		rec: function (el) {
			var area = $('.area', el), bar = $('.recbar', el), time = $('.time', el), up = $('.up i', el), pct = $('.pct', el);
			var toast = $('.toast', el), cursor = $('.cursor', el), bars = $$('.chart i', el), lines = $$('.lines b', el);
			var H = [.42, .58, .5, .74, .92, .66, .8];
			return function (p) {
				var a = out(range(p, .02, .16));
				area.style.clipPath = 'inset(-3em ' + ((1 - a) * 100).toFixed(1) + '% ' + ((1 - a) * 100).toFixed(1) + '% -2px)';
				var rec = range(p, .18, .80), on = p >= .18 && p < .80, done = p >= .80;
				var sec = Math.round(rec * 84);
				time.textContent = Math.floor(sec / 60) + ':' + ('0' + sec % 60).slice(-2);
				var sent = done ? 1 : Math.max(0, rec - .045) * .97;
				up.style.transform = 'scaleX(' + sent.toFixed(4) + ')';
				pct.textContent = done ? 'Enviado' : p < .18 ? 'Pronto' : 'Enviando ' + Math.round(sent * 100) + '%';
				bar.classList.toggle('live', on);
				bars.forEach(function (b, i) { b.style.setProperty('--v', (H[i] * out(range(rec, i * .11, i * .11 + .3))).toFixed(3)); });
				lines.forEach(function (b, i) { b.style.transform = 'scaleX(' + out(range(rec, i * .06, i * .06 + .2)).toFixed(3) + ')'; });
				var cxp = p < .18 ? lerp(35.5, 90.5, a) : lerp(56, 84, soft(rec));
				var cyp = p < .18 ? lerp(10, 49, a) : 40 - 16 * Math.sin(rec * PI) * (.6 + .4 * Math.sin(rec * 9));
				if (done) { var q = soft(range(p, .80, .86)); cxp = lerp(86, 71, q); cyp = lerp(40, 59.5, q); }
				cursor.style.transform = 'translate(' + cxp.toFixed(2) + 'cqw,' + cyp.toFixed(2) + 'cqw)';
				var t = out(range(p, .86, .93));
				toast.style.opacity = t.toFixed(3);
				toast.style.transform = 'translate3d(0,' + ((1 - t) * -14).toFixed(1) + 'px,0)';
			};
		},
		// Drive: as pastas se abrem uma a uma e o vídeo pousa no mês
		drive: function (el) {
			var rows = $$('[data-step]', el);
			var now = new Date();
			try {
				var parts = {};
				new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
					.formatToParts(now).forEach(function (x) { parts[x.type] = x.value; });
				var MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
				$('.d-year', el).textContent = parts.year;
				$('.d-month', el).textContent = parts.month + ' - ' + MONTHS[+parts.month - 1];
				$('.d-file', el).textContent = parts.year + '-' + parts.month + '-' + parts.day + ' ' + parts.hour + 'h' + parts.minute + ' - Seu vídeo';
			} catch (e) { /* fica o exemplo do HTML */ }
			return function (p) {
				rows.forEach(function (r, i) {
					var t = out(range(p, .06 + i * .2, .24 + i * .2));
					r.style.opacity = t.toFixed(3);
					r.style.transform = 'translate3d(' + ((1 - t) * (i === 3 ? 60 : -18)).toFixed(1) + 'px,0,0)';
				});
			};
		},
		// chave: as palavras viram legenda e o título é escrito a partir delas
		key: function (el) {
			var words = $$('.caption span', el), typed = $('.typed', el), wave = $('.wave', el), demo = $('.demo', el);
			var full = typed.textContent, bars = [], N = 44;
			for (var i = 0; i < N; i++) { var b = document.createElement('i'); wave.appendChild(b); bars.push(b); }
			function h(i) { var x = Math.sin(i * 12.9898) * 43758.5453; x -= Math.floor(x); return .18 + .82 * x * Math.sin((i + .5) / N * PI); }
			bars.forEach(function (b, i) { b.style.setProperty('--v', h(i).toFixed(3)); });
			var sw = $('.switch', el), label = $('.switch-label', el);
			if (sw) {
				sw.hidden = false;
				sw.addEventListener('click', function () {
					var onNow = sw.getAttribute('aria-pressed') !== 'true';
					sw.setAttribute('aria-pressed', String(onNow));
					label.textContent = onNow ? 'Com chave' : 'Sem chave';
					demo.classList.toggle('nokey', !onNow);
				});
			}
			return function (p) {
				var sp = range(p, .06, .62);
				var nw = Math.round(sp * words.length), nb = Math.round(sp * N);
				words.forEach(function (w, i) { w.classList.toggle('on', i < nw); });
				bars.forEach(function (b, i) { b.classList.toggle('on', i < nb); });
				var nc = Math.round(range(p, .66, .92) * full.length);
				typed.textContent = full.slice(0, nc);
				typed.classList.toggle('typing', nc < full.length);
			};
		}
	};

	function initScenes() {
		var scenes = $$('[data-scene]').map(function (el) {
			var make = SCENES[el.getAttribute('data-scene')];
			return make ? { el: el, fn: make(el), last: -1 } : null;
		}).filter(Boolean);
		var header = $('.top'), hero = $('.hero'), queued = false;
		function update() {
			queued = false;
			var vh = window.innerHeight;
			if (header && hero) header.classList.toggle('solid', hero.getBoundingClientRect().bottom < 70);
			scenes.forEach(function (s) {
				var r = s.el.getBoundingClientRect();
				if (r.bottom < -80 || r.top > vh + 80) return;
				var total = r.height - vh;
				var p = total > 0 ? clamp01(-r.top / total) : 1;
				if (p !== s.last) { s.fn(p); s.last = p; }
			});
		}
		function queue() { if (!queued) { queued = true; requestAnimationFrame(update); } }
		window.addEventListener('scroll', queue, { passive: true });
		window.addEventListener('resize', queue);
		scenes.forEach(function (s) { s.fn(0); });
		update();
	}

	/* ---------- controle de velocidade (funciona sem animação também) ---------- */
	function initSpeed() {
		var box = $('.speed');
		if (!box) return;
		var num = $('.num', box), cs = $('.calc-speed', box), ct = $('.calc-time', box), track = $('.track i', box);
		function set(v) {
			var label = String(v).replace('.', ',');
			var secs = Math.round(600 / v), m = Math.floor(secs / 60), s = secs % 60;
			num.textContent = label;
			cs.textContent = label + 'x';
			ct.textContent = m + ' min' + (s ? ' ' + s + ' s' : '');
			// a barra percorre o "vídeo" no tempo real proporcional: 12 s em 1x
			track.style.setProperty('--dur', (12 / v).toFixed(3) + 's');
		}
		$$('input[name="vel"]', box).forEach(function (r) {
			r.addEventListener('change', function () { if (r.checked) set(parseFloat(r.value)); });
			if (r.checked) set(parseFloat(r.value));
		});
	}

	/* ---------- fechamento: a pupila gigante acompanha o ponteiro ---------- */
	function initClosing() {
		var sec = $('.closing'), pupil = sec && $('.pupil', sec), copy = sec && $('.closing-copy', sec);
		if (!pupil || !copy) return;
		var tx = 0, ty = 0, x = 0, y = 0, raf = 0;
		function step() {
			raf = 0;
			x += (tx - x) * .12; y += (ty - y) * .12;
			pupil.setAttribute('transform', 'translate(' + x.toFixed(3) + ' ' + y.toFixed(3) + ')');
			var k = sec.querySelector('.bigeye').getBoundingClientRect().width / 49.65;
			copy.style.transform = 'translate(-50%,-50%) translate3d(' + (x * k).toFixed(1) + 'px,' + (y * k).toFixed(1) + 'px,0)';
			if (Math.abs(tx - x) + Math.abs(ty - y) > .004) raf = requestAnimationFrame(step);
		}
		sec.addEventListener('pointermove', function (e) {
			if (e.pointerType === 'touch') return;
			var r = sec.getBoundingClientRect();
			tx = ((e.clientX - r.left) / r.width - .5) * 2.4;
			ty = ((e.clientY - r.top) / r.height - .5) * 1.4;
			if (!raf) raf = requestAnimationFrame(step);
		}, { passive: true });
		sec.addEventListener('pointerleave', function () { tx = ty = 0; if (!raf) raf = requestAnimationFrame(step); });
	}

	function start() {
		initSpeed();
		if (!animated) {
			// parado: as demonstrações ficam no estado final, com a data de hoje e a chave funcionando
			try { $$('[data-scene]').forEach(function (el) { var make = SCENES[el.getAttribute('data-scene')]; if (make) make(el)(1); }); } catch (e) { /* fica o HTML */ }
			return;
		}
		try { initHero(); } catch (e) { root.classList.remove('anim'); animated = false; return; }
		try { initScenes(); initClosing(); } catch (e) { /* as cenas ficam no estado final do HTML */ }
	}
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
	else start();

	// Se a pessoa ligar "reduzir movimento" com a página aberta, recarrega no modo parado.
	if (motion && animated) {
		var onMotion = function () { if (motion.matches) window.location.reload(); };
		if (motion.addEventListener) motion.addEventListener('change', onMotion);
		else if (motion.addListener) motion.addListener(onMotion);
	}
})();
