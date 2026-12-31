// Ponte mínima entre as telas e o processo principal. Cada tela só enxerga os próprios canais;
// o processo principal confere de novo quem está chamando.
const { contextBridge, ipcRenderer } = require("electron");

const CHANNELS = {
	launcher: {
		invoke: ["launcher:state", "launcher:sources", "launcher:set", "launcher:record", "launcher:connect", "launcher:accept",
			"launcher:disconnect", "launcher:library", "launcher:update", "launcher:retry", "launcher:drop", "launcher:privacy",
			"launcher:close", "launcher:autostart", "launcher:notice"],
		on: ["state", "show"],
	},
	recorder: { invoke: ["recorder:chunk", "recorder:audio", "recorder:thumb"], on: [], send: ["recorder:event"] },
	bubble: { invoke: ["bubble:resize"], on: ["camera"], send: ["bubble:drag", "bubble:status"] },
	controls: { invoke: ["controls:action"], on: ["tick"] },
	countdown: { invoke: [], on: ["number"] },
	card: { invoke: ["card:copy", "card:open", "card:close", "card:retry"], on: ["card"], send: ["card:hover"] },
};

const page = location.protocol === "app:" ? location.pathname.slice(1).replace(/\.html$/, "") : "";
const allowed = CHANNELS[page];
if (allowed) {
	contextBridge.exposeInMainWorld("gravador", {
		invoke: (channel, payload) => allowed.invoke.includes(channel)
			? ipcRenderer.invoke(channel, payload) : Promise.reject(new Error("Canal não permitido")),
		send: (channel, payload) => { if (allowed.send?.includes(channel)) ipcRenderer.send(channel, payload); },
		on: (channel, listener) => { if (allowed.on.includes(channel)) ipcRenderer.on(channel, (_event, data) => listener(data)); },
	});
}
