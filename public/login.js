const reasons = {
	cancelado: "Você cancelou a entrada no Google. Tente de novo quando quiser.",
	expirado: "O login demorou demais e expirou. Tente de novo.",
	email: "Esta conta Google não tem um e-mail verificado.",
	drive: "Entre de novo e marque o acesso ao Google Drive.",
	google: "O Google não concluiu o login. Tente de novo.",
};
const reason = new URLSearchParams(location.search).get("erro");
if (reason) {
	const box = document.getElementById("error");
	box.textContent = Object.hasOwn(reasons, reason) ? reasons[reason] : reasons.google;
	box.hidden = false;
}

// O olho do logo acompanha o ponteiro.
const pupil = document.getElementById("pupil");
if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
	addEventListener("pointermove", (event) => {
		const eye = pupil.ownerSVGElement.getBoundingClientRect();
		const x = (event.clientX - eye.left - eye.width / 2) / innerWidth;
		const y = (event.clientY - eye.top - eye.height / 2) / innerHeight;
		pupil.style.transform = `translate(${x * 14}px, ${y * 5}px)`;
	});
