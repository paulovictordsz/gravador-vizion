// Escolha do codificador por prova real: codifica alguns quadros de verdade e confere o resultado.
// Ordem: placa de vídeo (Media Foundation), depois OpenH264 e AAC embutidos no app, e WebM só em último caso.
import { registerAacEncoder } from "./vendor/aac.mjs";

globalThis[Symbol.for("@mediabunny/aac-encoder:workerUrl")] = "app://gravador/vendor/aac-worker.js";

const H264 = [
	{ codec: "avc1.640033", hardwareAcceleration: "prefer-hardware", limit: [2560, 1600] },
	{ codec: "avc1.4D0033", hardwareAcceleration: "prefer-hardware", limit: [2560, 1600] },
	{ codec: "avc1.42E033", hardwareAcceleration: "prefer-hardware", limit: [2560, 1600] },
	// Sem placa compatível, o processador faz o trabalho em um tamanho que ele aguenta.
	{ codec: "avc1.42E033", hardwareAcceleration: "prefer-software", limit: [1920, 1200] },
	{ codec: "avc1.42E033", hardwareAcceleration: "no-preference", limit: [1920, 1200] },
];
const WEBM = [{ codec: "vp8", hardwareAcceleration: "prefer-software", limit: [1920, 1200] }];

/** Reduz sem deformar, sempre em números pares (exigência do H.264). */
export function fit(width, height, [long, short]) {
	const landscape = width >= height;
	const scale = Math.min(1, (landscape ? long : short) / width, (landscape ? short : long) / height);
	const even = (value) => Math.max(2, Math.round((value * scale) / 2) * 2);
	return { width: even(width), height: even(height) };
}

export function videoConfig({ codec, hardwareAcceleration }, { width, height }) {
	return {
		codec, hardwareAcceleration, width, height, framerate: 30, latencyMode: "realtime",
		bitrate: width * height > 2_400_000 ? 8_000_000 : 5_000_000, bitrateMode: "variable",
		...(codec.startsWith("avc1") ? { avc: { format: "avc" } } : {}),
	};
}

export const limitTime = (promise, ms) => Promise.race([promise, new Promise((_, reject) => setTimeout(reject, ms, new Error("tempo esgotado")))]);

async function tryVideo(option, size) {
	const config = videoConfig(option, size);
	const chunks = [];
	let description, decoded = 0, failure = null;
	const encoder = new VideoEncoder({
		output: (chunk, meta) => { chunks.push(chunk); description ??= meta?.decoderConfig; },
		error: (error) => { failure = error; },
	});
	const decoder = new VideoDecoder({ output: (frame) => { decoded++; frame.close(); }, error: (error) => { failure = error; } });
	try {
		if (!(await VideoEncoder.isConfigSupported(config)).supported) return false;
		encoder.configure(config);
		const canvas = new OffscreenCanvas(size.width, size.height);
		const context = canvas.getContext("2d");
		for (let i = 0; i < 6; i++) {
			context.fillStyle = `hsl(${i * 50}, 80%, 50%)`;
			context.fillRect(i * 40, 0, size.width / 2, size.height);
			const frame = new VideoFrame(canvas, { timestamp: i * 33_333, duration: 33_333 });
			encoder.encode(frame, { keyFrame: i === 0 });
			frame.close();
		}
		await limitTime(encoder.flush(), 4000);
		if (failure || !chunks.length || chunks[0].type !== "key" || !description) return false;
		if (option.codec.startsWith("avc1") && !description.description) return false;
		decoder.configure({ ...description, hardwareAcceleration: "prefer-software" });
		chunks.forEach((chunk) => decoder.decode(chunk));
		await limitTime(decoder.flush(), 4000);
		return !failure && decoded > 0;
	} catch {
		return false;
	} finally {
		for (const codec of [encoder, decoder]) if (codec.state !== "closed") codec.close();
	}
}

const tested = new Map();
/** Opções que já falharam no meio de uma gravação não são usadas de novo nesta abertura. */
export const banned = new Set();
const keyOf = (option) => `${option.codec}|${option.hardwareAcceleration}`;

export async function pickVideo(width, height, force = null) {
	for (const option of [...H264, ...WEBM]) {
		if (banned.has(keyOf(option)) || (force && !keyOf(option).includes(force))) continue;
		const size = fit(width, height, option.limit);
		const key = `${keyOf(option)}|${size.width}x${size.height}`;
		if (!tested.has(key)) tested.set(key, await tryVideo(option, size));
		if (tested.get(key)) return { ...option, ...size, key: keyOf(option), mime: option.codec === "vp8" ? "video/webm" : "video/mp4" };
	}
	return null;
}

let aac;
/** AAC do Windows se funcionar de verdade; senão, o que vem dentro do app. */
export function prepareAac(channels, force = null) {
	return (aac ??= (async () => {
		let bytes = 0, failure = null;
		const config = { codec: "mp4a.40.2", sampleRate: 48_000, numberOfChannels: channels, bitrate: 128_000 };
		try {
			if (force === "embutido" || !(await AudioEncoder.isConfigSupported(config)).supported) throw new Error("sem AAC do sistema");
			const encoder = new AudioEncoder({ output: (chunk) => { bytes += chunk.byteLength; }, error: (error) => { failure = error; } });
			encoder.configure(config);
			const data = new Float32Array(4800 * channels).map((_, i) => Math.sin(i / 20) / 4);
			for (let i = 0; i < 5; i++) {
				const sample = new AudioData({ format: "f32", sampleRate: 48_000, numberOfFrames: 4800, numberOfChannels: channels, timestamp: i * 100_000, data });
				encoder.encode(sample);
				sample.close();
			}
			await limitTime(encoder.flush(), 4000);
			encoder.close();
			if (failure || !bytes) throw failure ?? new Error("AAC vazio");
			return "sistema";
		} catch {
			registerAacEncoder();
			return "embutido";
		}
	})());
}
