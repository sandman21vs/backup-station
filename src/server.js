// Backup Station: web server, sign-in, scheduler and job queue. Node's built-in modules only.
const crypto = require('crypto');
const fsp = require('fs/promises');
const http = require('http');
const path = require('path');
const engine = require('./engine');
const {lastSlot, nextSlot} = require('./schedule');
const validate = require('./validate');

const PORT = Number(process.env.PORT || 3000);
const DATA = process.env.DATA_DIR || '/data';
const REPOS = process.env.REPOS_DIR || '/repos';
const STATE = path.join(DATA, 'state.json');
const PUBLIC = path.join(__dirname, '..', 'public');
const HOUR = 3600000;

let state = {servers: [], plans: [], login: null};
let saving = Promise.resolve();
const save = () =>
	(saving = saving.catch(() => {}).then(async () => {
		await fsp.writeFile(`${STATE}.new`, JSON.stringify(state, null, '\t'), {mode: 0o600});
		await fsp.rename(`${STATE}.new`, STATE);
	}));

// --- Jobs ----------------------------------------------------------------------------------------

const queue = [];
let job = null;

function enqueue(plan) {
	if (job?.planId === plan.id || queue.includes(plan.id)) return;
	queue.push(plan.id);
	work();
}

async function work() {
	if (job || !queue.length) return;
	const id = queue.shift();
	const plan = state.plans.find((p) => p.id === id);
	if (!plan) return work();
	job = {planId: plan.id, started: Date.now(), phase: 'Starting', progress: null, child: null, cancelled: false};
	plan.lastAttempt = job.started;
	plan.retryAt = null;
	await save();
	const entry = {start: job.started, status: 'ok'};
	try {
		Object.assign(entry, await engine.backup(plan, state, job));
		if (entry.unread) entry.status = 'partial';
		plan.lastGood = Date.now();
		plan.tries = 0;
	} catch (error) {
		if (!(error instanceof engine.Problem)) console.error(error);
		entry.status = job.cancelled ? 'stopped' : 'failed';
		entry.error = error instanceof engine.Problem ? error.message : 'Unexpected error. See the app log.';
		plan.tries = (plan.tries ?? 0) + 1;
		// A server may just be off: try again later, but not for ever
		if (!job.cancelled && plan.tries <= 3) plan.retryAt = Date.now() + HOUR;
		if (plan.tries > 3 || job.cancelled) plan.tries = 0;
	}
	entry.end = Date.now();
	console.log(`${plan.id}: ${entry.status}${entry.error ? ` (${entry.error})` : ''}`);
	plan.runs = [entry, ...(plan.runs ?? [])].slice(0, 30);
	plan.bytes = await engine.usage(plan).catch(() => null);
	job = null;
	await save();
	work();
}

function tick(now = Date.now()) {
	for (const plan of state.plans) {
		const missed = lastSlot(plan.schedule, now) > Math.max(plan.lastAttempt ?? 0, plan.createdAt);
		if (missed || (plan.retryAt && now >= plan.retryAt)) enqueue(plan);
	}
}

// --- Sign-in -------------------------------------------------------------------------------------

const sessions = new Map();
const hash = (password, salt) => crypto.scryptSync(password, salt, 32);
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);
const digest = (value) => crypto.createHash('sha256').update(value).digest();

function signedIn(request) {
	const token = /(?:^|;\s*)session=([a-f0-9]{64})/.exec(request.headers.cookie ?? '')?.[1];
	const expires = token && sessions.get(token);
	return Boolean(expires && expires > Date.now());
}

function passwordRight(password) {
	if (typeof password !== 'string') return false;
	if (process.env.PASSWORD) return same(digest(password), digest(process.env.PASSWORD));
	return Boolean(state.login) && same(hash(password, state.login.salt), Buffer.from(state.login.hash, 'hex'));
}

