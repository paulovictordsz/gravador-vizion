// Banco do app: um Durable Object com SQLite (não usa a cota de bancos D1 da conta).
const SCHEMA = [
	`CREATE TABLE IF NOT EXISTS folders (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL)`,
	`CREATE TABLE IF NOT EXISTS videos (
		id TEXT PRIMARY KEY,
		file_id TEXT,
		title TEXT NOT NULL,
		mime_type TEXT NOT NULL,
		size INTEGER NOT NULL DEFAULT 0,
		duration REAL NOT NULL DEFAULT 0,
		status TEXT NOT NULL DEFAULT 'ready',
		folder_id TEXT,
		thumb INTEGER NOT NULL DEFAULT 0,
		transcript TEXT,
		progress INTEGER NOT NULL DEFAULT 0,
		created_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, status TEXT NOT NULL, created_at TEXT NOT NULL)`,
	`CREATE TABLE IF NOT EXISTS views (
		video_id TEXT NOT NULL, viewer TEXT NOT NULL, created_at TEXT NOT NULL,
		PRIMARY KEY (video_id, viewer)
	)`,
	// Apps conectados. Só o resumo do token, e aqui porque o KV pode levar um minuto para mostrar um token novo.
	`CREATE TABLE IF NOT EXISTS devices (hash TEXT PRIMARY KEY, email TEXT NOT NULL, created_at TEXT NOT NULL)`,
	`CREATE INDEX IF NOT EXISTS devices_email ON devices (email)`,
	// Quanto cada pessoa usou hoje, para o teto diário.
	`CREATE TABLE IF NOT EXISTS usage (
		day TEXT NOT NULL, who TEXT NOT NULL, kind TEXT NOT NULL, total INTEGER NOT NULL,
		PRIMARY KEY (day, who, kind)
	)`,
];

export class Store {
	constructor(state) {
		this.storage = state.storage;
		for (const statement of SCHEMA) this.storage.sql.exec(statement);
		// Colunas criadas depois da primeira publicação. Sem `owner`, o registro é do dono.
		for (const [table, column, type] of [
			["videos", "progress", "INTEGER NOT NULL DEFAULT 0"],
			["videos", "owner", "TEXT"],
			["folders", "owner", "TEXT"],
			// Em qual Drive o arquivo está: vazio é o do dono do app.
			["videos", "drive", "TEXT"],
			// Credenciais de cada pessoa, sempre criptografadas.
			["users", "refresh", "TEXT"],
			["users", "access", "TEXT"],
			["users", "access_until", "INTEGER NOT NULL DEFAULT 0"],
			["users", "ai_key", "TEXT"],
			["users", "ai_hint", "TEXT"],
			// Total pronto, para a biblioteca não recontar as visitas a cada abertura.
			["videos", "view_count", "INTEGER NOT NULL DEFAULT 0"],
		]) {
			const columns = this.storage.sql.exec(`SELECT name FROM pragma_table_info('${table}')`).toArray();
			if (columns.some((c) => c.name === column)) continue;
			this.storage.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
			if (column === "view_count")
				this.storage.sql.exec("UPDATE videos SET view_count = (SELECT COUNT(*) FROM views WHERE video_id = videos.id)");
		}
		// Sem índices, cada consulta leria a tabela inteira e gastaria a cota diária.
		this.storage.sql.exec("CREATE INDEX IF NOT EXISTS videos_owner ON videos (owner, created_at)");
		this.storage.sql.exec("CREATE INDEX IF NOT EXISTS videos_file ON videos (file_id)");
	}

	// Recebe uma lista de comandos e executa todos na mesma transação.
	async fetch(request) {
		const statements = await request.json();
		const results = this.storage.transactionSync(() =>
			statements.map(([sql, args]) => this.storage.sql.exec(sql, ...args).toArray()),
		);
		return Response.json(results);
	}
}

export function database(namespace) {
	const run = async (statements) => {
		const stub = namespace.get(namespace.idFromName("principal"));
		const response = await stub.fetch("https://store/", { method: "POST", body: JSON.stringify(statements) });
		if (!response.ok) throw new Error("Falha no banco");
		return response.json();
	};
	const statement = (sql, args = []) => ({
		sql,
		args,
		bind: (...values) => statement(sql, values),
		run: async () => void (await run([[sql, args]])),
		first: async () => (await run([[sql, args]]))[0][0] ?? null,
		all: async () => ({ results: (await run([[sql, args]]))[0] }),
	});
	return {
		prepare: (sql) => statement(sql),
		batch: async (list) => (await run(list.map((s) => [s.sql, s.args]))).map((results) => ({ results })),
	};
}
