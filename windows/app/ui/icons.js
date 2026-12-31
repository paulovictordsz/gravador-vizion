// Ícones em traço, os mesmos do site quando existem lá.
const ICONS = {
	gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.100 2.100M16.300 16.300l2.100 2.100M18.400 5.600l-2.100 2.100M7.700 16.300l-2.100 2.100"/>',
	close: '<path d="M6 6l12 12M18 6 6 18"/>',
	back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
	screen: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
	window: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M6.500 6.500h.01M9 6.500h.01"/>',
	mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
	micOff: '<path d="M9 9v2a3 3 0 0 0 4.800 2.400M15 11V6a3 3 0 0 0-5.700-1.300M5 11a7 7 0 0 0 11 5.700M19 11a7 7 0 0 1-.6 2.800M12 18v3M4 3l16 18"/>',
	camera: '<rect x="3" y="6" width="13" height="12" rx="3"/><path d="m16 10 5-3v10l-5-3"/>',
	cameraOff: '<path d="M8 6h5a3 3 0 0 1 3 3v1l5-3v10l-3-1.800M16 16a3 3 0 0 1-3 2H6a3 3 0 0 1-3-3V9a3 3 0 0 1 1.500-2.600M4 3l16 18"/>',
	sound: '<path d="M4 10v4h4l5 4V6L8 10zM16.500 9a4 4 0 0 1 0 6M19 6.500a8 8 0 0 1 0 11"/>',
	soundOff: '<path d="M4 10v4h4l5 4V6L8 10zM17 10l4 4M21 10l-4 4"/>',
	pause: '<path d="M9 6v12M15 6v12" stroke-width="3"/>',
	play: '<path d="M8 5v14l11-7z" fill="currentColor"/>',
	restart: '<path d="M4 5v5h5M4.600 10A8 8 0 1 1 4 14"/>',
	trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
	link: '<path d="M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.700-5.700l-1.500 1.500M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.700 5.700l1.500-1.500"/>',
	check: '<path d="m5 12.500 4.500 4.500L19 7.500"/>',
	update: '<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>',
	library: '<rect x="3" y="4" width="8" height="7" rx="2"/><rect x="13" y="4" width="8" height="7" rx="2"/><rect x="3" y="13" width="8" height="7" rx="2"/><rect x="13" y="13" width="8" height="7" rx="2"/>',
};
function icon(name) {
	const holder = document.createElement("template");
	holder.innerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
	return holder.content.firstChild;
}
const setIcon = (node, name) => { if (node.dataset.now !== name) { node.replaceChildren(icon(name)); node.dataset.now = name; } };
for (const node of document.querySelectorAll("[data-icon]")) node.replaceWith(icon(node.dataset.icon));
const $ = (id) => document.getElementById(id);
