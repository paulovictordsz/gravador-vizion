// Janelas do app. Todas são locais, isoladas e sem acesso ao Node.
const { BrowserWindow, protocol, net, screen, session } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ORIGIN = "app://gravador";
const UI = path.join(__dirname, "..", "ui");
const VENDOR = path.join(__dirname, "..", "vendor");
const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; "
	+ "img-src 'self' data:; media-src 'self' mediastream: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'";

protocol.registerSchemesAsPrivileged([
	{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
]);

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };

/** Serve só os arquivos das pastas ui e vendor. */
function serve() {
	protocol.handle("app", async (request) => {
		const { host, pathname } = new URL(request.url);
		const match = pathname.match(/^\/(vendor\/)?([\w-]+(\.[\w-]+)?\.[a-z]+)$/);
		const type = match && TYPES[path.extname(match[2])];
		if (host !== "gravador" || !type) return new Response("", { status: 404 });
		const file = path.join(match[1] ? VENDOR : UI, match[2]);
		try {
			const body = await (await net.fetch(pathToFileURL(file).href)).arrayBuffer();
			return new Response(body, { headers: { "Content-Type": type, "Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff" } });
		} catch {
			return new Response("", { status: 404 });
		}
	});
	// Câmera, microfone e tela só para as telas do próprio app.
	const own = (url) => typeof url === "string" && (url === ORIGIN || url.startsWith(`${ORIGIN}/`));
	const kinds = ["media", "display-capture", "speaker-selection"];
	session.defaultSession.setPermissionCheckHandler((contents, permission, origin) =>
		kinds.includes(permission) && (own(origin) || own(contents?.getURL())));
	session.defaultSession.setPermissionRequestHandler((contents, permission, done) =>
		done(kinds.includes(permission) && own(contents.getURL())));
}

/** Nenhuma tela navega, abre janela ou carrega conteúdo de fora. */
function lock(contents) {
	contents.on("will-navigate", (event) => event.preventDefault());
	contents.on("will-redirect", (event) => event.preventDefault());
	contents.on("will-attach-webview", (event) => event.preventDefault());
	contents.setWindowOpenHandler(() => ({ action: "deny" }));
}

function create(page, options) {
	const win = new BrowserWindow({
		show: false, frame: false, resizable: false, maximizable: false, fullscreenable: false,
		title: "Gravador", backgroundColor: "#0b0c09", icon: path.join(UI, "icon.png"),
		...options,
		webPreferences: {
			preload: path.join(__dirname, "..", "preload.js"),
			contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
			webviewTag: false, spellcheck: false, devTools: false, backgroundThrottling: false,
			autoplayPolicy: "no-user-gesture-required",
		},
	});
	win.page = page;
	win.setMenu?.(null);
	win.loaded = win.loadURL(`${ORIGIN}/${page}.html`);
	return win;
}

// Acima de tudo, inclusive de janelas em tela cheia, sem roubar o foco.
const floating = { alwaysOnTop: true, skipTaskbar: true, focusable: true, minimizable: false };

function float(win) {
	win.setAlwaysOnTop(true, "screen-saver");
	win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
}

/** Encaixa a janela na área útil do monitor, em qualquer escala. */
function place(win, display, { width, height, x = 0.5, y = 0.5, margin = 24 }) {
	const area = display.workArea;
	const w = Math.min(width, area.width - 16), h = Math.min(height, area.height - 16);
	const spanX = Math.max(0, area.width - w - margin * 2), spanY = Math.max(0, area.height - h - margin * 2);
	win.setBounds({
		x: Math.round(area.x + Math.min(margin, (area.width - w) / 2) + spanX * x),
		y: Math.round(area.y + Math.min(margin, (area.height - h) / 2) + spanY * y),
		width: w, height: h,
	});
}

const cursorDisplay = () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

module.exports = { ORIGIN, serve, lock, create, float, floating, place, cursorDisplay };
