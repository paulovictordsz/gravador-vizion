const $ = (id) => document.getElementById(id);
const videoId = location.pathname.split("/").pop();
const video = $("video");
let data, viewed = false, toastTimer;

function toast(text) {
	$("toast").textContent = text;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => ($("toast").textContent = ""), 4000);
}

async function api(method, path, body) {
	const response = await fetch(path, {
		method,
		headers: body ? { "Content-Type": "application/json" } : {},
		body: body && JSON.stringify(body),
	});
	const result = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(result.error ?? "Falha na requisição");
	return result;
}

const guard = (action) => (event) => {
	event?.preventDefault();
	action(event).catch((error) => toast(error.message));
};

const clock = (total) =>
	`${Math.floor(total / 60)}:${String(Math.floor(total % 60)).padStart(2, "0")}`;

// Arquivo ainda sem duração no banco: usa a que o player descobrir.
const length = () => data.duration || (Number.isFinite(video.duration) ? video.duration : 0);

const isDefault = (title) => /^Gravação( |$)/.test(title);
const dots = '<span class="dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span>';
let timer, waits = 0;

// Consulta de novo daqui a pouco; uma falha de rede não interrompe a espera.
function again(ms) {
	clearTimeout(timer);
	timer = setTimeout(() => load().catch(() => again(5000)), ms);
}

// Enquanto o nome não chega, o título avisa o que está acontecendo.
function heading(text, busy) {
	const title = $("title");
	title.textContent = text;
	if (busy) title.insertAdjacentHTML("beforeend", dots);
	document.title = text;
}

async function load() {
	data = await api("GET", `/api/public/${videoId}`);
	$("date").textContent = new Date(data.createdAt).toLocaleDateString("pt-BR", { dateStyle: "long" });
	$("views").textContent = data.views === 1 ? "1 visualização" : `${data.views} visualizações`;
	$("title").classList.toggle("editable", data.owner);
	$("title").tabIndex = data.owner ? 0 : -1;
	$("title").title = data.owner ? "Clique para renomear" : "";

	const uploading = data.status === "uploading";
	$("uploading").hidden = !uploading;
	$("content").hidden = uploading;
	document.querySelector(".watch").classList.toggle("solo", !data.owner && !data.transcript?.length);
	if (uploading) {
		const named = !isDefault(data.title);
		heading(named ? data.title : "Vídeo em upload", !named);
		$("panel").hidden = true;
		if (data.progress) $("upload").value = data.progress;
		else $("upload").removeAttribute("value");
		$("uploadTitle").textContent = data.progress >= 99 ? "Quase lá" : "Subindo o seu vídeo";
		$("uploadText").textContent = data.progress
			? `${data.progress}% enviado. O vídeo aparece aqui sozinho.`
			: "O envio está em andamento. O vídeo aparece aqui sozinho.";
		return again(1500);
	}

	// Logo após o envio, a transcrição e o título chegam em alguns segundos.
	const recent = Date.now() - new Date(data.createdAt) < 15 * 60_000;
	const naming = data.owner && recent && isDefault(data.title) && data.transcript?.length !== 0 && waits < 24;
	if (naming) heading("Gerando o título", true);
	else heading(data.title, false);

	$("details").hidden = !data.owner;
	if (data.owner) {
		$("download").href = `/stream/${videoId}`;
		$("download").download = `${data.title}.mp4`;
	}
	if (!video.src) {
		video.poster = `/thumb/${videoId}`; // sem isso o player começa preto
		video.src = `/stream/${videoId}`;
	}
	render();
	if (naming) {
		waits++;
		again(3000);
	}
}

/* ---------- renomear clicando no título ---------- */

function editTitle() {
	if (!data?.owner) return;
	const input = $("titleInput");
	input.value = isDefault(data.title) && data.status === "uploading" ? "" : data.title;
	input.placeholder = data.title;
	$("title").hidden = true;
	input.hidden = false;
	input.focus();
	input.select();
}

$("title").onclick = editTitle;
$("title").onkeydown = (event) => {
	if (event.key === "Enter") {
		event.preventDefault();
		editTitle();
	}
};
$("titleInput").onkeydown = (event) => {
	if (event.key === "Escape") event.target.value = "";
	if (event.key === "Enter" || event.key === "Escape") event.target.blur();
};
// Clicar fora salva.
$("titleInput").onblur = guard(async () => {
	const title = $("titleInput").value.trim();
	$("titleInput").hidden = true;
	$("title").hidden = false;
	if (!title || title === data.title) return;
	heading(title, false);
	await api("PATCH", `/api/videos/${videoId}`, { title });
	await load();
	toast("Título salvo.");
});

