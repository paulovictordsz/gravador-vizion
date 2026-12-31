const bridge = window.gravador;
let card = null, copied = 0;

bridge.on("card", (next) => {
	card = next;
	const { status, percent, message, preview, link } = card;
	document.body.className = status === "ready" ? "quiet" : status === "failed" ? "quiet failed" : "";
	$("image").hidden = !preview;
	if (preview && $("image").src !== preview) $("image").src = preview;
	if (percent) $("bar").value = percent;
	else $("bar").removeAttribute("value");
	$("status").textContent = {
		ready: message || "Pronto para compartilhar",
		failed: `O envio falhou. ${message}`,
		waiting: "Sem internet. O envio continua sozinho quando ela voltar.",
	}[status] ?? (message || `Enviando para o Drive${percent ? ` ${percent}%` : "…"}`);
	const failed = status === "failed";
	$("copy").hidden = !failed && !link;
	if (Date.now() < copied) return;
	setIcon($("copyIcon"), failed ? "restart" : "link");
	$("copyText").textContent = failed ? "Tentar de novo" : "Copiar link";
});

$("copy").onclick = async () => {
	if (card?.status === "failed") return bridge.invoke("card:retry");
	await bridge.invoke("card:copy");
	copied = Date.now() + 2000;
	setIcon($("copyIcon"), "check");
	$("copyText").textContent = "Copiado";
	setTimeout(() => { setIcon($("copyIcon"), "link"); $("copyText").textContent = "Copiar link"; }, 2000);
};
$("preview").onclick = () => bridge.invoke("card:open");
$("close").onclick = () => bridge.invoke("card:close");
document.documentElement.onpointerenter = () => bridge.send("card:hover", true);
document.documentElement.onpointerleave = () => bridge.send("card:hover", false);
