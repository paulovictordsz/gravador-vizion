const $ = (id) => document.getElementById(id);
let account; // resposta de /api/me
let library = null; // { videos, folders }, ou null enquanto não chega
let toastTimer;

/* ---------- utilidades ---------- */

function element(tag, props = {}, ...children) {
	const node = Object.assign(document.createElement(tag), props);
	node.append(...children);
	return node;
}

function toast(text) {
	$("toast").textContent = text;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => ($("toast").textContent = ""), 5000);
}

function problem(id, text) {
	$(id).textContent = text ?? "";
	$(id).hidden = !text;
}

async function api(path, options = {}) {
	const json = typeof options.body === "string";
	const response = await fetch(path, { ...options, headers: json ? { "Content-Type": "application/json" } : {} })
		.catch(() => { throw new Error("Sem conexão. Confira a internet e tente de novo."); });
	const data = await response.json().catch(() => ({}));
	if (response.ok) return data;
	if (response.status === 401) {
		// Com uma gravação na memória, sair desta página seria perdê-la.
		if (!busy()) gate("expired");
		throw new Error("A sua sessão expirou.");
	}
	const text = response.status === 500 ? "Algo deu errado no servidor. Tente de novo." : data.error ?? "Não deu certo. Tente de novo.";
	throw Object.assign(new Error(text), { status: response.status });
}

const send = (method, path, body) => api(path, { method, body: body && JSON.stringify(body) });

// Toda ação de botão mostra o erro em vez de falhar calada.
const guard = (action) => (event) => action(event).catch((error) => toast(error.message));

// Impede o segundo clique enquanto o primeiro não terminou.
const once = (button, action) => (button.onclick = guard(async (event) => {
	if (button.ariaBusy === "true") return;
	button.ariaBusy = "true";
	try { await action(event); } finally { button.ariaBusy = null; }
}));

