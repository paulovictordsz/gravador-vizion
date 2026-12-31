// Bolha da câmera: arrastar move, dois cliques mudam o tamanho.
const bridge = window.gravador, video = document.getElementById("video");
let stream = null, turn = 0;

function close() {
	stream?.getTracks().forEach((track) => track.stop());
	stream = video.srcObject = null;
}

const reason = (error) => ({ NotAllowedError: "blocked", NotFoundError: "missing", OverconstrainedError: "missing" })[error.name] ?? "busy";

bridge.on("camera", async ({ device }) => {
	const mine = ++turn;
	const current = stream?.getVideoTracks()[0];
	if (device !== null && current?.readyState === "live" && (!device || current.getSettings().deviceId === device)) return;
	close();
	if (device === null) return;
	try {
		const next = await navigator.mediaDevices.getUserMedia({ video: { ...(device ? { deviceId: { ideal: device } } : {}), width: { ideal: 1280 }, height: { ideal: 720 } } });
		if (mine !== turn) return next.getTracks().forEach((track) => track.stop());
		stream = video.srcObject = next;
		next.getVideoTracks()[0].onended = () => { if (mine === turn) bridge.send("bubble:status", { error: "missing" }); };
		await video.play();
	} catch (error) {
		if (mine === turn) bridge.send("bubble:status", { error: reason(error) });
	}
});

video.onpointerdown = (event) => {
	if (event.button !== 0) return;
	video.setPointerCapture(event.pointerId);
	bridge.send("bubble:drag", true);
};
video.onpointerup = video.onpointercancel = () => bridge.send("bubble:drag", false);
video.ondblclick = () => bridge.invoke("bubble:resize");
