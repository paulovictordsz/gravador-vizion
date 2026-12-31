// Ícones em traço, desenhados aqui para não depender de fontes ou de rede.
const ICONS = {
	videos: '<rect x="3" y="5" width="13" height="14" rx="3"/><path d="m16 10 5-3v10l-5-3"/>',
	gear: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.600"/><circle cx="8" cy="17" r="2.600"/>',
	users: '<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.700 6 6M16 4.700a3.500 3.500 0 010 6.600M17 14.300c2.3.8 4 3 4 5.700"/>',
	folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
	laptop: '<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M2 19h20"/>',
	plus: '<path d="M12 5v14M5 12h14"/>',
	search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
	dots: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
	link: '<path d="M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5"/>',
	edit: '<path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/>',
	trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
	eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.500 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
	play: '<path d="M8 5v14l11-7z" fill="currentColor"/>',
	record: '<circle cx="12" cy="12" r="6" fill="currentColor"/>',
	download: '<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>',
	text: '<path d="M4 6h16M4 12h16M4 18h10"/>',
	check: '<path d="m5 12.500 4.500 4.500L19 7.500"/>',
	back: '<path d="m15 5-7 7 7 7"/>',
};

function icon(name) {
	const holder = document.createElement("template");
	holder.innerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
	return holder.content.firstChild;
}

// <span data-icon="nome"></span> no HTML vira o desenho.
for (const node of document.querySelectorAll("[data-icon]")) node.replaceWith(icon(node.dataset.icon));