function clock(total) {
	const h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = String(Math.floor(total % 60)).padStart(2, "0");
	return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

const plural = (n, one, many) => `${n.toLocaleString("pt-BR")} ${n === 1 ? one : many}`;
const plain = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const size = (bytes) => bytes >= 1e9
	? `${(bytes / 1e9).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} GB`
	: `${Math.round(bytes / 1e6)} MB`;

function when(iso) {
	const date = new Date(iso), now = new Date();
	const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 864e5);
	const time = date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
	if (days === 0) return `Hoje, ${time}`;
	if (days === 1) return `Ontem, ${time}`;
	return date.toLocaleDateString("pt-BR", { day: "numeric", month: "short", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

/* ---------- edição e confirmação no próprio lugar ---------- */

// Troca `node` por um campo. Enter ou clicar fora salva; Esc cancela.
function editInPlace(node, { value, label, max, placeholder = "", className = "", save }) {
	const input = element("input", { type: "text", value, maxLength: max, placeholder, ariaLabel: label, className: `inline-input ${className}`, autocomplete: "off" });
	input.dataset.editing = "";
	let closed = false;
	const close = () => {
		if (closed) return;
		closed = true;
		input.replaceWith(node);
	};
	const finish = async (byKey) => {
		if (closed || input.readOnly) return;
		const text = input.value.trim();
		if (!text || text === value) {
			close();
			if (byKey) refocus(node);
			return;
		}
		input.readOnly = true;
		try {
			await save(text);
			close();
			if (byKey) refocus(node);
		} catch (error) {
			// O que foi digitado continua no campo.
			input.readOnly = false;
			input.ariaInvalid = "true";
			toast(error.message);
			input.focus();
		}
	};
	input.onkeydown = (event) => {
		if (event.key === "Enter") { event.preventDefault(); finish(true); }
		if (event.key === "Escape") { event.stopPropagation(); close(); refocus(node); }
	};
	input.onblur = () => finish(false);
	node.replaceWith(input);
	input.focus();
	input.select();
}

function refocus(node) {
	if (!node.isConnected) return;
	const target = node.matches("a, button, [tabindex]") ? node : node.querySelector("a, button");
	(target ?? $("conteudo")).focus();
}

// Troca `node` pela pergunta. O que não tem volta nunca acontece no primeiro clique.
function ask(node, { text, yes, no = "Cancelar", action, opener }) {
	const message = element("p", { textContent: text });
	const confirm = element("button", { type: "button", className: "destroy", textContent: yes });
	const cancel = element("button", { type: "button", textContent: no });
	const box = element("div", { className: "ask" }, message, element("div", { className: "row" }, confirm, cancel));
	box.role = "group";
	box.ariaLabel = text;
	box.dataset.editing = "";
	const close = () => {
		if (!box.isConnected) return;
		box.replaceWith(node);
		(opener?.isConnected ? opener : $("conteudo")).focus();
	};
	cancel.onclick = close;
	box.onkeydown = (event) => event.key === "Escape" && !confirm.disabled && close();
	confirm.onclick = async () => {
		confirm.disabled = cancel.disabled = true;
		try {
			delete box.dataset.editing; // a lista já pode se redesenhar
			await action();
			close();
		} catch (error) {
			box.dataset.editing = "";
			confirm.disabled = cancel.disabled = false;
			message.textContent = error.message;
			confirm.focus();
		}
	};
	node.replaceWith(box);
	cancel.focus();
}

const editing = () => document.querySelector("[data-editing], .menu:popover-open");

/* ---------- acesso ---------- */

function gate(kind) {
	const text = {
		pending: ["Falta liberarem o seu acesso", `O pedido de ${account?.email} foi enviado. Esta página entra sozinha quando ele for aceito.`],
		blocked: ["Este acesso está bloqueado", `A conta ${account?.email} não pode usar o Gravador. Fale com quem convidou você.`],
		removed: ["Peça acesso de novo", `A conta ${account?.email} não está mais no Gravador.`, "Pedir acesso"],
		expired: ["A sua sessão expirou", "Entre de novo para continuar de onde parou.", "Entrar"],
	}[kind];
	$("gateTitle").textContent = text[0];
	$("gateText").textContent = text[1];
	$("gateAction").hidden = !text[2];
	$("gateAction").textContent = text[2] ?? "";
	$("gateOut").hidden = kind === "expired";
	document.title = `${text[0]} | Gravador`;
	if ($("gate").hidden) {
		$("gate").hidden = false;
		$("app").hidden = true;
		$("gateTitle").focus();
	}
}

async function start() {
	account = await api("/api/me");
	if (account.status !== "approved") {
		gate(["blocked", "removed"].includes(account.status) ? account.status : "pending");
		if (account.status === "pending") setTimeout(() => start().catch(() => setTimeout(boot, 10_000)), 10_000);
		return;
	}
	$("gate").hidden = true;
	$("app").hidden = false;
	renderAccount();
	library = await api("/api/videos");

	const tried = sessionStorage.getItem("drive");
	sessionStorage.removeItem("drive");
	// O motivo vem do servidor quando o Google recusa ou a pessoa desiste.
	const reason = new URLSearchParams(location.search).get("erro");
	if (reason) history.replaceState(null, "", `/${location.hash}`);
	const app = new URLSearchParams(location.search).get("app");
	if (app) history.replaceState(null, "", `/${location.hash}`);
	const empty = !library.videos.length;
	if (tried && !account.drive) problem("startError", "O Drive não foi conectado. Tente de novo e deixe marcada a permissão do Google Drive.");
	const home = /^(#\/?)?$/.test(location.hash);
	if (home && ((tried && (empty || !account.drive)) || (empty && !account.drive))) history.replaceState(null, "", "#/comecar");
	else if (reason && account.drive) toast(reason === "cancelado" ? "A conexão do Drive foi cancelada. A anterior continua valendo." : "O Drive não foi reconectado. Tente de novo e deixe marcada a permissão do Google Drive.");
	else if (tried && account.drive) toast("Google Drive conectado.");
	if (app === "conectado") toast("App conectado. Já pode voltar para o Gravador.");
	if (app === "falhou") toast("O app não conectou. Volte ao Gravador e tente de novo.");
	route(true);
	restoreScroll();
}

let booting;
function boot() {
	return (booting ??= start().catch((error) => {
		if (!$("gate").hidden) return;
		$("loadError").textContent = error.message;
		show("s-erro");
		document.title = "Não carregou | Gravador";
	}).finally(() => (booting = null)));
}
once($("retry"), boot);

async function refresh() {
	const fresh = await api("/api/videos");
	if (editing()) return; // não atropela quem está digitando
	library = fresh;
	if (["s-videos", "s-comecar"].includes(current)) route(true);
	else renderFolders();
}

/* ---------- rotas ---------- */

let current = null; // tela visível
let folder = null; // pasta aberta
let clicked = false; // navegação por clique começa no topo; voltar restaura a posição
let lastHash = location.hash;
const scrolls = new Map();

function parse() {
	const [path, query = ""] = decodeURI(location.hash).slice(1).split("?");
	return { parts: path.split("/").filter(Boolean), query: new URLSearchParams(query) };
}

function show(id) {
	for (const screen of document.querySelectorAll(".screen")) screen.hidden = screen.id !== id;
	current = id;
}

const screens = {
	"": videosScreen,
	videos: videosScreen,
	pasta: videosScreen,
	gravar: () => { show("s-gravar"); renderRecorder(); return "Gravar"; },
	pessoas: () => {
		if (!account.admin) return null;
		show("s-pessoas");
		loadPeople().catch((error) => $("peopleList").replaceChildren(retryBox(error, loadPeople)));
		return "Pessoas";
	},
	ajustes: (section) => {
		if (section === "excluir-conta") {
			if (account.admin) return null;
			show("s-excluir");
			$("leaveEmail").value = "";
			$("leave").disabled = true;
			problem("leaveError");
			return "Excluir a sua conta";
		}
		show("s-ajustes");
		return "Ajustes";
	},
	comecar: () => { show("s-comecar"); renderStart(); return "Começar"; },
};

// `quiet`: redesenha sem mexer no foco nem na posição.
function route(quiet) {
	if (!library) return;
	const { parts: [name = "", id], query } = parse();
	const title = screens[name] && screens[name](id, query);
	if (!title) {
		history.replaceState(null, "", "#/");
		return route(quiet);
	}
	document.title = `${title} | Gravador`;
	renderFolders();
	for (const link of document.querySelectorAll("[data-nav]")) {
		const here = link.dataset.nav === (name || "videos");
		if (here) link.setAttribute("aria-current", "page"); else link.removeAttribute("aria-current");
		link.classList.toggle("within", name === "pasta" && link.dataset.nav === "videos");
	}
	if (name !== "gravar") leaveBooth();
	renderJob();
	const section = name === "ajustes" && id && $(`a-${id}`);
	if (section) section.scrollIntoView({ block: "start" });
	if (quiet) return;
	(section ? section.querySelector("h2") : document.querySelector(`#${current} h1`))?.focus({ preventScroll: true });
	if (!section) scrollTo(0, clicked ? 0 : scrolls.get(location.hash) ?? 0);
	clicked = false;
}

addEventListener("scroll", () => scrolls.set(location.hash, scrollY), { passive: true });
document.addEventListener("click", (event) => {
	const link = event.target.closest("a");
	if (link?.hash.startsWith("#/")) {
		clicked = true;
		if (link.hash === location.hash) route(); // clicar de novo volta ao topo
	}
	if (link && "drive" in link.dataset) sessionStorage.setItem("drive", "1");
});
addEventListener("hashchange", () => {
	if (!library) return void boot();
	// A tela antiga some junto com o campo ou a pergunta que estava aberta.
	const pending = document.querySelector("[data-editing]");
	if (pending) pending.matches("input") ? pending.blur() : pending.querySelector(".row").lastChild.click();
	if (location.hash.startsWith("#/pasta/") || lastHash.startsWith("#/pasta/")) $("search").value = "";
	lastHash = location.hash;
	route();
});
$("skip").onclick = (event) => { event.preventDefault(); $("conteudo").focus(); };

// Ao voltar da página de um vídeo, a biblioteca reaparece onde estava.
addEventListener("pagehide", () => sessionStorage.setItem("scroll", JSON.stringify([location.hash, scrollY])));
function restoreScroll() {
	const [hash, y] = JSON.parse(sessionStorage.getItem("scroll") ?? "[]");
	const type = performance.getEntriesByType("navigation")[0]?.type;
	if (hash === location.hash && ["back_forward", "reload"].includes(type)) scrollTo(0, y);
}

/* ---------- pastas ---------- */

function folderLink(href, name, isCurrent, total) {
	const link = element("a", { href, title: name }, element("span", { className: "name", textContent: name }));
	if (total !== undefined) link.append(element("span", { className: "total", textContent: total, ariaHidden: "true" }));
	if (isCurrent) link.setAttribute("aria-current", "page");
	return element("li", {}, link);
}

let foldersMark;
function renderFolders() {
	// Sem mudança, a lista fica como está e o foco do teclado também.
	const mark = JSON.stringify([library.folders, library.videos.map((v) => v.folderId), location.hash.split("?")[0]]);
	if (mark === foldersMark) return;
	foldersMark = mark;
	const total = (id) => library.videos.filter((v) => v.folderId === id).length;
	const inFolder = location.hash.startsWith("#/pasta/");
	const items = () => library.folders.map((f) => folderLink(`#/pasta/${f.id}`, f.name, inFolder && folder?.id === f.id, total(f.id)));
	$("folders").replaceChildren(...items());
	if (!library.folders.length) $("folders").append(element("li", { className: "none", textContent: "Nenhuma pasta ainda" }));
	const add = element("button", { type: "button", className: "small" }, icon("plus"), "Nova pasta");
	add.onclick = () => newFolder(add);
	$("folderStrip").replaceChildren(folderLink("#/", "Todos", !inFolder), ...items(), element("li", {}, add));
	const open = $("folderStrip").querySelector("[aria-current]");
	$("folderStrip").parentElement.scrollLeft = inFolder && open ? open.offsetLeft - 16 : 0;
}

function newFolder(place, after) {
	if (!library) return;
	editInPlace(place, {
		value: "", label: "Nome da nova pasta", placeholder: "Nome da pasta", max: 60,
		save: async (name) => {
			const { id } = await send("POST", "/api/folders", { name });
			if (after) await after(id);
			library = await api("/api/videos");
			if (after) { toast(`Movido para ${name}.`); return route(true); }
			clicked = true;
			location.hash = `#/pasta/${id}`;
		},
	});
}

document.querySelector("[data-new-folder]").onclick = () => {
	if (!library || editing()) return;
	const slot = element("li", { className: "new" });
	$("folders").prepend(slot);
	const place = element("span");
	slot.append(place);
	newFolder(place);
	// Cancelar devolve o lugar vazio, que sai da lista.
	new MutationObserver((_, watcher) => {
		if (!place.isConnected) return;
		watcher.disconnect();
		slot.remove();
		if (document.activeElement === document.body || document.activeElement === $("conteudo")) document.querySelector("[data-new-folder]").focus();
	}).observe(slot, { childList: true });
};

const editFolder = () => folder && !editing() && editInPlace($("heading"), {
	value: folder.name, label: "Nome da pasta", max: 60, className: "as-title",
	save: async (name) => {
		await send("PATCH", `/api/folders/${folder.id}`, { name });
		library = await api("/api/videos");
		setTimeout(() => route(true)); // depois que o título volta ao lugar
	},
});
$("renameFolder").onclick = editFolder;
$("heading").onclick = editFolder;
$("deleteFolder").onclick = () => {
	if (editing()) return;
	const { id, name } = folder;
	const total = library.videos.filter((v) => v.folderId === id).length;
	const place = element("span");
	$("folderAsk").replaceChildren(place);
	ask(place, {
		text: total ? `Excluir a pasta "${name}"? Os vídeos dela continuam na biblioteca.` : `Excluir a pasta "${name}"?`,
		yes: "Excluir pasta", opener: $("deleteFolder"),
		action: async () => {
			await send("DELETE", `/api/folders/${id}`);
			library = await api("/api/videos");
			toast(`Pasta "${name}" excluída.`);
			$("folderAsk").replaceChildren();
			clicked = true;
			history.replaceState(null, "", "#/");
			route();
		},
	});
};

/* ---------- vídeos ---------- */

// Um envio parado há um dia não vai terminar.
const stalled = (video) => video.status === "uploading" && Date.now() - new Date(video.createdAt) > 864e5;
const sending = (video) => video.status === "uploading" && !stalled(video);
const cards = new Map(); // id -> { mark, node }: o cartão que não mudou não é redesenhado
let poll;

function videosScreen(id, query) {
	const inFolder = location.hash.startsWith("#/pasta/");
	folder = inFolder ? library.folders.find((f) => f.id === id) : null;
	show("s-videos");
	const missing = inFolder && !folder;
	if (document.activeElement !== $("search")) $("search").value = query.get("busca") ?? "";
	if (!editing()) $("folderAsk").replaceChildren();
	$("heading").textContent = missing ? "Esta pasta não existe mais" : folder?.name ?? "Vídeos";
	$("heading").classList.toggle("editable", Boolean(folder));
	$("heading").classList.toggle("long", $("heading").textContent.length > 22);
	$("folderActions").hidden = !folder;
	$("driveNotice").hidden = account.drive || !library.videos.length;

	const all = missing ? [] : library.videos.filter((v) => !folder || v.folderId === folder.id);
	const term = plain($("search").value.trim());
	const order = {
		new: (a, b) => b.createdAt.localeCompare(a.createdAt),
		old: (a, b) => a.createdAt.localeCompare(b.createdAt),
		views: (a, b) => b.views - a.views,
		title: (a, b) => a.title.localeCompare(b.title, "pt-BR"),
	}[$("sort").value];
	const videos = all.filter((v) => plain(v.title).includes(term)).sort(order);
	$("tools").hidden = !all.length;
	$("count").textContent = term ? plural(videos.length, "vídeo encontrado", "vídeos encontrados") : "";

	// O último vídeo gravado é o que mais se procura: ganha destaque na tela inicial.
	const latest = !folder && !term && $("sort").value === "new" && videos.length > 1 ? videos[0].id : null;
	const nodes = videos.map((video) => card(video, video.id === latest));
	const list = $("videos");
	if (nodes.length !== list.children.length || nodes.some((node, i) => list.children[i] !== node)) {
		const focused = document.activeElement?.closest?.(".card")?.dataset.id;
		list.replaceChildren(...nodes);
		if (focused && document.activeElement === document.body) list.querySelector(`[data-id="${focused}"] .thumb`)?.focus({ preventScroll: true });
	}
	list.ariaBusy = null;
	renderEmpty(missing, all, videos, term);

	clearTimeout(poll);
	if (library.videos.some(sending)) poll = setTimeout(() => document.hidden || refresh().catch(() => {}), 4000);
	return missing ? "Pasta não encontrada" : folder?.name ?? "Vídeos";
}

function renderEmpty(missing, all, videos, term) {
	const box = $("empty");
	box.hidden = videos.length > 0;
	if (videos.length) return;
	const link = (text, href, className = "") => element("a", { className: `button big ${className}`, href, textContent: text });
	if (missing) return box.replaceChildren(link("Ver todos os vídeos", "#/"));
	if (all.length) {
		const clear = element("button", { type: "button", className: "big", textContent: "Limpar a busca" });
		clear.onclick = () => { $("search").value = ""; search(); $("search").focus(); };
		const row = element("div", { className: "row" }, clear);
		if (folder && library.videos.some((v) => plain(v.title).includes(term))) row.prepend(link("Buscar em todos os vídeos", `#/?busca=${encodeURIComponent($("search").value.trim())}`));
		return box.replaceChildren(element("p", { textContent: `Nenhum título com "${$("search").value.trim()}"${folder ? " nesta pasta" : ""}.` }), row);
	}
	if (folder) return box.replaceChildren(
		element("p", { textContent: "Nada aqui ainda. No menu de um vídeo, escolha Mover para pasta." }), link("Ver todos os vídeos", "#/"));
	box.replaceChildren(
		element("p", { textContent: "Os seus vídeos aparecem aqui assim que você gravar o primeiro." }),
		element("div", { className: "row" }, link(account.drive ? "Gravar a tela" : "Começar", account.drive ? "#/gravar" : "#/comecar", "primary"), link("Baixar o app", "/download")));
}

function search() {
	const text = $("search").value.trim();
	const base = folder ? `#/pasta/${folder.id}` : "#/";
	history.replaceState(null, "", text ? `${base}?busca=${encodeURIComponent(text)}` : base);
	route(true);
}
$("search").oninput = search;
$("search").onkeydown = (event) => {
	if (event.key !== "Escape") return;
	$("search").value = "";
	search();
};
$("sort").value = localStorage.getItem("ordem") ?? "new";
if (!$("sort").value) $("sort").value = "new";
$("sort").onchange = () => { localStorage.setItem("ordem", $("sort").value); route(true); };
document.addEventListener("keydown", (event) => {
	if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || event.target.matches("input, select, textarea")) return;
	if (current !== "s-videos" || $("tools").hidden) return;
	event.preventDefault();
	$("search").focus();
});

const address = (id) => `${location.origin}/v/${id}`;

function card(video, latest) {
	const place = !folder && library.folders.find((f) => f.id === video.folderId);
	const mark = JSON.stringify([video, latest, place, folder?.id, when(video.createdAt), stalled(video)]);
	const saved = cards.get(video.id);
	if (saved?.mark === mark) return saved.node;

	const href = `/v/${video.id}`;
	const thumb = element("a", { className: "thumb", href, ariaLabel: `Assistir: ${video.title}` });
	if (sending(video)) {
		const percent = video.progress || 0;
		thumb.append(element("span", { className: "sending-badge" }, element("strong", { textContent: `${percent}%` }), "Enviando"));
		thumb.style.setProperty("--done", `${percent}%`);
		thumb.classList.add("is-sending");
	} else if (stalled(video)) thumb.append("O envio não terminou");
	else if (video.thumb) thumb.append(element("img", { src: `/thumb/${video.id}`, alt: "", loading: latest ? "eager" : "lazy" }));
	else thumb.append(icon("play"));
	if (video.duration) thumb.append(element("span", { className: "badge", textContent: clock(video.duration) }));

	const title = element("a", { className: "title", href, textContent: video.title });
	const rename = () => editInPlace(title, {
		value: video.title, label: "Título do vídeo", max: 120,
		save: async (text) => {
			await send("PATCH", `/api/videos/${video.id}`, { title: text });
			title.textContent = text;
			setTimeout(() => refresh().catch(() => {}));
		},
	});
	// Nos outros vídeos, Renomear fica no menu.
	const pencil = latest && element("button", { type: "button", className: "round pencil", ariaLabel: `Renomear ${video.title}`, title: "Renomear" }, icon("edit"));
	if (pencil) pencil.onclick = rename;

	const facts = element("p", { className: "facts" }, element("span", { textContent: when(video.createdAt) }));
	if (place) facts.append(element("a", { href: `#/pasta/${place.id}`, textContent: place.name }));
	if (video.status !== "uploading") facts.append(element("span", { textContent: plural(video.views, "visualização", "visualizações") }));

	const copy = element("button", { type: "button", className: latest ? "primary" : "round", ariaLabel: `Copiar link de ${video.title}`, title: "Copiar link" }, icon("link"));
	if (latest) copy.append("Copiar link");
	copy.onclick = guard(async () => {
		await navigator.clipboard.writeText(address(video.id)).catch(() => { throw new Error(`Não consegui copiar. O link é ${address(video.id)}`); });
		copy.firstChild.replaceWith(icon("check"));
		copy.classList.add("copied");
		toast("Link copiado.");
		setTimeout(() => { copy.firstChild.replaceWith(icon("link")); copy.classList.remove("copied"); }, 1800);
	});

	const info = element("div", { className: "info" });
	const actions = element("div", { className: "actions" }, copy, ...(pencil ? [pencil] : []), ...menu(video, info, rename));
	info.append(element("div", { className: "name" }, title), facts, actions);
	const node = element("li", { className: latest ? "card latest" : "card" }, thumb, info);
	node.dataset.id = video.id;
	cards.set(video.id, { mark, node });
	return node;
}

// Menu suspenso de cada vídeo (popover nativo: fecha com Esc ou clique fora).
function menu(video, info, rename) {
	const list = element("div", { className: "menu" });
	list.popover = "auto";
	const toggle = element("button", { type: "button", className: "round more", ariaLabel: `Mais ações de ${video.title}`, title: "Mais ações" }, icon("dots"));
	toggle.popoverTargetElement = list;

	const item = (symbol, label, action) => {
		const button = element("button", { type: "button" }, icon(symbol), element("span", { textContent: label }));
		button.onclick = action;
		return button;
	};
	const move = async (id) => {
		await send("PATCH", `/api/videos/${video.id}`, { folderId: id });
		return id;
	};
	const moveTo = (id, name) => guard(async () => {
		list.hidePopover();
		await move(id);
		await refresh();
		toast(name ? `Movido para ${name}.` : "O vídeo saiu da pasta.");
	});
	const folders = () => {
		const back = item("back", "Mover para pasta", () => { first(); list.children[1].focus(); });
		const others = library.folders.map((f) => {
			const here = f.id === video.folderId;
			const button = item(here ? "check" : "folder", f.name, here ? () => list.hidePopover() : moveTo(f.id, f.name));
			if (here) button.setAttribute("aria-current", "true");
			return button;
		});
		const add = item("plus", "Nova pasta", () => newFolder(add, move));
		const scroll = element("div", { className: "menu-scroll" }, ...others);
		list.replaceChildren(back, element("hr"), scroll, add);
		if (video.folderId) list.append(item("videos", "Tirar da pasta", moveTo("")));
		place();
		back.focus();
	};
	const first = () => {
		const remove = item("trash", "Excluir", () => {
			list.hidePopover();
			ask(info, {
				text: "Excluir este vídeo? O link, a transcrição e as visualizações somem de vez. O arquivo fica 30 dias na lixeira do Drive.",
				yes: "Excluir vídeo", opener: toggle,
				action: async () => {
					await send("DELETE", `/api/videos/${video.id}`);
					cards.delete(video.id);
					const next = info.closest?.(".card")?.nextElementSibling ?? null;
					library.videos = library.videos.filter((v) => v.id !== video.id);
					route(true);
					(next?.querySelector(".thumb") ?? $("heading")).focus();
					toast("Vídeo excluído.");
				},
			});
		});
		remove.className = "danger";
		list.replaceChildren(
			item("edit", "Renomear", () => { list.hidePopover(); rename(); }),
			item("folder", "Mover para pasta", folders),
			remove);
	};
	const place = () => {
		const anchor = toggle.getBoundingClientRect();
		const below = anchor.bottom + 6;
		const room = innerHeight - (matchMedia("(max-width: 800px)").matches ? 84 : 8);
		list.style.top = `${Math.max(8, below + list.offsetHeight > room ? anchor.top - list.offsetHeight - 6 : below)}px`;
		list.style.left = `${Math.max(8, Math.min(anchor.right, innerWidth - 8) - list.offsetWidth)}px`;
	};
	first();
	list.addEventListener("toggle", (event) => {
		if (event.newState !== "open") return first();
		place();
		list.firstChild.focus();
	});
	list.onkeydown = (event) => {
		const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
		if (!step || event.target.matches("input")) return;
		event.preventDefault();
		const buttons = [...list.querySelectorAll("button")];
		buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length].focus();
	};
	return [toggle, list];
}

/* ---------- começar ---------- */

function renderStart() {
	const { drive, email, aiIncluded, aiKey } = account;
	$("startTitle").textContent = drive ? "Tudo pronto para gravar" : "Falta só o seu Drive";
	$("startEmail").textContent = email;
	$("startDrive").classList.toggle("ok", drive);
	$("startRecord").classList.toggle("wait", !drive);
	$("startGo").classList.toggle("primary", drive);
	$("startNote").replaceChildren("Quando você parar, o link já fica pronto para enviar.");
	if (!aiIncluded && !aiKey) $("startNote").append(" Se quiser legenda e título automáticos, ", element("a", { href: "#/ajustes/transcricao", textContent: "informe uma chave da Groq" }), ".");
}

/* ---------- ajustes ---------- */

function renderAccount() {
	const { drive, aiKey, aiIncluded, admin, email } = account;
	$("who").textContent = $("who").title = email;
	$("accountEmail").textContent = $("leaveWhat").textContent = email;
	$("navPeople").hidden = !admin;
	document.body.classList.toggle("owner", admin);
	renderWaiting(account.waiting);

	$("driveText").textContent = drive
		? "Conectado. Os vídeos ficam na pasta Gravador do seu Drive, por ano e mês."
		: "Conecte o seu Drive para gravar. O Gravador só enxerga os arquivos que ele mesmo cria.";
	$("driveButton").textContent = drive ? "Conectar de novo" : "Conectar meu Drive";
	$("driveButton").classList.toggle("primary", !drive);
	$("keyText").textContent = aiKey
		? `Ligada com a sua chave da Groq de final ${aiKey}.`
		: aiIncluded
			? "Ligada com a cota da sua conta na Cloudflare. Se quiser, use uma chave da Groq no lugar."
			: "Desligada. Com uma chave da Groq, os seus vídeos ganham transcrição, legendas e título.";
	$("keyLabel").textContent = aiKey ? "Trocar a chave da Groq" : "Chave da Groq";
	$("removeKey").hidden = !aiKey;
	$("leaveLink").hidden = admin;
	$("signup").checked = account.signup === "open";
	renderSignup();
}

async function refreshAccount() {
	account = await api("/api/me");
	renderAccount();
}

$("keyForm").onsubmit = async (event) => {
	event.preventDefault();
	const key = $("key").value.trim();
	problem("keyError");
	$("key").ariaInvalid = null;
	const fail = (text) => {
		problem("keyError", text);
		$("key").ariaInvalid = "true";
		$("key").focus();
	};
	if (!key) return fail("Cole a sua chave da Groq.");
	$("saveKey").disabled = true;
	$("saveKey").textContent = "Conferindo…";
	try {
		await send("PUT", "/api/ai-key", { key });
		$("key").value = "";
		await refreshAccount();
		toast("Chave salva.");
	} catch (error) {
		fail(error.message);
	} finally {
		$("saveKey").disabled = false;
		$("saveKey").textContent = "Salvar chave";
	}
};
$("removeKey").onclick = () => ask($("removeKey"), {
	text: account.aiIncluded
		? "Remover a chave? A transcrição volta a usar a cota da Cloudflare."
		: "Remover a chave? Os próximos vídeos ficam sem transcrição e sem título automático.",
	yes: "Remover chave", opener: $("removeKey"),
	action: async () => {
		await send("DELETE", "/api/ai-key");
		await refreshAccount();
		toast("Chave removida.");
	},
});

once($("connect"), async () => {
	const { token } = await send("POST", "/api/devices");
	location.href = `gravador://connect?token=${token}`;
	$("connectText").textContent = "Aceite o pedido do navegador para abrir o Gravador. Se nada apareceu, o app ainda não está instalado neste computador.";
});
$("revoke").onclick = () => ask($("revoke"), {
	text: "Desconectar todos os apps? Para gravar por eles de novo, será preciso conectar cada um.",
	yes: "Desconectar todos", opener: $("revoke"),
	action: async () => {
		await send("DELETE", "/api/devices");
		$("connectText").textContent = "Todos os apps foram desconectados.";
	},
});

$("leaveEmail").oninput = () => ($("leave").disabled = $("leaveEmail").value.trim().toLowerCase() !== account.email);
$("leaveForm").onsubmit = async (event) => {
	event.preventDefault();
	if ($("leave").disabled) return;
	$("leave").disabled = true;
	problem("leaveError");
	try {
		await send("DELETE", "/api/me");
		location.href = "/auth/logout";
	} catch (error) {
		problem("leaveError", error.message);
		$("leave").disabled = false;
	}
};

/* ---------- pessoas ---------- */

function renderWaiting(total) {
	$("waitingCount").hidden = !total;
	$("waitingCount").textContent = total ?? "";
	$("waitingCount").ariaLabel = total ? plural(total, "pedido", "pedidos") : null;
}

function renderSignup() {
	$("signupText").textContent = $("signup").checked
		? "Qualquer conta Google entra e usa o Gravador, sem pedir a você."
		: "Cada pessoa nova espera a sua autorização.";
}

$("signup").onchange = guard(async () => {
	const open = $("signup").checked;
	renderSignup();
	try {
		await send("PUT", "/api/signup", { open });
		account.signup = open ? "open" : "closed";
	} catch (error) {
		$("signup").checked = !open;
		renderSignup();
		throw error;
	}
});

function retryBox(error, action) {
	const button = element("button", { type: "button", textContent: "Tentar de novo" });
	const box = element("div", { className: "empty" }, element("p", { textContent: error.message }), button);
	button.onclick = () => action().catch((again) => box.replaceWith(retryBox(again, action)));
	return box;
}

async function loadPeople() {
	if (!$("peopleList").children.length) $("peopleList").append(element("p", { className: "lead", textContent: "Carregando…" }));
	const { users } = await api("/api/users");
	if (document.querySelector("#peopleList [data-editing]")) return;
	account.waiting = users.filter((u) => u.status === "pending").length;
	renderWaiting(account.waiting);
	const group = (title, status, className = "") => {
		const people = users.filter((u) => u.status === status);
		if (!people.length) return [];
		return [element("section", { className: `people ${className}` }, element("h2", { textContent: title }), element("ul", {}, ...people.map(person)))];
	};
	$("peopleList").replaceChildren(
		...group("Pedidos de acesso", "pending", "requests"), ...group("Com acesso", "approved"), ...group("Bloqueados", "blocked"));
	if (!users.length) $("peopleList").append(element("div", { className: "empty" },
		element("p", { textContent: "Ninguém pediu acesso ainda. Envie o endereço do Gravador; o pedido aparece aqui quando a pessoa entrar." })));
}

function person(user) {
	const path = `/api/users/${encodeURIComponent(user.email)}`;
	const set = (status, text) => async () => {
		await send("PATCH", path, { status });
		await loadPeople();
		toast(text);
	};
	const button = (label, className = "") => element("button", { type: "button", className, textContent: label, ariaLabel: `${label} ${user.email}` });
	const actions = element("div", { className: "row" });
	if (user.status !== "approved") {
		const allow = button(user.status === "pending" ? "Autorizar" : "Desbloquear", user.status === "pending" ? "ink" : "");
		once(allow, set("approved", `${user.email} já pode gravar.`));
		actions.append(allow);
	}
	if (user.status === "pending") {
		const refuse = button("Recusar");
		once(refuse, set("blocked", `O pedido de ${user.email} foi recusado.`));
		actions.append(refuse);
	}
	if (user.status === "approved") {
		const block = button("Bloquear", "quiet");
		block.onclick = () => ask(actions, {
			text: "Bloquear? A pessoa não grava mais e os links dela saem do ar. Dá para desbloquear depois.",
			yes: "Bloquear", opener: block, action: set("blocked", `${user.email} foi bloqueado.`),
		});
		actions.append(block);
	}
	if (user.status === "blocked") {
		const remove = button("Remover", "danger");
		remove.onclick = () => ask(actions, {
			text: "Remover de vez? A biblioteca e os links da pessoa são apagados. Os arquivos continuam no Drive dela.",
			yes: "Remover", opener: remove,
			action: async () => {
				await send("DELETE", path);
				await loadPeople();
				toast(`${user.email} foi removido.`);
			},
		});
		actions.append(remove);
	}
	const usage = user.videos ? `${plural(user.videos, "vídeo", "vídeos")}, ${size(user.bytes)}` : "Nenhum vídeo";
	return element("li", {},
		element("div", { className: "person" },
			element("strong", {}, user.email.split("@")[0], element("wbr"), `@${user.email.split("@")[1]}`),
			element("span", { textContent: user.status === "pending" ? `Pediu em ${new Date(user.createdAt).toLocaleDateString("pt-BR", { day: "numeric", month: "long" })}` : usage })),
		actions);
}

/* ---------- gravar: preparação ---------- */

// Etapas: prep, live, review, send, done. A gravação continua mesmo que a pessoa abra outra tela.
let step = "prep";
let recorder, blob, streams = [], mixer, ticker, startedAt, duration = 0, seconds = 0;
let uploadedFileId, upload, doneId, transcribing = 0;
let micStream, cameraStream, micWatch;
const canRecord = Boolean(navigator.mediaDevices?.getDisplayMedia && window.MediaRecorder);
const floater = element("video", { muted: true, playsInline: true }); // a janela flutuante usa um vídeo só dela

const unsent = () => step === "live" || step === "review" || step === "send";
function busy() { return unsent() || transcribing > 0; }

function renderRecorder() {
	const blocked = step === "prep" && !account.drive;
	$("recNoDrive").hidden = !blocked;
	$("recPrep").hidden = blocked || step !== "prep";
	$("recLive").hidden = step !== "live";
	$("recReview").hidden = step !== "review";
	$("recSend").hidden = step !== "send";
	$("recDone").hidden = step !== "done";
	$("recTitle").textContent = {
		prep: canRecord ? "Gravar a tela" : "Enviar um vídeo", live: "Gravando a sua tela", review: "Confira e envie", send: "Enviando o seu vídeo", done: "Pronto para enviar",
	}[step];
	$("canRecord").hidden = !canRecord;
	$("cannotRecord").hidden = canRecord;
	$("booth").classList.toggle("off", !canRecord);
	$("pick").classList.toggle("primary", !canRecord);
	if (step === "prep" && !blocked && canRecord) openMic(false);
}

function setStep(next) {
	step = next;
	const here = current === "s-gravar";
	if (!here && (next === "review" || next === "live")) {
		clicked = true;
		location.hash = "#/gravar";
	}
	if (here) {
		if (next !== "prep") leaveBooth();
		renderRecorder();
		$("recTitle").focus({ preventScroll: true });
		scrollTo(0, 0);
	}
	renderJob();
}

// Fora da tela Gravar, uma barra lembra que há algo em andamento.
function renderJob() {
	const text = { live: `Gravando ${clock(seconds)}`, review: "Uma gravação espera o envio", send: `Enviando ${$("sendPercent").textContent}` }[step];
	$("job").hidden = !text || current === "s-gravar";
	$("job").classList.toggle("is-live", step === "live");
	if ($("jobText").textContent !== text) $("jobText").textContent = text ?? "";
	$("jobStop").hidden = step !== "live";
}

const bars = Array.from({ length: 24 }, () => element("i"));
$("meter").append(...bars);
$("mic").checked = localStorage.getItem("microfone") !== "0";

const micState = () => navigator.permissions?.query({ name: "microphone" }).then((p) => p.state, () => "prompt") ?? Promise.resolve("prompt");

// `force`: a pessoa pediu. Sem isso, só liga se a permissão já existir.
async function openMic(force) {
	const on = $("mic").checked;
	$("micBody").hidden = !on;
	if (!on) return closeMic();
	if (micStream) return;
	const state = await micState();
	if (micStream || !$("mic").checked || step !== "prep" || current !== "s-gravar") return;
	if (state !== "granted" && !force) {
		$("micAllow").hidden = state === "denied";
		$("micText").textContent = state === "denied"
			? "O navegador bloqueou o microfone. Libere no cadeado, ao lado do endereço."
			: "O navegador pede a permissão no primeiro uso.";
		return;
	}
	try {
		const id = $("micDevice").value;
		const stream = await navigator.mediaDevices.getUserMedia({ audio: id ? { deviceId: { exact: id } } : true });
		if (micStream || current !== "s-gravar" || step !== "prep" || !$("mic").checked) return stream.getTracks().forEach((t) => t.stop());
		micStream = stream;
		$("micAllow").hidden = true;
		await listDevices("audioinput", $("micDevice"), stream);
		watchMic();
	} catch {
		$("micAllow").hidden = false;
		$("micText").textContent = "Não consegui abrir o microfone. Libere o acesso ou grave sem ele.";
	}
}

async function listDevices(kind, select, stream) {
	const found = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === kind && d.deviceId);
	const active = stream.getTracks()[0].getSettings().deviceId;
	select.replaceChildren(...found.map((d, i) => element("option", { value: d.deviceId, textContent: d.label || `Opção ${i + 1}` })));
	if (active) select.value = active;
	select.hidden = found.length < 2;
}

// O halo do olho e as barras respondem à voz: dá para ver que o som está entrando.
function watchMic() {
	const context = new AudioContext();
	const analyser = context.createAnalyser();
	analyser.fftSize = 1024;
	context.createMediaStreamSource(micStream).connect(analyser);
	const samples = new Float32Array(analyser.fftSize);
	const wake = () => context.state === "suspended" && context.resume();
	addEventListener("pointerdown", wake);
	let heard = false, level = 0, frame;
	$("micText").textContent = "Fale alguma coisa para testar.";
	const tick = () => {
		analyser.getFloatTimeDomainData(samples);
		const now = Math.min(1, Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length) * 6);
		level = now > level ? now : level * 0.9;
		$("booth").style.setProperty("--level", level.toFixed(3));
		bars.forEach((bar, i) => bar.classList.toggle("on", level * bars.length > i + 0.5));
		if (!heard && level > 0.12) {
			heard = true;
			$("micText").textContent = "O som está chegando.";
		}
		frame = requestAnimationFrame(tick);
	};
	tick();
	micWatch = () => {
		cancelAnimationFrame(frame);
		removeEventListener("pointerdown", wake);
		context.close();
		$("booth").style.setProperty("--level", 0);
		bars.forEach((bar) => bar.classList.remove("on"));
	};
}

