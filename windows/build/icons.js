// Desenha os ícones a partir da marca, em cada tamanho. Uso: electron build/icons.js
const { app, BrowserWindow } = require("electron");
const { writeFileSync } = require("node:fs");
const path = require("node:path");
app.dock?.hide();
const logo = (recording) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="44 44 424 424"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#23291f"/><stop offset="1" stop-color="#090a08"/></linearGradient></defs>
<rect x="46" y="46" width="420" height="420" rx="100" fill="url(#g)"/>${recording
	? '<circle cx="256" cy="256" r="150" fill="#ff6b5e"/>'
	: '<circle cx="256" cy="256" r="150" fill="none" stroke="#d6ff91" stroke-width="30"/><path d="M168 194h41l47 122 47-122h41l-56 136h-64z" fill="#d6ff91"/>'}</svg>`;

/** ICO: tamanhos pequenos em BMP (aceito em todo lugar) e 256 em PNG. */
function ico(images) {
	const parts = images.map(({ size, png, bgra }) => {
		if (size >= 256) return { size, data: png };
		const head = Buffer.alloc(40), row = size * 4, mask = Math.ceil(size / 32) * 4 * size;
		head.writeUInt32LE(40, 0); head.writeInt32LE(size, 4); head.writeInt32LE(size * 2, 8);
		head.writeUInt16LE(1, 12); head.writeUInt16LE(32, 14); head.writeUInt32LE(row * size + mask, 20);
		const rows = Array.from({ length: size }, (_, y) => bgra.subarray((size - 1 - y) * row, (size - y) * row));
		return { size, data: Buffer.concat([head, ...rows, Buffer.alloc(mask)]) };
	});
	const head = Buffer.alloc(6 + 16 * parts.length);
	head.writeUInt16LE(1, 2); head.writeUInt16LE(parts.length, 4);
	let at = head.length;
	parts.forEach(({ size, data }, i) => {
		const o = 6 + i * 16;
		head[o] = head[o + 1] = size % 256;
		head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(data.length, o + 8); head.writeUInt32LE(at, o + 12);
		at += data.length;
	});
	return Buffer.concat([head, ...parts.map((part) => part.data)]);
}

app.whenReady().then(async () => {
	const win = new BrowserWindow({ show: false });
	await win.loadURL("data:text/html,<p>");
	const draw = (svg, size) => win.webContents.executeJavaScript(`(async()=>{const i=new Image();i.src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}";await i.decode();
		const c=document.createElement("canvas");c.width=c.height=${size};const g=c.getContext("2d");g.drawImage(i,0,0,${size},${size});
		return [c.toDataURL("image/png").split(",")[1],btoa(Array.from(g.getImageData(0,0,${size},${size}).data,(v)=>String.fromCharCode(v)).join(""))]})()`)
		.then(([png, rgba]) => {
			const bgra = Buffer.from(rgba, "base64");
			for (let i = 0; i < bgra.length; i += 4) [bgra[i], bgra[i + 2]] = [bgra[i + 2], bgra[i]];
			return { size, png: Buffer.from(png, "base64"), bgra };
		});
	const ui = path.join(__dirname, "../app/ui");
	for (const size of [16, 20, 24, 32, 48]) {
		writeFileSync(`${ui}/tray-${size}.png`, (await draw(logo(false), size)).png);
		writeFileSync(`${ui}/tray-rec-${size}.png`, (await draw(logo(true), size)).png);
	}
	writeFileSync(`${ui}/icon.png`, (await draw(logo(false), 256)).png);
	const images = [];
	for (const size of [16, 20, 24, 32, 40, 48, 64, 128, 256]) images.push(await draw(logo(false), size));
	writeFileSync(path.join(__dirname, "icon.ico"), ico(images));
	app.quit();
});
