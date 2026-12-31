// Gravador para Windows: junta janelas, gravação, envio, bandeja, atalhos e atualização.
const { app, BrowserWindow, Menu, Tray, clipboard, desktopCapturer, globalShortcut, ipcMain, nativeImage, net,
	powerMonitor, powerSaveBlocker, safeStorage, screen, session, shell } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { Api } = require("./lib/api.js");
const { Job } = require("./lib/job.js");
const { Sender } = require("./lib/sender.js");
const { Updater } = require("./lib/updater.js");
const { Connector } = require("./lib/connect.js");
const { Prefs, Account } = require("./lib/store.js");
const { tokenFrom } = require("./lib/protocol.js");
const movie = require("./lib/movie.js");
const ui = require("./lib/windows.js");

const WINDOWS = process.platform === "win32";
const APP_ID = "com.studiovizion.gravador";
const PAUSE_KEY = "Alt+Shift+P";

// O que toca o sistema fica aqui, para os testes trocarem. O app instalado nunca aceita troca.
const system = {
	base: "https://capture.studiovizion.com",
	open: (url) => shell.openExternal(url),
	copy: (text) => clipboard.writeText(text),
	show: (win, focus) => (focus ? win.show() : win.showInactive()),
	sources: (options) => desktopCapturer.getSources(options),
	capture: async (source, audio) => ({ video: { id: source.id, name: source.name }, ...(audio ? { audio: "loopback" } : {}) }),
	install: (file) => spawn(file, Updater.arguments, { detached: true, stdio: "ignore" }).unref(),
	loopback: WINDOWS,
	shortcuts: true,
};
if (!app.isPackaged && process.env.GRAVADOR_TESTE) require(process.env.GRAVADOR_TESTE)(system);

if (WINDOWS) {
	app.setAppUserModelId(APP_ID);
	app.setAsDefaultProtocolClient("gravador");
}

let state = "idle"; // idle | preparing | recording | paused | finishing
let prefs, account, api, sender, updater, connector, tray;
let launcher, recorder, bubble, controls, countdown, card;
let release = null, updating = null, checkedAt = 0;
let notice = null; // aviso dentro da janela inicial, no lugar de diálogos
let offer = null; // conta nova oferecida por um link do site
let asked = false; // a pessoa clicou em Conectar aqui no app
let current = null; // { job, plan, elapsed, since, failed }
let lastPlan = null, quitting = false, blocker = null, bubbleOn = false, cardJob = null, cardTimer = null, cardHover = false;
let shortcutOk = true, sources = [];

if (!app.requestSingleInstanceLock()) {
	app.quit(); // a janela que já está aberta recebe os argumentos por "second-instance"
} else {
	app.on("second-instance", (_event, argv) => {
		const token = tokenFrom(argv);
		if (token) offerAccount(token);
		else if (state === "idle") showLauncher();
	});
	// No macOS (só em desenvolvimento) o endereço chega por este evento.
	app.on("open-url", (event, url) => {
		event.preventDefault();
		const token = tokenFrom([url]);
		if (token) app.whenReady().then(() => offerAccount(token));
	});
	app.on("web-contents-created", (_event, contents) => ui.lock(contents));
	app.on("window-all-closed", () => {}); // continua na bandeja
	app.on("before-quit", beforeQuit);
	app.whenReady().then(start);
}

