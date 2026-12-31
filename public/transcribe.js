// Extrai o áudio do vídeo e manda em pedaços de 1 minuto para transcrever.
async function transcribeBlob(id, blob, progress = () => {}) {
	const rate = 16000;
	const context = new OfflineAudioContext(1, 1, rate);
	let audio;
	try {
		audio = await context.decodeAudioData(await blob.arrayBuffer());
	} catch {
		throw new Error("Este vídeo não tem áudio legível.");
	}
	const samples = audio.getChannelData(0);
	const size = rate * 60;
	const total = Math.ceil(samples.length / size);

	for (let part = 0; part < total; part++) {
		progress(`Transcrevendo ${part + 1} de ${total}…`);
		const response = await fetch(`/api/videos/${id}/transcript?offset=${part * 60}${part === total - 1 ? "&final=1" : ""}`, {
			method: "POST",
			headers: { "Content-Type": "audio/wav" },
			body: wav(samples.subarray(part * size, (part + 1) * size), rate),
		});
		if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? "A transcrição falhou");
	}
}

function wav(samples, rate) {
	const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
	const text = (at, value) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
	text(0, "RIFF");
	view.setUint32(4, 36 + samples.length * 2, true);
	text(8, "WAVEfmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, 1, true); // mono
	view.setUint32(24, rate, true);
	view.setUint32(28, rate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	text(36, "data");
	view.setUint32(40, samples.length * 2, true);
	samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
	return view.buffer;
}