function closeMic() {
	micWatch?.();
	micWatch = null;
	micStream?.getTracks().forEach((track) => track.stop());
	micStream = null;
}

$("mic").onchange = () => {
	localStorage.setItem("microfone", $("mic").checked ? "1" : "0");
	openMic(true);
};
$("micAllow").onclick = () => openMic(true);
$("micDevice").onchange = () => { closeMic(); openMic(true); };

// Sair da tela desliga o microfone e a câmera, a não ser que já esteja gravando.
function leaveBooth() {
	closeMic();
	if (step !== "live") closeCamera();
}

/* ---------- câmera flutuante (Picture-in-Picture) ---------- */

async function openCamera() {
	problem("recError");
	$("cameraBody").hidden = false;
	try {
		const id = $("cameraDevice").value;
		const stream = await navigator.mediaDevices.getUserMedia({ video: id ? { deviceId: { exact: id } } : true });
		if (!$("camera").checked || current !== "s-gravar") return stream.getTracks().forEach((t) => t.stop());
		cameraStream = stream;
		$("cameraView").srcObject = floater.srcObject = stream;
		$("cameraView").hidden = false;
		$("cameraView").play().catch(() => {});
		await listDevices("videoinput", $("cameraDevice"), stream);
		await floatCamera().catch(() => {}); // se o navegador não deixar agora, o botão resolve
	} catch {
		closeCamera();
		problem("recError", "Não consegui abrir a câmera. Confira se outro programa está usando e se o navegador tem permissão.");
	}
}