async function start() {
	const folder = app.getPath("userData");
	ui.serve();
	prefs = new Prefs(folder);
	account = new Account(folder, safeStorage);
	const fetch = (url, options) => net.fetch(url, options);
	api = new Api({ base: system.base, fetch, token: () => account.token });
	sender = new Sender({ api, fetch, movie });
	updater = new Updater({ api, folder: path.join(folder, "atualizacao"), version: app.getVersion() });
	connector = new Connector({
		base: system.base, fetch, open: openSite,
		done: async (token, email) => useAccount(token, await api.me(token).catch(() => ({ email }))),
		failed: (message) => { asked = false; tell(message, "connect"); },
	});
	session.defaultSession.setDisplayMediaRequestHandler((request, done) => {
		const own = request.frame && request.frame.url === `${ui.ORIGIN}/recorder.html`;
		if (!own || !current) return done(null);
		system.capture(current.plan.source, current.plan.systemAudio && request.audioRequested).then(done, () => done(null));
	});

	makeWindows();
	listen();
	makeTray();
	registerShortcuts();
	sender.on("change", (job) => {
		if (kept.has(job)) announce(job);
		if (job === cardJob) drawCard();
		drawLauncher();
	});
	sender.on("finished", (job) => { kept.delete(job); drawLauncher(); });
	sender.on("recovered", (job) => { kept.add(job); drawLauncher(); });
	powerMonitor.on("resume", () => sender.kick());
	screen.on("display-removed", () => { if (bubbleOn) placeBubble(); });

	const token = tokenFrom(process.argv);
	if (token) offerAccount(token);
	else if (!process.argv.includes("--oculto")) showLauncher();
	refreshAccount();
	checkUpdate();
	setInterval(checkUpdate, 6 * 3600_000).unref();
	sender.recover(Job.pending(pendingFolder())).catch(() => {});
	// Envio que falhou tenta de novo sozinho de tempos em tempos.
	setInterval(() => failedJobs().forEach((job) => { if (!job.view.gone) sender.retry(job); }), 15 * 60_000).unref();
}

const pendingFolder = () => path.join(app.getPath("userData"), "pendentes");
const kept = new Set(); // gravações terminadas que ainda não foram apagadas daqui
const failedJobs = () => [...kept].filter((job) => job.view.status === "failed");

/* ---------- janelas ---------- */

function makeWindows() {
	launcher = ui.create("launcher", { width: 420, height: 640, minimizable: true });
	launcher.on("close", (event) => {
		if (quitting) return;
		event.preventDefault();
		hideLauncher();
	});
	recorder = makeRecorder();
	bubble = ui.create("bubble", { ...ui.floating, width: 220, height: 220, transparent: true, backgroundColor: "#00000000", hasShadow: false });
	ui.float(bubble);
	controls = ui.create("controls", { ...ui.floating, width: 336, height: 60 });
	ui.float(controls);
	controls.setContentProtection(true); // fora do vídeo
	countdown = ui.create("countdown", { ...ui.floating, width: 200, height: 200, transparent: true, backgroundColor: "#00000000", hasShadow: false, focusable: false });
	countdown.setIgnoreMouseEvents(true);
	countdown.setContentProtection(true);
	ui.float(countdown);
	card = ui.create("card", { ...ui.floating, width: 320, height: 238 });
	for (const win of [bubble, controls, countdown, card]) win.on("close", (event) => { if (!quitting) event.preventDefault(); });
}

function makeRecorder() {
	const win = ui.create("recorder", { width: 320, height: 200, skipTaskbar: true });
	win.webContents.on("render-process-gone", () => {
		if (win !== recorder) return;
		// O que já foi gravado está no disco: encerra e envia.
		recorder = makeRecorder();
		if (!quitting) recorderFailed("O gravador parou de responder.");
		win.destroy();
	});
	return win;
}

/** Chama uma função da tela de gravação, como se fosse um clique (exigência para capturar a tela). */
async function inRecorder(name, payload) {
	await recorder.loaded;
	const reply = await recorder.webContents.executeJavaScript(`gravar.${name}(${JSON.stringify(payload ?? null)})`, true)
		.catch(() => { throw new Error("A gravação falhou. Feche o Gravador, abra de novo e tente outra vez."); });
	if (reply?.error) throw Object.assign(new Error(reply.error.message), { code: reply.error.code });
	return reply;
}

const send = (win, channel, data) => { if (!win.isDestroyed()) win.webContents.send(channel, data); };

async function show(win, focus = false) {
	await win.loaded;
	if (!win.isDestroyed()) system.show(win, focus);
}

/* ---------- janela inicial ---------- */

