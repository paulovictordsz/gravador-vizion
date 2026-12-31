// Ajustes no arquivo gravado, sem recodificar: duração, corte de sobra e reorganização do MP4.
const fs = require("node:fs");

let library;
const load = () => (library ??= require("../vendor/mediabunny.node.cjs"));

/**
 * Se o app caiu no meio de uma escrita, o fim do MP4 pode ter um bloco incompleto.
 * Corta depois do último par moof+mdat inteiro.
 */
async function trim(file) {
	const handle = await fs.promises.open(file, "r+");
	try {
		const { size } = await handle.stat();
		const head = Buffer.alloc(16);
		let at = 0, good = 0;
		while (at + 8 <= size) {
			await handle.read(head, 0, 16, at);
			let length = head.readUInt32BE(0);
			const type = head.toString("latin1", 4, 8);
			if (length === 1) length = Number(head.readBigUInt64BE(8));
			if (length < 8 || at + length > size) break;
			at += length;
			if (type !== "moof") good = at;
		}
		if (good > 0 && good < size) await handle.truncate(good);
	} finally {
		await handle.close();
	}
}

async function open(file) {
	const { Input, FilePathSource, ALL_FORMATS } = load();
	return new Input({ source: new FilePathSource(file), formats: ALL_FORMATS });
}

async function duration(file) {
	const input = await open(file);
	try { return await input.computeDuration(); } finally { input.dispose(); }
}

/** MP4 comum com o índice no começo: abre rápido e avança bem em qualquer navegador. */
async function optimize(source, target) {
	const { Output, FilePathTarget, Mp4OutputFormat, Conversion } = load();
	await trim(source);
	const length = await duration(source);
	const input = await open(source);
	try {
		const output = new Output({ format: new Mp4OutputFormat({ fastStart: "reserve" }), target: new FilePathTarget(target) });
		const conversion = await Conversion.init({ input, output, showWarnings: false });
		if (!conversion.isValid || conversion.discardedTracks.length) throw new Error("O vídeo não pôde ser reorganizado.");
		await conversion.execute();
	} finally {
		input.dispose();
	}
	// Só troca o que está no Drive se o resultado estiver inteiro.
	const result = await duration(target);
	if (Math.abs(result - length) > 0.5) throw new Error("O vídeo reorganizado ficou incompleto.");
	return result;
}

module.exports = { trim, duration, optimize };