async function floatCamera() {
	if (!floater.requestPictureInPicture) throw new Error("Este navegador não solta a câmera na tela.");
	await floater.play();
	await floater.requestPictureInPicture();
}
floater.onenterpictureinpicture = () => ($("float").hidden = true);
floater.onleavepictureinpicture = () => ($("float").hidden = false);

function closeCamera() {
	cameraStream?.getTracks().forEach((track) => track.stop());
	cameraStream = null;
	if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
	$("cameraView").srcObject = floater.srcObject = null;
	$("cameraView").hidden = true;
	$("camera").checked = false;
	$("cameraBody").hidden = true;
}

$("camera").onchange = () => ($("camera").checked ? openCamera() : closeCamera());
$("float").onclick = guard(floatCamera);
$("cameraDevice").onchange = () => {
	cameraStream?.getTracks().forEach((track) => track.stop());
	openCamera();
};

/* ---------- gravação ---------- */

// Junta o som da aba/sistema com o microfone em uma única faixa.
function mixAudio(sources) {
	const tracks = sources.flatMap((source) => source.getAudioTracks());
	if (tracks.length < 2) return tracks;
	mixer = new AudioContext();
	const output = mixer.createMediaStreamDestination();
	for (const track of tracks)
		mixer.createMediaStreamSource(new MediaStream([track])).connect(output);
	return output.stream.getAudioTracks();
}

