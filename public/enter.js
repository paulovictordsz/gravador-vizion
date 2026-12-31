// Quem já entrou vê o atalho para a biblioteca no lugar de "Entrar".
fetch("/api/me").then((response) => {
	if (!response.ok) return;
	const link = document.getElementById("enter");
	link.textContent = "Biblioteca";
	link.href = "/";
}).catch(() => {});
