// Lê o som já misturado e entrega blocos de 20 ms com o relógio do áudio.
class Tap extends AudioWorkletProcessor {
	constructor({ processorOptions: { channels } }) {
		super();
		this.channels = channels;
		this.size = 960;
		this.reset();
	}

	reset() {
		this.block = new Float32Array(this.size * this.channels);
		this.filled = 0;
	}

	process([input]) {
		for (let i = 0; i < 128; i++) {
			for (let c = 0; c < this.channels; c++)
				this.block[this.filled * this.channels + c] = (input[c] ?? input[0])?.[i] ?? 0;
			if (++this.filled < this.size) continue;
			this.port.postMessage({ block: this.block, end: (currentFrame + i + 1) / sampleRate }, [this.block.buffer]);
			this.reset();
		}
		return true;
	}
}
registerProcessor("tap", Tap);