function release() {
	streams.forEach((s) => s.getTracks().forEach((track) => track.stop()));
	streams = [];
	mixer?.close();
	mixer = null;
	clearInterval(ticker);
}

$("start").onclick = async () => {
	if ($("start").disabled) return;
	$("start").disabled = true;
	problem("recError");
	let asking = "tela";
	try {
		const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
		streams = [screen];
		if ($("mic").checked) {
			asking = "microfone";
			const id = $("micDevice").value;
			streams.push(await navigator.mediaDevices.getUserMedia({ audio: id ? { deviceId: { exact: id } } : true }));
		}
		asking = "";

		// MP4 primeiro: toca em qualquer navegador, inclusive no iPhone.
		const mimeType = [
			"video/mp4;codecs=avc1.64002A,mp4a.40.2",
			"video/webm;codecs=vp9,opus",
			"video/webm",
		].find((type) => MediaRecorder.isTypeSupported(type));

		const chunks = [];
		recorder = new MediaRecorder(
			new MediaStream([...screen.getVideoTracks(), ...mixAudio(streams)]),
			{ mimeType, videoBitsPerSecond: 4_000_000 },
		);
		recorder.ondataavailable = (event) => chunks.push(event.data);
		recorder.onstop = () => {
			release();
			duration = Math.round((Date.now() - startedAt) / 1000);
			review(new Blob(chunks, { type: recorder.mimeType }), `Gravação ${new Date().toLocaleString("pt-BR")}`);
			closeCamera();
		};
		screen.getVideoTracks()[0].onended = stop;
		recorder.start(1000);
		startedAt = Date.now();
		seconds = 0;
		$("timer").textContent = "0:00";
		ticker = setInterval(() => {
			seconds = Math.floor((Date.now() - startedAt) / 1000);
			$("timer").textContent = clock(seconds);
			document.title = `${clock(seconds)} Gravando | Gravador`;
			renderJob();
		}, 500);
		setStep("live");
	} catch {
		release();
		problem("recError", asking === "tela" ? "Nenhuma tela foi escolhida. Clique em Gravar a tela e selecione o que mostrar."
			: asking === "microfone" ? "Não consegui abrir o microfone. Libere o acesso ou desligue o microfone para gravar sem ele."
			: "A gravação não começou. Tente de novo ou use o Chrome.");
	} finally {
		$("start").disabled = false;
	}
};

