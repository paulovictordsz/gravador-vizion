// Endereço gravador://connect?token=..., que o site abre no botão "Conectar app".
const TOKEN = /^[\w-]{40,128}$/;

/** Procura o endereço nos argumentos do processo e devolve só o token, se for válido. */
function tokenFrom(args) {
	for (const arg of args) {
		if (typeof arg !== "string" || arg.length > 512 || !/^gravador:\/\//i.test(arg)) continue;
		try {
			const url = new URL(arg);
			if (url.hostname.toLowerCase() !== "connect" || !["", "/"].includes(url.pathname)) continue;
			const token = url.searchParams.get("token") ?? "";
			if (TOKEN.test(token)) return token;
		} catch {}
	}
	return null;
}

module.exports = { tokenFrom, TOKEN };