function launcherState() {
	const jobs = sender.active.filter((job) => job.meta.done && !job.meta.live);
	return {
		connected: Boolean(account.token), email: account.email, access: account.access ?? null, asked,
		offer: offer && { email: offer.email }, notice, prefs: prefs.values, shortcutOk, pauseKey: PAUSE_KEY,
		loopback: system.loopback, version: app.getVersion(), autostart: autostart(),
		update: release && { version: release.version, progress: updating },
		sending: jobs.length, failed: failedJobs().map((job) => ({ title: job.meta.title, message: job.view.message, auth: /[Cc]onecte/.test(job.view.message) })),
	};
}

function drawLauncher() {
	if (launcher.isVisible()) send(launcher, "state", launcherState());
}

function showLauncher(view = "home") {
	if (state !== "idle") return;
	ui.place(launcher, launcher.isVisible() ? screen.getDisplayMatching(launcher.getBounds()) : ui.cursorDisplay(), { width: 420, height: 640 });
	launcher.loaded.then(() => {
		send(launcher, "state", launcherState());
		send(launcher, "show", view);
	});
	show(launcher, true);
	if (prefs.values.camera !== null && account.token && view === "home") showBubble();
	if (Date.now() - checkedAt > 600_000) checkUpdate();
}

function hideLauncher() {
	launcher.hide();
	notice = null;
	if (state === "idle") hideBubble();
}

function tell(text, action = null) {
	notice = text && { text, action };
	showLauncher();
}

/* ---------- conta ---------- */

/** Um site qualquer poderia abrir esse endereço: trocar a conta em uso exige um clique aqui. */
async function offerAccount(token) {
	if (token === account.token) return showLauncher();
	let me = null, problem = null;
	try { me = await api.me(token); } catch (error) { problem = error; }
	if (problem?.status === 401) { // acesso recém-criado: dá uma segunda chance antes de recusar
		await new Promise((resolve) => setTimeout(resolve, 2000));
		problem = null;
		try { me = await api.me(token); } catch (error) { problem = error; }
	}
	if (problem?.status === 401) return tell("Este link de conexão não vale mais. Clique em Conectar app de novo no site.");
	if (account.token && !asked && me?.email !== account.email) {
		offer = { token, email: me?.email ?? null };
		return showLauncher();
	}
	useAccount(token, me);
}

function useAccount(token, me) {
	account.save(token, me?.email);
	account.access = accessOf(me);
	offer = null;
	asked = false;
	notice = null;
	failedJobs().forEach((job) => sender.retry(job));
	showLauncher();
	checkUpdate();
	if (!me?.status) refreshAccount();
}

const accessOf = (me) => !me?.status ? null : me.status !== "approved" ? "waiting" : me.drive ? "ok" : "drive";

async function refreshAccount() {
	if (!account.token) return;
	try {
		const me = await api.me();
		if (me.email && me.email !== account.email) account.save(account.token, me.email);
		account.access = accessOf(me);
	} catch (error) {
		if (error.status === 401) account.clear(); // acesso revogado no site
	}
	drawLauncher();
}

/* ---------- gravação ---------- */

async function listSources() {
	const own = new Set(BrowserWindow.getAllWindows().map((win) => win.getMediaSourceId()));
	const found = await system.sources({ types: ["screen", "window"], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: true });
	const displays = screen.getAllDisplays();
	sources = found.filter((source) => !own.has(source.id) && !(source.id.startsWith("window:") && !source.name.trim()));
	return sources.map((source) => {
		const isScreen = source.id.startsWith("screen:");
		const index = displays.findIndex((display) => String(display.id) === source.display_id);
		return {
			id: source.id, kind: isScreen ? "screen" : "window",
			name: isScreen ? (displays.length > 1 ? `Tela ${index < 0 ? source.name : index + 1}` : "Tela inteira") : source.name,
			main: isScreen && String(screen.getPrimaryDisplay().id) === source.display_id,
			thumbnail: source.thumbnail.isEmpty() ? null : source.thumbnail.toDataURL(),
			icon: source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL() : null,
		};
	});
}