function stop() {
	if (recorder?.state === "recording") recorder.stop();
}
$("stop").onclick = $("jobStop").onclick = stop;

function review(file, title) {
	blob = file;
	uploadedFileId = null;
	document.title = "Gravar | Gravador";
	$("preview").src = URL.createObjectURL(blob);
	$("title").value = title;
	$("titleHint").hidden = !(account.aiKey || account.aiIncluded) || !/^Gravação /.test(title);
	$("download").href = $("preview").src;
	$("download").download = `${title.replace(/[\\/:*?"<>|]+/g, "-")}.${blob.type.includes("mp4") ? "mp4" : "webm"}`;
	problem("sendError");
	setStep("review");
}

function clearRecording() {
	URL.revokeObjectURL($("preview").src);
	$("preview").removeAttribute("src");
	$("preview").load();
	blob = null;
}

$("discard").onclick = () => ask($("reviewMore"), {
	text: "Descartar? Este vídeo ainda não foi enviado e não dá para recuperar.", yes: "Descartar", opener: $("discard"),
	action: async () => {
		clearRecording();
		setStep("prep");
	},
});

/* ---------- enviar um arquivo pronto ---------- */

$("pick").onclick = () => $("file").click();
$("file").onchange = () => {
	takeFile($("file").files[0]);
	$("file").value = "";
};
function takeFile(file) {
	if (!file) return;
	if (!/^video\/(mp4|webm)$/.test(file.type)) return problem("recError", "Este arquivo não é MP4 nem WebM. Converta o vídeo e tente de novo.");
	problem("recError");
	duration = 0; // vem da prévia
	review(file, file.name.replace(/\.\w+$/, "").slice(0, 120));
}
for (const type of ["dragenter", "dragover", "dragleave", "drop"])
	$("recPrep").addEventListener(type, (event) => {
		if (!event.dataTransfer?.types.includes("Files")) return;
		event.preventDefault();
		$("recPrep").classList.toggle("dropping", type === "dragover" || type === "dragenter");
		if (type === "drop") takeFile(event.dataTransfer.files[0]);
	});
