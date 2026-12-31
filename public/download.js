// Página de download: destaca o sistema de quem visita, aplica a regra do botão
// (entrar, ser autorizado, baixar) e troca para os passos depois do clique.
(function () {
	'use strict';
	var $ = function (id) { return document.getElementById(id); };
	var page = document.querySelector('.page'), eye = window.GravadorOlho || { look: function () {}, rest: function () {}, got: function () {}, refresh: function () {} };
	var ua = navigator.userAgent;
	var phone = /Android|iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
	var os = phone ? 'phone' : /Windows/.test(ua) ? 'win' : /Macintosh|Mac OS X/.test(ua) ? 'mac' : 'other';
	var NAME = { mac: 'Mac', win: 'Windows' };
	var FILE = { mac: '/api/release/Gravador.zip', win: '/api/release/Gravador-Setup.exe' };
	var NOTE = { mac: 'macOS 15.2 ou mais novo, com chip Apple ou Intel.', win: 'Windows 10 ou 11, 64 bits.' };
	var me = null, rel = { mac: null, win: 'gate' }; // win: 'gate' (ainda não dá para saber), 'soon' ou { version, size }

	// O sistema da pessoa vem primeiro e ganha o botão em destaque. O outro continua à vista.
	if (os === 'win') $('mac').before($('win'));
	if (phone) {
		page.classList.add('is-phone');
		$('phone').hidden = false;
		document.querySelector('h1').textContent = 'O Gravador roda no computador.';
		$('phone').querySelector('p').textContent = 'Copie o link e abra esta página no seu Mac ou PC para baixar o app.';
	}
	var link = location.origin + '/download';
	$('copy').addEventListener('click', function () {
		var done = function () { $('copied').textContent = 'Link copiado: ' + link.replace(/^https?:\/\//, ''); $('copy').textContent = 'Copiado'; };
		var manual = function () { $('copied').textContent = 'Copie este endereço: ' + link.replace(/^https?:\/\//, ''); };
		if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(link).then(done, manual); else manual();
	});

	function size(bytes) { return bytes > 0 ? Math.max(1, Math.round(bytes / 1048576)) + ' MB' : ''; }
	function button(id, o) {
		var b = $(id);
		b.textContent = o.label;
		b.className = 'btn ' + (o.main ? 'btn-lime' : 'btn-line');
		if (o.href) { b.setAttribute('href', o.href); b.removeAttribute('aria-disabled'); b.removeAttribute('role'); }
		else { b.removeAttribute('href'); b.setAttribute('aria-disabled', 'true'); b.setAttribute('role', 'link'); }
		if (o.file) { b.setAttribute('download', ''); b.dataset.get = o.file; } else { b.removeAttribute('download'); delete b.dataset.get; }
	}
	function tag(row, text, soon) {
		var t = $(row).querySelector('[data-tag]');
		t.hidden = !text; t.textContent = text || ''; t.classList.toggle('soon', !!soon);
	}

	function render() {
		var approved = me && me.status === 'approved', waiting = me && !approved;
		$('enter').textContent = me ? 'Biblioteca' : 'Entrar';
		$('enter').href = me ? '/' : '/login';
		$('browser').href = me ? '/' : '/login';
		$('notice').hidden = !waiting;
		if (waiting) $('notice').textContent = 'O download é liberado quando o Studio Vizion autorizar o seu acesso.';
		['mac', 'win'].forEach(function (k) {
			var main = os === k, info = rel[k], soon = k === 'win' && info === 'soon';
			tag(k, soon ? 'Em breve' : main ? 'Seu sistema' : '', soon);
			$(k).querySelector('.how').hidden = soon;
			var again = $('passos-' + k).querySelector('.again');
			again.hidden = !(approved && !soon);
			if (soon) {
				$(k + 'Note').textContent = 'O app para Windows ainda não saiu. Por enquanto, grave pelo Chrome ou pelo Edge, sem instalar nada.';
				button(k + 'Button', { label: 'Gravar pelo navegador', href: me ? '/' : '/login', main: main });
				return;
			}
			var extra = info && info.version ? 'Versão ' + info.version + (size(info.size) ? ', ' + size(info.size) : '') + '. ' : '';
			$(k + 'Note').textContent = extra + NOTE[k];
			if (!me) button(k + 'Button', { label: 'Entrar para baixar', href: '/auth/login?next=download', main: main });
			else if (!approved) button(k + 'Button', { label: 'Aguardando autorização', main: false });
			else button(k + 'Button', { label: 'Baixar para ' + NAME[k], href: FILE[k], file: k, main: main });
		});
		eye.rest(os === 'mac' || os === 'win' ? $(os + 'Button') : null);
		eye.refresh();
	}

	// Passos: aparecem depois do clique em baixar, ou pelo link "Como instalar".
	var view = null, opener = null;
	function show(k, got, push) {
		view = k;
		page.classList.remove('view-mac', 'view-win');
		if (k) {
			page.classList.add('view-' + k);
			var box = $('passos-' + k), h = box.querySelector('h2'), lede = box.querySelector('.steps-lede');
			h.textContent = got ? h.dataset.got : h.dataset.how;
			lede.textContent = got ? lede.dataset.got : '';
			document.title = (got ? 'Baixando' : 'Como instalar') + ' | Gravador Vizion';
			if (push) history.pushState({ steps: k }, '', '#passos-' + k);
			scrollTo(0, 0);
			h.focus({ preventScroll: true });
		} else {
			document.title = 'Baixar | Gravador Vizion';
			if (opener && opener.focus) opener.focus({ preventScroll: true });
		}
		eye.look(null);
		eye.got(!!(k && got));
		eye.refresh();
	}
	document.addEventListener('click', function (e) {
		var a = e.target.closest && e.target.closest('a');
		if (!a) return;
		if (a.getAttribute('aria-disabled') === 'true') { e.preventDefault(); return; }
		if (a.dataset.get) { opener = a; var k = a.dataset.get; setTimeout(function () { show(k, true, true); }, 80); return; } // o download segue pelo próprio link
		if (a.dataset.steps) { e.preventDefault(); opener = a; show(a.dataset.steps, false, true); return; }
		if (a.hasAttribute('data-back')) { e.preventDefault(); if (history.state && history.state.steps) history.back(); else show(null); }
	});
	addEventListener('popstate', function (e) { show(e.state && e.state.steps ? e.state.steps : null, false, false); });

	// O olho acompanha a linha em que a pessoa está.
	['mac', 'win'].forEach(function (k) {
		var row = $(k), b = $(k + 'Button');
		row.addEventListener('pointerenter', function () { eye.look(b); });
		row.addEventListener('pointerleave', function () { eye.look(null); });
		row.addEventListener('focusin', function () { eye.look(b); });
		row.addEventListener('focusout', function () { eye.look(null); });
	});

	render();
	if (/^#passos-(mac|win)$/.test(location.hash)) show(location.hash.slice(8), false, false);

	fetch('/api/release/windows.json').then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { rel.win = j || 'soon'; render(); }, function () { rel.win = 'soon'; render(); });
	fetch('/api/me').then(function (r) { return r.ok ? r.json() : null; }).then(function (user) {
		me = user; render();
		if (!me || me.status !== 'approved') return;
		// As versões só respondem para quem já foi autorizado.
		fetch('/api/release/version.json').then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { rel.mac = j; render(); }).catch(function () {});
	}).catch(function () {});
})();
