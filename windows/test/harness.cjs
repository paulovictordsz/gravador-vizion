// Carregado pelo app só em desenvolvimento (GRAVADOR_TESTE): troca tela, navegador, área de transferência
// e instalador por versões de mentira, e executa os comandos do e2e. Nada disto vai no pacote.
const { app, BrowserWindow, nativeImage, screen } = require("electron");
const { writeFileSync } = require("node:fs");
const options = JSON.parse(process.env.GRAVADOR_OPCOES);

app.dock?.hide();
app.setActivationPolicy?.("accessory");
app.setPath("userData", options.data);
for (const [name, value] of [["use-fake-device-for-media-stream"], ["use-mock-keychain"], ["autoplay-policy", "no-user-gesture-required"]])
	app.commandLine.appendSwitch(name, value);

app.on("web-contents-created", (_event, contents) => contents.on("console-message", (event) => {
	if (event.level !== "info" && event.level !== "debug") process.stderr.write(`[tela] ${event.message} (${event.sourceId.slice(0, 80)}:${event.lineNumber})\n`);
}));

const seen = { opened: [], copied: [], installed: [], audio: [] };

// Uma "área de trabalho": relógio em movimento e, a cada segundo, um clarão junto com um bipe (mede o sincronismo).
const desktop = (title, color) => `data:text/html;charset=utf-8,${encodeURIComponent(`<title>${title}</title><body style="margin:0;background:${color};font:700 60px Arial;color:#fff"><div id=f style="position:fixed;inset:0 0 50% 0;background:#000"></div><div style="position:fixed;top:55%;left:40px" id=t></div><div id=b style="position:fixed;top:80%;width:90px;height:90px;background:#d6ff91"></div>
<script>const a=new AudioContext(),m=a.createGain();m.connect(a.destination);let last=-1;
setInterval(()=>{const n=performance.now(),s=Math.floor(n/1000);t.textContent="${title} "+(n/1000).toFixed(2);b.style.left=(n/8%900)+"px";f.style.background=n%1000<120?"#fff":"#000";
if(s!==last){last=s;const o=a.createOscillator();o.frequency.value=1000;o.connect(m);o.start();o.stop(a.currentTime+.12)}},8)</script>`)}`;

module.exports = (system) => {
	const windows = {}, sizes = { "screen:1:0": [1280, 800], "window:10:0": [1000, 640], "window:11:0": [701, 903] };
	const names = { "screen:1:0": "Screen 1", "window:10:0": "Planilha de vendas.xlsx - Excel", "window:11:0": "Proposta comercial com um nome bem comprido para não caber na linha - Google Chrome" };
	const make = async (id) => {
		const [width, height] = sizes[id];
		const win = new BrowserWindow({ show: false, frame: false, width, height, enableLargerThanScreen: true, webPreferences: { backgroundThrottling: false } });
		windows[id] = win;
		await win.loadURL(desktop(names[id].slice(0, 12), { "screen:1:0": "#1d3a5f", "window:10:0": "#14532d", "window:11:0": "#7c2d12" }[id]));
		win.webContents.setAudioMuted(process.env.GRAVADOR_SOM !== "1"); // nunca toca bipes sem pedido
		aside(win);
		win.showInactive();
		aside(win);
	};
	// Longe da área visível, para não atrapalhar quem está usando o computador.
	const aside = (win) => { const [w, h] = win.getSize(); win.setBounds({ x: -w - 3000, y: 200, width: w, height: h }); };
	app.whenReady().then(async () => { for (const id of Object.keys(sizes)) await make(id); });

	Object.assign(system, {
		base: options.base, loopback: true, shortcuts: false,
		open: (url) => seen.opened.push(url),
		copy: (text) => seen.copied.push(text),
		install: (file) => seen.installed.push(file),
		show: (win) => { aside(win); win.showInactive(); aside(win); },
		sources: async () => options.empty ? [] : Promise.all(Object.keys(windows).map(async (id) => ({
			id, name: names[id], display_id: id.startsWith("screen") ? String(screen.getPrimaryDisplay().id) : "",
			thumbnail: (await picture(windows[id])).resize({ width: 320 }), appIcon: nativeImage.createEmpty(),
		}))),
		capture: async (source, audio) => {
			seen.audio.push(audio);
			const frame = windows[source.id].webContents.mainFrame;
			return { video: frame, ...(audio ? { audio: frame } : {}) };
		},
	});

	const page = (name) => BrowserWindow.getAllWindows().find((win) => win.page === name);
	const picture = async (win) => { // logo depois de abrir, a janela ainda pode não ter imagem
		for (let attempt = 0; ; attempt++) {
			const image = await win.webContents.capturePage().catch(() => null);
			if (image && !image.isEmpty()) return image;
			if (attempt > 20) throw new Error("sem imagem da janela");
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
	};
	const actions = {
		seen: () => seen,
		visible: () => BrowserWindow.getAllWindows().filter((win) => win.page && win.isVisible()).map((win) => win.page),
		run: ([name, code]) => page(name).webContents.executeJavaScript(code, true),
		shot: async ([name, file]) => {
			const image = await picture(page(name));
			writeFileSync(file, image.toPNG());
			return image.getSize();
		},
		size: ([name, width, height]) => page(name).setBounds({ ...page(name).getBounds(), width, height }),
		bounds: ([name]) => page(name).getBounds(),
		resizeSource: ([id, width, height]) => { windows[id].setSize(width, height); },
		closeSource: ([id]) => windows[id].destroy(),
		crash: ([name]) => page(name).webContents.forcefullyCrashRenderer(),
		wait: ([ms]) => new Promise((resolve) => setTimeout(resolve, ms)),
		quit: () => { setTimeout(() => app.quit(), 20); },
	};
	process.on("message", async ({ id, action, args }) => {
		try { process.send({ id, value: await actions[action](args) }); } catch (error) { process.send({ id, error: String(error) }); }
	});
	process.on("disconnect", () => app.exit(0));
};