$("preview").onloadedmetadata = () => {
	const total = $("preview").duration;
	if (!duration && Number.isFinite(total)) duration = Math.round(total);
};

/* ---------- envio ---------- */

async function sendThumbnail(id) {
	const source = $("preview");
	if (!source.videoWidth) return;
	// O primeiro quadro costuma ser vazio: usa um pouco adiante.
	if (!source.currentTime) await new Promise((resolve) => {
		source.onseeked = resolve;
		setTimeout(resolve, 1500);
		source.currentTime = Math.min(1, duration / 2);
	});
	const canvas = element("canvas", { width: 640, height: Math.round((640 * source.videoHeight) / source.videoWidth) });
	canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
	const image = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.7));
	if (image) await api(`/api/videos/${id}/thumbnail`, { method: "PUT", body: image });
}

function percent(value) {
	const done = Math.floor(value * 100);
	$("progress").value = done;
	$("sendPercent").textContent = `${done}%`;
	$("sendFill").style.transform = `scaleY(${value})`;
	renderJob();
}

function uploadToDrive(url) {
	const began = Date.now();
	return new Promise((resolve, reject) => {
		const request = (upload = new XMLHttpRequest());
		request.open("PUT", url);
		request.upload.onprogress = ({ loaded, total }) => {
			percent(loaded / total);
			const left = Math.ceil(((Date.now() - began) / loaded) * (total - loaded) / 1000);
			const ready = Date.now() - began > 3000 && left > 2;
			const text = `${size(total)} para o seu Drive${ready ? `, ${left > 90 ? `faltam uns ${Math.round(left / 60)} minutos` : `faltam uns ${Math.ceil(left / 10) * 10} segundos`}` : ""}.`;
			if ($("sendText").textContent !== text) $("sendText").textContent = text;
		};
		request.onload = () =>
			request.status < 300
				? resolve(JSON.parse(request.responseText).id)
				: reject(new Error("O envio ao Drive falhou. Tente de novo."));
		request.onerror = () => reject(new Error("A conexão com o Drive caiu. O vídeo continua aqui: envie de novo."));
		request.onabort = () => reject(new Error("Envio cancelado. O vídeo continua aqui."));
		request.send(blob);
	});
}
$("cancelSend").onclick = () => upload?.abort();

