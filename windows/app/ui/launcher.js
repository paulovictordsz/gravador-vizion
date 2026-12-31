const bridge = window.gravador;
let state = null, view = "home", sources = [], devices = [], chosen = { screen: null, window: null };
let microphone; // troca feita aqui vale só para a próxima gravação; o padrão fica nas configurações
let timer, listening = false;

const call = (name, payload) => bridge.invoke(`launcher:${name}`, payload);
const set = (key, value) => call("set", { key, value });

function element(tag, props = {}, ...children) {
	const node = Object.assign(document.createElement(tag), props);
	node.append(...children);
	return node;
}

/* ---------- desenho ---------- */

function draw() {
	const page = state.offer ? "offer" : !state.connected && view !== "settings" ? "connect" : view;
	for (const id of ["offer", "connect", "home", "settings"]) $(id).hidden = id !== page;
	$("back").hidden = page !== "settings";
	$("gear").hidden = page !== "home" && page !== "connect";
	$("library").hidden = page !== "home";
	$("title").textContent = page === "settings" ? "Configurações" : "Gravador";
	document.querySelector(".mark").toggleAttribute("hidden", page === "settings");
	drawUpdate();
	drawNotice(page);
	if (page === "connect") {
		$("connectButton").textContent = state.asked ? "Tentar de novo" : "Entrar com o Google";
		$("connectText").textContent = state.asked
			? "Entre no navegador que acabou de abrir. O app conecta sozinho em seguida."
			: "O navegador abre para você entrar, e o app conecta sozinho. Os vídeos ficam no seu Google Drive.";
	}
	if (page === "offer") $("offerText").textContent = state.offer.email
		? `O site quer conectar este app à conta ${state.offer.email}. Hoje ele usa ${state.email ?? "outra conta"}.`
		: `O site quer conectar este app a outra conta. Hoje ele usa ${state.email ?? "outra"}.`;
	if (page === "home") drawHome();
	if (page === "settings") drawSettings();
}

function drawUpdate() {
	const { update } = state;
	const text = update?.progress == null ? "Atualizar" : `Baixando ${update.progress}%`;
	$("update").hidden = !update || view === "settings";
	$("update").textContent = $("versionButton").textContent = text;
	$("update").disabled = $("versionButton").disabled = update?.progress != null;
	$("versionButton").hidden = !update;
}

function drawNotice(page) {
	const { notice, failed, access } = state;
	let text = null, action = null, dismiss = true;
	if (notice) {
		text = notice.text;
		action = { microphone: ["Abrir ajustes", () => call("privacy", "microphone")], camera: ["Abrir ajustes", () => call("privacy", "camera")], connect: ["Conectar", () => call("connect")] }[notice.action];
	} else if (page === "home" && access === "waiting") {
		[text, action, dismiss] = ["O Studio Vizion ainda precisa autorizar a sua conta.", null, false];
	} else if (page === "home" && access === "drive") {
		[text, action, dismiss] = ["Falta conectar o seu Google Drive no site.", ["Abrir o site", () => call("library")], false];
	} else if (page === "home" && failed.length) {
		text = failed.length === 1 ? `Um vídeo não foi enviado. ${failed[0].message}` : `${failed.length} vídeos não foram enviados. ${failed[0].message}`;
		action = failed[0].auth ? ["Conectar", () => call("connect")] : ["Tentar de novo", () => call("retry")];
		dismiss = false;
	} else if (page === "home" && state.sending) {
		[text, dismiss] = [state.sending === 1 ? "Enviando um vídeo em segundo plano." : `Enviando ${state.sending} vídeos em segundo plano.`, false];
	}
	$("notice").hidden = !text;
	$("noticeText").textContent = text ?? "";
	$("noticeAction").hidden = !action;
	$("noticeAction").textContent = action?.[0] ?? "";
	$("noticeAction").onclick = action?.[1] ?? null;
	$("noticeClose").hidden = !dismiss;
}

function options(select, entries, selected) {
	const next = JSON.stringify([entries, selected]);
	if (select.dataset.now === next) return; // não fecha um menu aberto
	select.dataset.now = next;
	select.replaceChildren(...entries.map(([label, value]) => element("option", { textContent: label, value: value === null ? "nenhum" : `id:${value}` })));
	select.value = selected === null ? "nenhum" : `id:${selected}`;
	if (select.selectedIndex < 0) select.selectedIndex = 0;
}
const valueOf = (select) => (select.value === "nenhum" ? null : select.value.slice(3));