function render() {
	saving();
	const sentences = data.transcript ?? [];
	const panel = data.owner || sentences.length > 0;
	$("panel").hidden = !panel;
	document.querySelector(".watch").classList.toggle("solo", !panel);
	$("transcribe").hidden = !data.owner;
	$("transcribe").textContent = sentences.length ? "Gerar de novo" : "Gerar transcrição";
	$("transcript").replaceChildren(...sentences.map(({ start, text }) => {
		const item = document.createElement("li");
		const stamp = document.createElement("button");
		stamp.type = "button";
		stamp.className = "stamp";
		stamp.textContent = clock(start);
		stamp.onclick = () => {
			video.currentTime = start;
			video.play();
		};
		item.append(stamp, " ", text);
		return item;
	}));
	$("cc").hidden = !sentences.length || data.status === "uploading";
	captions(sentences);
}

// Quebra cada frase em trechos de uma linha, como legenda de filme.
// O tempo de cada trecho é proporcional ao tamanho dele.
function shorten({ start, end, text }) {
	const lines = [""];
	for (const word of text.split(/\s+/)) {
		const line = lines.at(-1);
		const full = line.length + word.length >= 42 || (line.length > 22 && /[.!?,;:]$/.test(line));
		if (line && full) {
			// "a", "de", "e" não ficam sobrando no fim: descem para a próxima linha.
			const tail = line.match(/^(.+) (\S{1,2})$/);
			if (tail) lines[lines.length - 1] = tail[1];
			lines.push(tail ? `${tail[2]} ${word}` : word);
		}
		else lines[lines.length - 1] = line ? `${line} ${word}` : word;
	}
	const total = lines.reduce((sum, line) => sum + line.length, 0) || 1;
	let from = start;
	return lines.map((line) => {
		const to = from + ((end - start) * line.length) / total;
		const part = { start: from, end: to, text: line };
		from = to;
		return part;
	});
}

// Legendas no próprio player, a partir da transcrição.
let track;
function captions(sentences) {
	if (!track && !sentences.length) return;
	track ??= video.addTextTrack("captions", "Português", "pt-BR");
	track.mode = "hidden";
	for (const cue of [...(track.cues ?? [])]) track.removeCue(cue);
	for (const { start, end, text } of sentences.flatMap(shorten)) {
		const cue = new VTTCue(start, end, text.replace(/&/g, "&amp;").replace(/</g, "&lt;"));
		cue.line = -3; // um pouco acima dos controles
		track.addCue(cue);
	}
	showCaptions(localStorage.getItem("legendas") === "1");
}

// A escolha de ver legendas vale para os próximos vídeos.
function showCaptions(on) {
	track.mode = on ? "showing" : "hidden";
	$("cc").setAttribute("aria-pressed", String(on));
}

$("cc").onclick = () => {
	const on = track?.mode !== "showing";
	localStorage.setItem("legendas", on ? "1" : "0");
	if (track) showCaptions(on);
};

$("transcribe").onclick = guard(async () => {
	$("transcribe").disabled = true;
	try {
		$("progressText").textContent = "Baixando o áudio…";
		const response = await fetch(`/stream/${videoId}`);
		if (!response.ok) throw new Error("Não consegui ler o vídeo");
		await transcribeBlob(videoId, await response.blob(), (text) => ($("progressText").textContent = text));
		await load();
		$("progressText").textContent = data.transcript?.length ? "" : "Não encontrei fala no vídeo.";
	} finally {
		$("transcribe").disabled = false;
	}
});

function saving() {
	const total = length();
	const rate = Number($("speed").value);
	video.playbackRate = video.defaultPlaybackRate = rate;
	$("saving").textContent = !total ? "" : rate === 1 ? clock(total) : `${clock(total)} → ${clock(total / rate)}`;
}

$("speed").onchange = saving;
$("play").onclick = () => video.play();
video.onloadedmetadata = render;
video.onplay = () => {
	$("overlay").hidden = true;
	if (!viewed) {
		viewed = true;
		api("POST", `/api/public/${videoId}/view`, {}).catch(() => {});
	}
};
video.onerror = () => toast("Não foi possível carregar o vídeo. Tente mais tarde.");

$("share").onclick = guard(async () => {
	await navigator.clipboard.writeText(location.href);
	toast("Link copiado.");
});
$("suggest").onclick = guard(async () => {
	const { title } = await api("POST", `/api/videos/${videoId}/title`, {});
	await load();
	toast(`Título: ${title}`);
});
$("remove").onclick = () => {
	$("remove").hidden = true;
	$("removeAsk").hidden = false;
	$("removeNo").focus();
};
$("removeNo").onclick = () => {
	$("removeAsk").hidden = true;
	$("remove").hidden = false;
	$("remove").focus();
};
$("removeAsk").onkeydown = (event) => event.key === "Escape" && $("removeNo").click();
$("removeYes").onclick = guard(async () => {
	$("removeYes").disabled = true;
	try {
		await api("DELETE", `/api/videos/${videoId}`);
		location.href = "/";
	} finally {
		$("removeYes").disabled = false;
	}
});

// A transcrição do app chega um pouco depois: atualiza ao voltar para a aba.
window.onfocus = () => data && load().catch(() => {});

const missing = () => heading("Vídeo não encontrado", false);
load().catch(missing);