$("recReview").onsubmit = async (event) => {
	event.preventDefault();
	if (step !== "review") return;
	const title = $("title").value;
	const file = blob, time = duration;
	problem("sendError");
	$("preview").pause();
	percent(0);
	$("sendText").textContent = "Preparando o envio.";
	$("cancelSend").hidden = false;
	setStep("send");
	try {
		// Se só o último passo falhar, não reenvia o arquivo.
		if (!uploadedFileId) {
			const { uploadUrl } = await send("POST", "/api/uploads", { title, mimeType: file.type, size: file.size });
			uploadedFileId = await uploadToDrive(uploadUrl);
		}
		percent(1);
		$("cancelSend").hidden = true;
		$("sendText").textContent = "Criando o link.";
		const { id } = await send("POST", "/api/videos", { fileId: uploadedFileId, title, duration: time });
		await sendThumbnail(id).catch(() => {}); // a miniatura é opcional
		clearRecording();
		await finished(id);
		if (account.aiKey || account.aiIncluded) transcribeLater(id, file);
		refresh().catch(() => {});
	} catch (error) {
		setStep("review");
		problem("sendError", error.message);
		if (error.message.includes("sessão")) $("sendError").append(" ", element("a", { href: "/auth/login", target: "_blank", rel: "noopener", textContent: "Entre em outra aba" }), " e envie de novo. O vídeo continua aqui.");
		if (current !== "s-gravar") toast(error.message);
	}
};

async function finished(id) {
	doneId = id;
	const link = address(id);
	$("doneLink").href = $("doneOpen").href = link;
	$("doneLink").textContent = link.replace(/^https?:\/\//, "");
	const copied = await navigator.clipboard.writeText(link).then(() => true, () => false);
	$("doneText").textContent = copied ? "Link copiado. É só colar." : "O vídeo está no seu Drive. Copie o link para enviar.";
	$("doneCopy").textContent = copied ? "Copiar de novo" : "Copiar link";
	setStep("done");
	if (current !== "s-gravar") toast(copied ? "Vídeo enviado. Link copiado." : "Vídeo enviado.");
}

// A transcrição segue sozinha: o link já funciona e a tela já está livre.
async function transcribeLater(id, file) {
	transcribing++;
	const tell = (text) => doneId === id && ($("doneText").textContent = text);
	const before = $("doneText").textContent;
	try {
		await transcribeBlob(id, file, (text) => tell(`${before} ${text} Deixe esta aba aberta.`));
		tell(`${before} A transcrição também está pronta.`);
		refresh().catch(() => {});
	} catch (error) {
		tell(`${before} O vídeo ficou sem transcrição: ${error.message}`);
	} finally {
		transcribing--;
	}
}

$("doneCopy").onclick = guard(async () => {
	await navigator.clipboard.writeText(address(doneId));
	toast("Link copiado.");
});
$("again").onclick = () => setStep("prep");

window.onbeforeunload = () => (busy() ? true : undefined);

// Atualiza os números ao voltar para a aba.
window.onfocus = () => {
	if (!library || !$("gate").hidden || editing()) return;
	refresh().catch(() => {});
	if (current === "s-pessoas") loadPeople().catch(() => {});
};

// O esqueleto da página é o da biblioteca; as outras telas esperam em branco.
if (![undefined, "videos", "pasta"].includes(parse().parts[0])) show("");
boot();