const real = (kind) => devices.filter((d) => d.kind === kind && d.deviceId && !["default", "communications"].includes(d.deviceId));
const nameOf = (device) => (device.label || "Sem nome").replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, "");

function microphones() {
	const system = devices.find((d) => d.kind === "audioinput" && d.deviceId === "default");
	const label = system?.label.replace(/^[^-]+ - /, "");
	if (!real("audioinput").length && !system) return [["Nenhum microfone conectado", null]];
	return [[label ? `Padrão do sistema (${label})` : "Padrão do sistema", ""], ...real("audioinput").map((d) => [nameOf(d), d.deviceId]), ["Sem microfone", null]];
}

function drawHome() {
	const { prefs } = state;
	$("tabScreen").setAttribute("aria-selected", prefs.mode === "screen");
	$("tabWindow").setAttribute("aria-selected", prefs.mode === "window");
	const mic = microphone === undefined ? prefs.microphone : microphone;
	options($("mic"), microphones(), mic);
	const micOn = valueOf($("mic")) !== null;
	setIcon($("micIcon"), micOn ? "mic" : "micOff");
	$("micIcon").classList.toggle("on", micOn);

	const cameras = real("videoinput");
	const camera = prefs.camera === null || !cameras.length ? null : cameras.some((d) => d.deviceId === prefs.camera) ? prefs.camera : cameras[0].deviceId;
	options($("camera"), [[cameras.length ? "Sem câmera" : "Nenhuma câmera conectada", null], ...cameras.map((d) => [nameOf(d), d.deviceId])], camera);
	setIcon($("cameraIcon"), camera === null ? "cameraOff" : "camera");
	$("cameraIcon").classList.toggle("on", camera !== null);

	$("soundRow").hidden = !state.loopback;
	$("sound").checked = prefs.systemAudio;
	setIcon($("soundIcon"), prefs.systemAudio ? "sound" : "soundOff");
	$("soundIcon").classList.toggle("on", prefs.systemAudio);
	$("hint").textContent = state.shortcutOk ? `${prefs.shortcut} grava e para. ${state.pauseKey} pausa.` : `O atalho ${prefs.shortcut} já é usado por outro programa.`;
	drawSources();
}

function drawSources() {
	const { mode } = state.prefs, box = $("sources");
	const list = sources.filter((s) => s.kind === mode);
	if (!list.some((s) => s.id === chosen[mode])) chosen[mode] = (list.find((s) => s.main) ?? list[0])?.id ?? null;
	box.classList.toggle("single", mode === "screen" && list.length === 1);
	$("record").disabled = !chosen[mode];
	const focused = document.activeElement?.dataset?.source;
	const top = box.scrollTop;
	box.replaceChildren(...list.map((source) => {
		const shot = element("span", { className: "shot" });
		if (source.thumbnail) shot.append(element("img", { src: source.thumbnail, alt: "", draggable: false }));
		else shot.append(icon(mode));
		const name = element("span", { className: "name" });
		if (source.icon) name.append(element("img", { src: source.icon, alt: "" }));
		name.append(element("span", { textContent: source.name }));
		const button = element("button", { className: "source", title: source.name }, shot, name);
		button.setAttribute("role", "radio");
		button.setAttribute("aria-checked", String(source.id === chosen[mode]));
		button.dataset.source = source.id;
		button.onclick = () => { chosen[mode] = source.id; drawSources(); };
		button.ondblclick = record;
		return button;
	}));
	if (!list.length) box.append(element("p", { className: "empty", textContent: mode === "window" ? "Nenhuma janela aberta para gravar." : "Procurando a sua tela…" }));
	box.scrollTop = top;
	if (focused) box.querySelector(`[data-source="${CSS.escape(focused)}"]`)?.focus();
}

function drawSettings() {
	const { prefs } = state;
	$("accountName").textContent = state.connected ? state.email ?? "Conta conectada" : "Nenhuma conta";
	$("accountText").textContent = !state.connected ? "Conecte para enviar as gravações."
		: { waiting: "Aguardando autorização do Studio Vizion.", drive: "Falta conectar o Google Drive no site." }[state.access] ?? "As gravações vão para o seu Google Drive.";
	$("accountButton").textContent = state.connected ? "Desconectar" : "Conectar";
	options($("defaultMic"), microphones(), prefs.microphone);
	for (const input of document.querySelectorAll("[data-pref]")) input.checked = prefs[input.dataset.pref];
	if (!listening) $("shortcut").textContent = prefs.shortcut;
	$("autostart").checked = state.autostart;
	$("versionName").textContent = `Gravador ${state.version}`;
	$("versionText").textContent = state.update ? `A versão ${state.update.version} está pronta para instalar.` : "Você está na versão mais recente.";
}