/** Pelo atalho, grava a tela em que o ponteiro está. */
async function recordNow() {
	if (state !== "idle") return;
	if (!account.token) return showLauncher();
	if (launcher.isVisible()) return send(launcher, "show", "record"); // vale o que está escolhido na janela
	await listSources();
	const display = ui.cursorDisplay();
	const source = sources.find((item) => item.display_id === String(display.id)) ?? sources.find((item) => item.id.startsWith("screen:"));
	if (!source) return tell("O Windows não liberou a imagem da tela. Tente de novo.");
	record({ source, microphone: prefs.values.microphone, camera: prefs.values.camera, systemAudio: prefs.values.systemAudio });
}

const titleNow = () => {
	const now = new Date();
	return `Gravação ${now.toLocaleDateString("pt-BR")} ${now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
};

async function record(plan) {
	if (state !== "idle") return;
	if (!account.token) return showLauncher();
	setState("preparing");
	notice = null;
	lastPlan = plan;
	const isScreen = plan.source.id.startsWith("screen:");
	const display = (isScreen && screen.getAllDisplays().find((item) => String(item.id) === plan.source.display_id))
		|| (launcher.isVisible() ? screen.getDisplayMatching(launcher.getBounds()) : ui.cursorDisplay());
	const mine = current = { plan, display, elapsed: 0, since: 0, job: null, failed: null };
	launcher.hide();
	hideCard();
	if (plan.camera !== null) {
		if (!bubbleOn) showBubble(display);
		else if (isScreen && screen.getDisplayMatching(bubble.getBounds()).id !== display.id) placeBubble(display);
	} else hideBubble();

	const title = titleNow();
	try {
		const opened = api.start(title).catch((error) => {
			// Sem rede, grava do mesmo jeito e envia depois. Conta sem acesso, para aqui.
			if (error.offline || error.retry) return null;
			throw Object.assign(error, { code: error.status === 401 ? "account" : "server" });
		});
		const prepared = inRecorder("prepare", {
			microphone: plan.microphone, systemAudio: plan.systemAudio && system.loopback,
			camera: isScreen ? null : plan.camera, bubble: bubblePosition(),
		});
		mine.opened = opened;
		opened.catch(() => {});
		prepared.catch(() => {});
		const count = prefs.values.countdown ? runCountdown(display, () => current === mine && !mine.failed) : null;
		const settle = (promise) => promise.catch((error) => { mine.failed = error; throw error; });
		const [started, ready] = await Promise.all([settle(soon(opened)), settle(prepared), count]);
		const job = mine.job = Job.create(pendingFolder(), title, ready.mime);
		if (started && job.instant) job.set({ id: started.id, uploadUrl: started.uploadUrl });
		else undoLink(opened); // servidor lento, ou WebM: o link nasce depois
		sender.run(job);
		await inRecorder("go");
		mine.since = Date.now();
		setState("recording");
		blocker = powerSaveBlocker.start("prevent-display-sleep");
		ui.place(controls, display, { width: 336, height: 60, y: 1 });
		tick();
		await show(controls);
		controls.setContentProtection(true); // o Windows pode perder a proteção ao reabrir a janela
		mine.ticker = setInterval(tick, 250);
	} catch (error) {
		await inRecorder("cancel").catch(() => {});
		if (mine.job) sender.discard(mine.job);
		else if (mine.opened) undoLink(mine.opened);
		endRecording();
		const action = { mic: "microphone", camera: "camera", account: "connect" }[error.code] ?? null;
		tell(error.message || "Não consegui começar a gravação.", action);
	}
}

/** Servidor lento não segura a gravação: depois de 6 segundos ela começa e o link vem depois. */
const soon = (promise) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, 6000, null))]);
const undoLink = (opened) => opened.then((link) => link && api.remove(link.id)).catch(() => {});

async function runCountdown(display, alive) {
	countdown.setBounds({
		x: Math.round(display.bounds.x + display.bounds.width / 2 - 100),
		y: Math.round(display.bounds.y + display.bounds.height / 2 - 100), width: 200, height: 200,
	});
	for (const number of [3, 2, 1]) {
		if (!alive()) break;
		send(countdown, "number", number);
		if (number === 3) await show(countdown);
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	countdown.hide();
}

const elapsed = () => !current ? 0 : current.elapsed + (state === "recording" ? Date.now() - current.since : 0);
const tick = () => send(controls, "tick", { seconds: Math.floor(elapsed() / 1000), paused: state === "paused", muted: Boolean(current?.muted), shortcut: prefs.values.shortcut, pauseKey: PAUSE_KEY });

async function togglePause() {
	if (state === "recording") {
		current.elapsed += Date.now() - current.since;
		setState("paused");
		inRecorder("pause").catch(() => {});
	} else if (state === "paused") {
		current.since = Date.now();
		setState("recording");
		inRecorder("resume").catch(() => {});
	}
	tick();
}

async function stop(message = null) {
	if (state !== "recording" && state !== "paused") return;
	const { job } = current, seconds = elapsed() / 1000;
	setState("finishing");
	clearInterval(current.ticker);
	controls.hide();
	if (job.meta.id) system.copy(api.link(job.meta.id));
	let duration = 0;
	try {
		const late = new Promise((_, reject) => setTimeout(reject, 25_000, new Error("sem resposta")));
		({ duration } = await Promise.race([inRecorder("stop"), late]));
	} catch {
		// Tela de gravação sem resposta: troca por uma nova.
		const old = recorder;
		if (!quitting) recorder = makeRecorder();
		if (!old.isDestroyed()) old.destroy();
		// O arquivo no disco vale até o último trecho escrito.
		duration = await movie.duration(job.video).catch(() => 0);
	}
	if (!duration) {
		sender.discard(job);
		endRecording();
		return tell(message ?? "Nada foi gravado. Tente de novo.");
	}
	job.message = message;
	job.late = !job.meta.id; // sem link ainda: copia quando ele existir
	job.wantsPage = prefs.values.openBrowser && !quitting;
	await job.finish(duration || seconds);
	endRecording();
	if (quitting) return;
	kept.add(job);
	showCard(job);
	announce(job);
}

/** Abre a página do vídeo assim que existir um link. */
function announce(job) {
	if (!job.meta.id) return;
	if (job.late) system.copy(api.link(job.meta.id));
	job.late = false;
	if (job.wantsPage) {
		job.wantsPage = false;
		openSite(api.link(job.meta.id));
	}
}

function endRecording() {
	if (blocker !== null) powerSaveBlocker.stop(blocker);
	blocker = null;
	clearInterval(current?.ticker);
	controls.hide();
	countdown.hide();
	hideBubble();
	current = null;
	setState("idle");
}

async function discard(again) {
	if (state !== "recording" && state !== "paused") return;
	const { job } = current;
	setState("finishing");
	await inRecorder("cancel").catch(() => {});
	const plan = lastPlan;
	sender.discard(job);
	endRecording();
	if (again) record(plan);
}

function recorderFailed(message) {
	if (state === "recording" || state === "paused") stop(`${message} O que foi gravado até aqui está sendo enviado.`);
}

function setState(value) {
	state = value;
	drawTray();
}

/* ---------- bolha da câmera ---------- */

const SIZES = { small: 220, large: 340 };

async function showBubble(display) {
	bubbleOn = true;
	placeBubble(display);
	await bubble.loaded;
	send(bubble, "camera", { device: prefs.values.camera });
	if (bubbleOn) await show(bubble);
}

function placeBubble(display = ui.cursorDisplay()) {
	const side = SIZES[prefs.values.bubble];
	ui.place(bubble, display, { width: side, height: side, x: 0, y: 1, margin: 32 });
}

function hideBubble() {
	bubbleOn = false;
	bubble.hide();
	send(bubble, "camera", { device: null });
}

/** Lugar da bolha em frações do monitor: na gravação de janela, ela é desenhada no vídeo assim. */
function bubblePosition() {
	const bounds = bubble.getBounds(), { bounds: area } = screen.getDisplayMatching(bounds);
	return {
		x: (bounds.x + bounds.width / 2 - area.x) / area.width,
		y: (bounds.y + bounds.height / 2 - area.y) / area.height,
		size: bounds.height / area.height,
	};
}

let drag = null;
function dragBubble(on) {
	clearInterval(drag?.timer);
	drag = null;
	if (!on || !bubbleOn) return;
	const from = screen.getCursorScreenPoint(), start = bubble.getBounds();
	const side = SIZES[prefs.values.bubble], until = Date.now() + 60_000;
	drag = {
		timer: setInterval(() => {
			if (Date.now() > until) return dragBubble(false);
			const now = screen.getCursorScreenPoint();
			// O tamanho vai junto: em monitores com escalas diferentes, só mover faria a janela crescer.
			bubble.setBounds({ x: start.x + now.x - from.x, y: start.y + now.y - from.y, width: side, height: side });
			if (current?.job) inRecorder("bubble", bubblePosition()).catch(() => {});
		}, 16),
	};
}

/* ---------- cartão ---------- */

function showCard(job) {
	cardJob = job;
	clearInterval(cardTimer);
	cardTimer = null;
	const image = job.thumb();
	job.preview = image ? `data:image/jpeg;base64,${image.toString("base64")}` : null;
	ui.place(card, ui.cursorDisplay(), { width: 320, height: 238, x: 0, y: 1 });
	drawCard();
	show(card);
}

function drawCard() {
	const job = cardJob;
	if (!job) return;
	const { status, percent, message } = job.view;
	send(card, "card", { status, percent, message: message || job.message, preview: job.preview, link: Boolean(job.meta.id) });
	if (status !== "ready" || cardTimer) return;
	// Some 10 segundos depois de pronto; o tempo não corre com o ponteiro em cima.
	let left = 10;
	cardTimer = setInterval(() => { if (!cardHover && --left <= 0) hideCard(); }, 1000);
}

function hideCard() {
	clearInterval(cardTimer);
	cardTimer = cardJob = null;
	cardHover = false;
	card.hide();
}

/* ---------- atualização ---------- */

async function checkUpdate() {
	if (!account.token || updating !== null) return;
	checkedAt = Date.now();
	release = await updater.check();
	drawLauncher();
}

async function update() {
	if (!release || updating !== null || state !== "idle") return;
	updating = 0;
	drawLauncher();
	try {
		const file = await updater.download(release, (percent) => {
			if (percent === updating) return;
			updating = percent;
			drawLauncher();
		});
		if (state !== "idle") throw new Error("A atualização ficou para depois da gravação.");
		system.install(file); // o instalador espera o app fechar e abre a versão nova
		quitting = true;
		app.quit();
	} catch (error) {
		updating = null;
		tell(error.message);
	}
}

/* ---------- bandeja, atalhos e início ---------- */

const icon = (name) => nativeImage.createFromPath(path.join(__dirname, "ui", name));

function makeTray() {
	const small = (name) => {
		const image = nativeImage.createEmpty();
		for (const [scaleFactor, size] of [[1, 16], [1.25, 20], [1.5, 24], [2, 32], [3, 48]])
			image.addRepresentation({ scaleFactor, dataURL: icon(`${name}-${size}.png`).toDataURL() });
		return image;
	};
	makeTray.images = { idle: small("tray"), active: small("tray-rec") };
	tray = new Tray(makeTray.images.idle);
	tray.on("click", () => {
		if (state === "idle") launcher.isVisible() ? hideLauncher() : showLauncher();
		else if (state !== "preparing") tray.popUpContextMenu();
	});
	drawTray();
}

function drawTray() {
	if (!tray) return;
	const active = state === "recording" || state === "paused";
	tray.setImage(active ? makeTray.images.active : makeTray.images.idle);
	tray.setToolTip(active ? "Gravador: gravando" : "Gravador");
	tray.setContextMenu(Menu.buildFromTemplate([
		...(active ? [
			{ label: `Parar e enviar\t${prefs.values.shortcut}`, click: () => stop() },
			{ label: `${state === "paused" ? "Retomar" : "Pausar"}\t${PAUSE_KEY}`, click: togglePause },
		] : [
			{ label: "Abrir o Gravador", enabled: state === "idle", click: () => showLauncher() },
			{ label: `Gravar a tela agora\t${prefs.values.shortcut}`, enabled: state === "idle", click: recordNow },
			{ label: "Biblioteca", click: () => openSite(system.base) },
			{ label: "Configurações", enabled: state === "idle", click: () => showLauncher("settings") },
		]),
		{ type: "separator" },
		{ label: "Sair", click: () => app.quit() },
	]));
}

function registerShortcuts() {
	if (!system.shortcuts) return;
	globalShortcut.unregisterAll();
	const register = (keys, run) => { try { return globalShortcut.register(keys, run); } catch { return false; } };
	shortcutOk = register(prefs.values.shortcut, () => (state === "idle" ? recordNow() : stop()));
	register(PAUSE_KEY, togglePause);
}

const LOGIN = { name: "Gravador", args: ["--oculto"] };
const autostart = () => WINDOWS && app.isPackaged && app.getLoginItemSettings(LOGIN).executableWillLaunchAtLogin;

function openSite(url) {
	const target = new URL(url);
	if (target.origin === new URL(system.base).origin) system.open(target.href);
}

/* ---------- mensagens das telas ---------- */

function listen() {
	const pages = { launcher: () => launcher, recorder: () => recorder, bubble: () => bubble, controls: () => controls, card: () => card };
	// Só a tela dona do canal, e só no quadro principal, pode chamar.
	const trusted = (event, channel) => {
		const page = channel.split(":")[0], win = pages[page]();
		return event.sender === win?.webContents && event.senderFrame === win.webContents.mainFrame
			&& event.senderFrame.url === `${ui.ORIGIN}/${page}.html`;
	};
	const handle = (channel, run) => ipcMain.handle(channel, (event, payload) => {
		if (!trusted(event, channel)) throw new Error("Chamada recusada");
		return run(payload);
	});
	const on = (channel, run) => ipcMain.on(channel, (event, payload) => { if (trusted(event, channel)) run(payload); });
	const device = (value) => value === null || (typeof value === "string" && value.length <= 300);

	handle("launcher:state", launcherState);
	handle("launcher:sources", listSources);
	handle("launcher:close", hideLauncher);
	handle("launcher:notice", () => { notice = null; drawLauncher(); });
	handle("launcher:library", () => openSite(system.base));
	handle("launcher:connect", async () => {
		asked = true;
		// Sem a porta local, abre os ajustes do site, onde o botão Conectar app chama o app por gravador://.
		await connector.start().catch(() => openSite(`${system.base}/#/ajustes/app`));
		drawLauncher();
	});
	handle("launcher:accept", async (yes) => {
		const chosen = offer;
		offer = null;
		if (yes === true && chosen) useAccount(chosen.token, await api.me(chosen.token).catch(() => null));
		drawLauncher();
	});
	handle("launcher:disconnect", () => {
		account.clear();
		release = null;
		hideBubble();
		drawLauncher();
	});
	handle("launcher:update", update);
	handle("launcher:retry", () => { failedJobs().forEach((job) => sender.retry(job)); drawLauncher(); });
	handle("launcher:drop", () => { failedJobs().forEach((job) => { kept.delete(job); sender.discard(job); }); drawLauncher(); });
	handle("launcher:privacy", (kind) => {
		if (WINDOWS && (kind === "microphone" || kind === "camera")) system.open(kind === "camera" ? "ms-settings:privacy-webcam" : "ms-settings:privacy-microphone");
	});
	handle("launcher:autostart", (enabled) => {
		if (WINDOWS && app.isPackaged) app.setLoginItemSettings({ ...LOGIN, openAtLogin: enabled === true });
		drawLauncher();
	});
	handle("launcher:set", ({ key, value } = {}) => {
		const before = prefs.values.shortcut;
		if (!prefs.set(key, value)) return;
		if (key === "shortcut") {
			registerShortcuts();
			if (!shortcutOk) { // em uso por outro programa: volta ao que funcionava
				prefs.set("shortcut", before);
				registerShortcuts();
				notice = { text: `O atalho ${value} já é usado por outro programa.`, action: null };
			}
			drawTray();
		}
		if (key === "camera") value === null ? hideBubble() : showBubble(bubbleOn ? screen.getDisplayMatching(bubble.getBounds()) : undefined);
		drawLauncher();
	});
	handle("launcher:record", ({ source: id, microphone, camera } = {}) => {
		const source = sources.find((item) => item.id === id);
		if (!source || !device(microphone) || !device(camera)) return;
		record({ source, microphone, camera, systemAudio: prefs.values.systemAudio });
	});

	const bytes = (value, limit) => value instanceof Uint8Array && value.length > 0 && value.length <= limit;
	const position = (value) => Number.isSafeInteger(value) && value >= 0;
	handle("recorder:chunk", async ({ data, position: at } = {}) => {
		if (!current?.job || !bytes(data, 64 << 20) || !position(at)) return;
		try {
			await current.job.write(data, at);
		} catch (error) {
			recorderFailed(error.code === "ENOSPC" ? "O disco ficou sem espaço." : "Não consegui gravar no disco.");
		}
	});
	handle("recorder:audio", async (data) => { if (current?.job && bytes(data, 8 << 20)) await current.job.writeAudio(data).catch(() => {}); });
	handle("recorder:thumb", async ({ ms, data } = {}) => {
		if (current?.job && position(ms) && bytes(data, 300_000)) await current.job.addThumb(ms, data).catch(() => {});
	});
	on("recorder:event", ({ type, message } = {}) => {
		if (type === "ended") stop();
		else if (type === "error") recorderFailed(String(message).slice(0, 200));
		else if ((type === "mic-lost" || type === "mic-back") && current) {
			current.muted = type === "mic-lost";
			tick();
		}
	});

	on("bubble:drag", (value) => dragBubble(value === true));
	on("bubble:status", ({ error } = {}) => {
		if (!error || !bubbleOn) return;
		if (state === "idle") {
			hideBubble();
			notice = { text: error === "busy" ? "A câmera está em uso por outro programa." : error === "missing" ? "A câmera escolhida não está conectada." : "O Windows não liberou a câmera.", action: error === "blocked" ? "camera" : null };
			drawLauncher();
		} else hideBubble();
	});
	handle("bubble:resize", () => {
		prefs.set("bubble", prefs.values.bubble === "small" ? "large" : "small");
		const side = SIZES[prefs.values.bubble], { x, y, width, height } = bubble.getBounds();
		bubble.setBounds({ x: Math.round(x + (width - side) / 2), y: Math.round(y + (height - side) / 2), width: side, height: side });
		if (current?.job) inRecorder("bubble", bubblePosition()).catch(() => {});
	});

	handle("controls:action", (action) => {
		if (action === "stop") return stop();
		if (action === "pause") return togglePause();
		if (action === "restart") return discard(true);
		if (action === "discard") return discard(false);
	});

	handle("card:copy", () => { if (cardJob?.meta.id) system.copy(api.link(cardJob.meta.id)); });
	handle("card:open", () => { if (cardJob?.meta.id) openSite(api.link(cardJob.meta.id)); });
	handle("card:close", hideCard);
	handle("card:retry", () => { if (cardJob?.view.status === "failed") sender.retry(cardJob); });
	on("card:hover", (value) => { cardHover = value === true; });
}

/* ---------- saída ---------- */

// Nada de perguntas: a gravação em andamento é encerrada e o envio continua na próxima abertura.
function beforeQuit(event) {
	quitting = true;
	if (state === "recording" || state === "paused") {
		event.preventDefault();
		stop().catch(() => {}).then(() => app.quit());
	}
}
