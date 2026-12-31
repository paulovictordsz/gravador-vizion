const bridge = window.gravador;
const clock = (total) => {
	const two = (value) => String(value).padStart(2, "0");
	const hours = Math.floor(total / 3600), minutes = Math.floor(total / 60) % 60;
	return hours ? `${hours}:${two(minutes)}:${two(total % 60)}` : `${minutes}:${two(total % 60)}`;
};
let pending = null;

const label = (node, text) => { node.title = text; node.setAttribute("aria-label", text); };
function draw({ seconds, paused, muted, shortcut, pauseKey }) {
	$("time").textContent = clock(seconds);
	document.body.classList.toggle("paused", paused);
	$("muted").hidden = !muted;
	setIcon($("pause"), paused ? "play" : "pause");
	label($("pause"), `${paused ? "Retomar" : "Pausar"} (${pauseKey})`);
	label($("stop"), `Parar e enviar (${shortcut})`);
	if (seconds === 0) ask(null);
}

// A confirmação acontece na própria barra, sem diálogo por cima da gravação.
function ask(action) {
	pending = action;
	$("ask").hidden = !action;
	$("bar").hidden = Boolean(action);
	if (!action) return;
	$("question").textContent = action === "restart" ? "Começar de novo?" : "Apagar a gravação?";
	$("yes").textContent = action === "restart" ? "Reiniciar" : "Apagar";
	$("no").focus();
}

$("stop").onclick = () => bridge.invoke("controls:action", "stop");
$("pause").onclick = () => bridge.invoke("controls:action", "pause");
$("restart").onclick = () => ask("restart");
$("discard").onclick = () => ask("discard");
$("no").onclick = () => ask(null);
$("yes").onclick = () => { bridge.invoke("controls:action", pending); ask(null); };
addEventListener("keydown", (event) => { if (event.key === "Escape") ask(null); });
bridge.on("tick", draw);