/* ---------- dados ---------- */

async function loadDevices() {
	devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
	if (state) draw();
}

let loading = false;
async function loadSources() {
	if (loading || document.hidden || !state?.connected || view !== "home") return;
	loading = true;
	try {
		sources = await call("sources");
		if (view === "home" && !state.offer) drawSources();
	} catch {} finally {
		loading = false;
	}
}

function go(next) {
	view = next;
	draw();
	if (view === "home") loadSources();
}

function record() {
	const { mode } = state.prefs;
	if (chosen[mode] && !$("home").hidden) call("record", { source: chosen[mode], microphone: valueOf($("mic")), camera: valueOf($("camera")) });
}

bridge.on("state", (next) => { state = next; draw(); });
bridge.on("show", (next) => {
	if (next === "record") return record();
	microphone = undefined;
	go(next === "settings" ? "settings" : "home");
	loadDevices();
	clearInterval(timer);
	timer = setInterval(loadSources, 2500);
});
navigator.mediaDevices.ondevicechange = loadDevices;

/* ---------- ações ---------- */

$("close").onclick = () => { clearInterval(timer); call("close"); };
$("gear").onclick = () => go("settings");
$("back").onclick = () => go("home");
$("library").onclick = () => call("library");
$("update").onclick = $("versionButton").onclick = () => call("update");
$("noticeClose").onclick = () => call("notice");
$("connectButton").onclick = () => call("connect");
$("offerYes").onclick = () => call("accept", true);
$("offerNo").onclick = () => call("accept", false);
$("accountButton").onclick = () => (state.connected ? call("disconnect") : call("connect"));
$("tabScreen").onclick = () => set("mode", "screen");
$("tabWindow").onclick = () => set("mode", "window");
$("mic").onchange = () => { microphone = valueOf($("mic")); draw(); };
$("camera").onchange = () => set("camera", valueOf($("camera")));
$("sound").onchange = () => set("systemAudio", $("sound").checked);
$("record").onclick = record;
$("defaultMic").onchange = () => { microphone = undefined; set("microphone", valueOf($("defaultMic"))); };
$("autostart").onchange = () => call("autostart", $("autostart").checked);
for (const input of document.querySelectorAll("[data-pref]")) input.onchange = () => set(input.dataset.pref, input.checked);

$("shortcut").onclick = () => {
	listening = !listening;
	$("shortcut").classList.toggle("listening", listening);
	$("shortcut").textContent = listening ? "Aperte as teclas" : state.prefs.shortcut;
};
$("shortcut").onblur = () => { if (listening) $("shortcut").onclick(); };

addEventListener("keydown", (event) => {
	if (listening) {
		event.preventDefault();
		if (event.key === "Escape") return $("shortcut").onclick();
		const key = /^Key([A-Z])$/.exec(event.code)?.[1] ?? /^Digit(\d)$/.exec(event.code)?.[1] ?? /^F\d{1,2}$/.exec(event.code)?.[0];
		const keys = [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift"].filter(Boolean);
		if (!key || !keys.length) return;
		listening = false;
		$("shortcut").classList.remove("listening");
		return set("shortcut", [...keys, key].join("+"));
	}
	const field = /^(SELECT|INPUT|BUTTON)$/.test(document.activeElement?.tagName);
	if (event.key === "Enter" && (!field || document.activeElement.dataset.source)) { event.preventDefault(); record(); }
	if (event.key === "Escape") view === "settings" ? go("home") : $("close").click();
	// Setas andam entre as telas e janelas.
	const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
	const items = [...document.querySelectorAll(".source")], at = items.indexOf(document.activeElement);
	if (step && at >= 0) {
		event.preventDefault();
		const next = items[(at + step + items.length) % items.length];
		next.click();
		$("sources").querySelector(`[data-source="${CSS.escape(next.dataset.source)}"]`)?.focus();
	}
});

call("state").then((first) => { state = first; draw(); loadDevices(); });