let blockedUntil = 0;
let failures = 0;
async function login(body, response) {
	if (Date.now() < blockedUntil) throw new HttpError(429, 'Too many tries. Wait a minute.');
	if (!process.env.PASSWORD && !state.login) {
		const salt = crypto.randomBytes(16).toString('hex');
		state.login = {salt, hash: hash(validate.password(body.password), salt).toString('hex')};
		await save();
	} else if (!passwordRight(body.password)) {
		if (++failures % 5 === 0) blockedUntil = Date.now() + 60000;
		throw new HttpError(401, 'Wrong password.');
	}
	failures = 0;
	for (const [token, expires] of sessions) if (expires < Date.now()) sessions.delete(token);
	const token = crypto.randomBytes(32).toString('hex');
	sessions.set(token, Date.now() + 12 * HOUR);
	response.setHeader('set-cookie', `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);
	return {ok: true};
}

// --- API -----------------------------------------------------------------------------------------

class HttpError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}
const missing = () => new HttpError(404, 'Not found.');
const serverOf = (id) => state.servers.find((s) => s.id === id) ?? (() => { throw missing(); })();
const planOf = (id) => state.plans.find((p) => p.id === id) ?? (() => { throw missing(); })();
const newId = () => crypto.randomBytes(6).toString('hex');
const busy = (plan) => {
	if (job?.planId === plan.id || queue.includes(plan.id)) throw new HttpError(409, 'This backup is running. Stop it or wait until it ends.');
};

async function overview() {
	const disk = await fsp.statfs(REPOS);
	return {
		disk: {free: disk.bavail * disk.bsize, total: disk.blocks * disk.bsize},
		key: await engine.publicKey(),
		job: job && {planId: job.planId, started: job.started, phase: job.phase, progress: job.progress},
		queue,
		servers: state.servers.map(({id, name, host, port, user, fingerprint}) => ({id, name, host, port, user, fingerprint})),
		// Passwords never leave with the list, only when asked for one by one
		plans: state.plans.map(({password, ...plan}) => ({...plan, runs: plan.runs?.slice(0, 10) ?? [], next: plan.retryAt ?? nextSlot(plan.schedule)})),
	};
}

const routes = [
	['GET', /^\/api\/state$/, () => overview()],
	['POST', /^\/api\/servers\/scan$/, ({body}) => engine.scan(validate.address(body))],
	['POST', /^\/api\/servers$/, async ({body}) => {
		const server = {id: newId(), ...validate.server(body), fingerprint: `SHA256:${crypto.createHash('sha256').update(Buffer.from(body.hostKey.split(' ')[1], 'base64')).digest('base64').replace(/=+$/, '')}`};
		state.servers.push(server);
		await engine.saveHosts(state);
		await save();
		return {id: server.id};
	}],
	['POST', /^\/api\/servers\/(\w+)\/test$/, ({id}) => engine.test(serverOf(id))],
	['DELETE', /^\/api\/servers\/(\w+)$/, async ({id}) => {
		const server = serverOf(id);
		if (state.plans.some((p) => p.source.serverId === id || p.destination.serverId === id)) throw new HttpError(409, 'A backup uses this server. Remove that backup first.');
		state.servers = state.servers.filter((s) => s !== server);
		await engine.saveHosts(state);
		await save();
		return {ok: true};
	}],
	['POST', /^\/api\/folders$/, async ({body}) => ({folders: await engine.folders(body.serverId ? serverOf(body.serverId) : null, validate.absolute(body.path))})],
	['POST', /^\/api\/plans$/, async ({body}) => {
		const fields = validate.plan(body, state.servers);
		const encrypted = body.encrypted !== false;
		const plan = {id: newId(), ...fields, encrypted, password: encrypted ? validate.password(body.password) : null, createdAt: Date.now(), initialized: false, runs: []};
		state.plans.push(plan);
		await save();
		if (body.runNow) enqueue(plan);
		return {id: plan.id};
	}],
	['PUT', /^\/api\/plans\/(\w+)$/, async ({id, body}) => {
		const plan = planOf(id);
		busy(plan);
		const fields = validate.plan(body, state.servers);
		// The backups live where they were created, so this and the encryption stay as they are
		if (JSON.stringify(fields.destination) !== JSON.stringify(plan.destination)) throw new HttpError(400, 'The place where backups are kept cannot change. Create a new backup instead.');
		if (JSON.stringify(fields.schedule) !== JSON.stringify(plan.schedule)) plan.createdAt = Date.now();
		Object.assign(plan, fields);
		await save();
		return {ok: true};
	}],
	['DELETE', /^\/api\/plans\/(\w+)$/, async ({id, body}) => {
		const plan = planOf(id);
		busy(plan);
		if (body.name !== plan.name) throw new HttpError(400, 'Type the name of the backup to confirm.');
		state.plans = state.plans.filter((p) => p !== plan);
		await save();
		await engine.remove(plan);
		return {ok: true};
	}],
	['POST', /^\/api\/plans\/(\w+)\/run$/, async ({id}) => (enqueue(planOf(id)), {ok: true})],
	['POST', /^\/api\/plans\/(\w+)\/stop$/, async ({id}) => {
		const waiting = queue.indexOf(planOf(id).id);
		if (waiting >= 0) queue.splice(waiting, 1);
		if (job?.planId === id) {
			job.cancelled = true;
			job.child?.kill('SIGTERM');
		}
		return {ok: true};
	}],
	['POST', /^\/api\/plans\/(\w+)\/password$/, async ({id}) => ({password: planOf(id).password})],
	['GET', /^\/api\/plans\/(\w+)\/snapshots$/, async ({id}) => {
		const plan = planOf(id);
		return {snapshots: plan.initialized ? await engine.snapshots(plan, state) : []};
	}],
	['GET', /^\/api\/plans\/(\w+)\/files$/, ({id, query}) => engine.files(planOf(id), state, snapshotOf(query), validate.absolute(query.get('path') ?? '/'))],
];

const snapshotOf = (query) => {
	const id = query.get('snapshot') ?? '';
	if (!/^[a-f0-9]{8,64}$/.test(id)) throw new HttpError(400, 'Backup not valid.');
	return id;
};

function download(response, id, query) {
	const plan = planOf(id);
	const snapshot = snapshotOf(query);
	const target = validate.absolute(query.get('path') ?? '');
	const folder = query.get('folder') === '1';
	const name = (path.posix.basename(target) || plan.name) + (folder ? '.zip' : '');
	const child = engine.download(plan, state, snapshot, target, folder);
	let error = '';
	child.stderr.on('data', (data) => (error = (error + data).slice(-2000)));
	child.on('error', () => response.destroy());
	// Headers wait for the first data, so a failure can still be told in words
	child.stdout.once('readable', () => {
		if (child.stdout.readableLength === 0) return;
		response.writeHead(200, {'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`, 'cache-control': 'no-store'});
		child.stdout.pipe(response, {end: false});
	});
	child.on('close', (code) => {
		if (code === 0) {
			if (!response.headersSent) response.writeHead(200, {'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`});
			return response.end();
		}
		console.error(`download failed: ${error.trim()}`);
		// Cutting the connection makes the browser report a broken download instead of a complete one
		if (response.headersSent) return response.destroy();
		response.writeHead(500, {'content-type': 'text/plain; charset=utf-8'});
		response.end('This could not be downloaded from the backup.');
	});
	response.on('close', () => child.kill('SIGTERM'));
}

async function readBody(request) {
	if (!/^application\/json\b/.test(request.headers['content-type'] ?? '')) throw new HttpError(415, 'Send JSON.');
	let size = 0;
	const chunks = [];
	for await (const chunk of request) {
		size += chunk.length;
		if (size > 65536) throw new HttpError(413, 'Too much data.');
		chunks.push(chunk);
	}
	try {
		const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
		if (body && typeof body === 'object' && !Array.isArray(body)) return body;
	} catch {}
	throw new HttpError(400, 'Not valid JSON.');
}

const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml'};
const FILES = new Map([['/', 'index.html'], ['/app.js', 'app.js'], ['/style.css', 'style.css'], ['/icon.svg', 'icon.svg']]);

async function handle(request, response) {
	const url = new URL(request.url, 'http://app');
	const {pathname, searchParams: query} = url;
	response.setHeader('x-content-type-options', 'nosniff');
	response.setHeader('x-frame-options', 'SAMEORIGIN');
	response.setHeader('referrer-policy', 'no-referrer');
	response.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'");
	const json = (status, value) => {
		response.writeHead(status, {'content-type': 'application/json', 'cache-control': 'no-store'});
		response.end(JSON.stringify(value));
	};
	try {
		if (pathname === '/healthz') return json(200, {ok: true});
		if (request.method === 'GET' && FILES.has(pathname)) {
			const file = FILES.get(pathname);
			response.writeHead(200, {'content-type': `${TYPES[path.extname(file)]}; charset=utf-8`, 'cache-control': 'no-cache'});
			return response.end(await fsp.readFile(path.join(PUBLIC, file)));
		}
		if (pathname === '/api/session' && request.method === 'GET') return json(200, {signedIn: signedIn(request), firstRun: !process.env.PASSWORD && !state.login});
		const body = request.method === 'GET' ? null : await readBody(request);
		if (pathname === '/api/login' && request.method === 'POST') return json(200, await login(body, response));
		if (!signedIn(request)) throw new HttpError(401, 'Sign in first.');
		const file = /^\/api\/plans\/(\w+)\/download$/.exec(pathname);
		if (file && request.method === 'GET') return download(response, file[1], query);
		for (const [method, pattern, action] of routes) {
			const match = method === request.method && pattern.exec(pathname);
			if (match) return json(200, await action({id: match[1], body, query}));
		}
		throw missing();
	} catch (error) {
		const status = error.status ?? (error instanceof validate.Invalid ? 400 : error instanceof engine.Problem ? 422 : 500);
		if (status === 500) console.error(error);
		if (response.headersSent) return response.destroy();
		json(status, {error: status === 500 ? 'Unexpected error. See the app log.' : error.message});
	}
}

async function start() {
	try {
		state = {...state, ...JSON.parse(await fsp.readFile(STATE, 'utf8'))};
	} catch (error) {
		// Starting empty over a damaged file would lose the backup passwords
		if (error.code !== 'ENOENT') throw error;
	}
	await engine.setup(state);
	http.createServer(handle).listen(PORT, '0.0.0.0', () => console.log(`Backup Station is ready on port ${PORT}`));
	setInterval(tick, 30000);
	tick();
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => (job?.child?.kill('SIGTERM'), saving.finally(() => process.exit(0))));
start().catch((error) => {
	console.error(error);
	process.exit(1);
});
