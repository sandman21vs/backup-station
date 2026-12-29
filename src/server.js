// Backup Station: web server, sign-in, scheduler and job queue. Node's built-in modules only.
const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const http = require('http');
const path = require('path');
const api = require('./api');
const engine = require('./engine');
const finder = require('./finder');
const {lastSlot, nextSlot} = require('./schedule');
const telegram = require('./telegram');
const validate = require('./validate');

const PORT = Number(process.env.PORT || 3000);
const DATA = process.env.DATA_DIR || '/data';
const REPOS = process.env.REPOS_DIR || '/repos';
const STATE = path.join(DATA, 'state.json');
const RESET = path.join(DATA, 'reset-password');
const PUBLIC = path.join(__dirname, '..', 'public');
const HOUR = 3600000;

let state = {servers: [], plans: [], login: null, telegram: null, keys: [], setupDone: false};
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

function stop({id}) {
	const waiting = queue.indexOf(id);
	if (waiting >= 0) queue.splice(waiting, 1);
	if (job?.planId !== id) return;
	job.cancelled = true;
	job.child?.kill('SIGTERM');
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
		Object.assign(entry, await engine.backup(plan, state, job, save));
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
	tell(plan, entry);
	console.log(`${plan.id}: ${entry.status}${entry.error ? ` (${entry.error})` : ''}`);
	plan.runs = [entry, ...(plan.runs ?? [])].slice(0, 30);
	plan.bytes = await engine.usage(plan).catch(() => null);
	job = null;
	await save();
	work();
}

// --- Alerts --------------------------------------------------------------------------------------

const where = process.env.APP_URL ? `\n${process.env.APP_URL}` : '';
const [DAY_START, DAY_END] = (process.env.DAY_HOURS || '9-20').split('-').map(Number);
const daytime = (now = Date.now()) => {
	const hour = Number(new Intl.DateTimeFormat('en-GB', {timeZone: state.telegram?.tz ?? 'UTC', hour: '2-digit', hourCycle: 'h23'}).format(now));
	return hour >= DAY_START && hour < DAY_END;
};
// At night messages arrive without a sound
const alert = (text) => telegram.notify(state.telegram, text + where, !daytime());
const count = (number) => (number ?? 0).toLocaleString('en-GB');
const size = (bytes = 0) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1000)} KB`);

function tell(plan, entry) {
	const before = plan.runs?.find((r) => r.status !== 'stopped')?.status;
	const amount = `Added: ${count(entry.newFiles)} files, ${size(entry.added)}. In total: ${count(entry.totalFiles)} files, ${size(entry.totalBytes)}.`;
	if (entry.status === 'failed') {
		// The first failure and the end of the tries, not each one in between
		if (plan.retryAt && plan.tries === 1) alert(`⚠️ The backup "${plan.name}" failed. It tries again in an hour. Open the app to see why.`);
		else if (!plan.retryAt) alert(`❌ The backup "${plan.name}" failed again and now waits for its next scheduled time. Open the app to see why.`);
	} else if (entry.status === 'partial') alert(`⚠️ The backup "${plan.name}" finished, but ${count(entry.unread)} files could not be read. ${amount}`);
	else if (entry.status === 'ok' && (state.telegram?.success || before === 'failed')) alert(`✅ The backup "${plan.name}" finished. ${amount}`);
}

// Reminders come once a day and only in the daytime
const reminders = new Map();
function remind(key, text, now) {
	if (!state.telegram?.chat || !daytime(now) || now - (reminders.get(key) ?? 0) < 24 * HOUR) return;
	reminders.set(key, now);
	alert(text);
}

function remindLocked(now) {
	const locked = state.plans.filter(engine.locked);
	if (!locked.length) reminders.delete('locked');
	else if (now - started > WATCH) remind('locked', `🔒 Backups are stopped: this device restarted and needs the password of ${locked.map((p) => `"${p.name}"`).join(', ')}. Open the app and type it.`, now);
}

// Looks for servers that went away. Three misses in a row, so a restart does not raise an alert.
const WATCH = Number(process.env.WATCH_EVERY) || 10 * 60000;
const started = Date.now();
const misses = new Map();
let watchedAt = 0;
async function watch(now) {
	if (now - watchedAt < WATCH) return;
	watchedAt = now;
	const used = state.servers.filter((s) => state.plans.some((p) => [p.source.serverId, p.destination.serverId, p.passwordServer].includes(s.id)));
	for (const server of used) {
		const key = `off ${server.id}`;
		const problem = await engine.test(server).then(() => null, (error) => error.message);
		if (!problem) {
			if (reminders.delete(key)) alert(`✅ The server "${server.name}" is back.`);
			misses.delete(server.id);
			continue;
		}
		misses.set(server.id, (misses.get(server.id) ?? 0) + 1);
		if (misses.get(server.id) >= 3) remind(key, `🔌 The server "${server.name}" cannot be used, so its backups are stopped. ${problem}`, now);
	}
}

// --- Passwords kept outside this device ----------------------------------------------------------

async function fetchPassword(plan) {
	const server = state.servers.find((s) => s.id === plan.passwordServer);
	if (!server || !engine.locked(plan)) return;
	const password = await engine.loadPassword(server, plan.id);
	if (!(await engine.matches(password, plan.verifier))) throw new engine.Problem(`The password on ${server.name} is not the right one.`);
	engine.passwords.set(plan.id, password);
}

let fetchedAt = 0;
async function fetchPasswords(now) {
	const locked = state.plans.filter((p) => p.passwordServer && engine.locked(p));
	if (!locked.length || now - fetchedAt < WATCH / 2) return;
	fetchedAt = now;
	for (const plan of locked) await fetchPassword(plan).catch((error) => console.error(`${plan.id}: ${error.message}`));
	if (locked.some((p) => !engine.locked(p))) tick();
}

function tick(now = Date.now()) {
	remindLocked(now);
	watch(now).catch(console.error);
	fetchPasswords(now).catch(console.error);
	telegram.flush(state.telegram);
	for (const plan of state.plans) {
		if (engine.locked(plan)) continue;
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
function prove(password) {
	if (Date.now() < blockedUntil) throw new HttpError(429, 'Too many tries. Wait a minute.');
	if (!passwordRight(password)) {
		if (++failures % 5 === 0) blockedUntil = Date.now() + 60000;
		throw new HttpError(403, 'Wrong password.');
	}
	failures = 0;
}

async function choose(password) {
	const salt = crypto.randomBytes(16).toString('hex');
	state.login = {salt, hash: hash(validate.password(password), salt).toString('hex')};
	await save();
}

function open(response) {
	for (const [token, expires] of sessions) if (expires < Date.now()) sessions.delete(token);
	const token = crypto.randomBytes(32).toString('hex');
	sessions.set(token, Date.now() + 12 * HOUR);
	response.setHeader('set-cookie', `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);
	return {ok: true};
}

async function login({password}, response) {
	if (!process.env.PASSWORD && !state.login) await choose(password);
	else prove(password);
	return open(response);
}

// Signs out every other browser, in case somebody else knew the old password
async function changePassword({current, password}, response) {
	if (process.env.PASSWORD) throw new HttpError(409, 'This password comes from the PASSWORD setting of the container. Change it there.');
	prove(current);
	await choose(password);
	sessions.clear();
	return open(response);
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
const botOf = () => state.telegram ?? (() => { throw missing(); })();
const placeOf = (plan) => (plan.password ? 'device' : plan.passwordServer ? 'server' : 'memory');
const forgetOn = async (serverId, planId) => {
	const server = state.servers.find((s) => s.id === serverId);
	if (server) await engine.dropPassword(server, planId).catch((error) => console.error(`${planId}: ${error.message}`));
};
// Writes to the new place before the old one is cleared
async function keep(plan, password, place, serverId) {
	const old = plan.passwordServer;
	if (place === 'server') await engine.savePassword(serverOf(serverId), plan.id, password);
	plan.verifier = place === 'device' ? null : await engine.verifier(password);
	if (place === 'device') engine.passwords.delete(plan.id);
	else engine.passwords.set(plan.id, password);
	plan.password = place === 'device' ? password : null;
	plan.passwordServer = place === 'server' ? serverId : null;
	if (old && old !== plan.passwordServer) await forgetOn(old, plan.id);
}
const newId = () => crypto.randomBytes(6).toString('hex');
const busy = (plan) => {
	if (job?.planId === plan.id || queue.includes(plan.id)) throw new HttpError(409, 'This backup is running. Stop it or wait until it ends.');
};

async function overview() {
	const disk = await fsp.statfs(REPOS);
	return {
		disk: {free: disk.bavail * disk.bsize, total: disk.blocks * disk.bsize},
		key: await engine.publicKey(),
		ownPassword: !process.env.PASSWORD,
		job: job && {planId: job.planId, started: job.started, phase: job.phase, progress: job.progress},
		queue,
		apiKeys: state.keys.map(({hash, ...key}) => key),
		noSwap: await engine.noSwap(),
		setup: !state.setupDone && !state.plans.length,
		telegram: state.telegram && {bot: state.telegram.bot, code: state.telegram.chat ? null : state.telegram.code, connected: Boolean(state.telegram.chat), name: state.telegram.name, success: state.telegram.success, problem: telegram.problem},
		servers: state.servers.map(({id, name, host, port, user, fingerprint}) => ({id, name, host, port, user, fingerprint})),
		// Passwords never leave with the list, only when asked for one by one
		plans: state.plans.map(({password, verifier, ...plan}) => ({...plan, locked: engine.locked(plan) && !password, keepPassword: placeOf({...plan, password}), runs: plan.runs?.slice(0, 12) ?? [], next: plan.retryAt ?? nextSlot(plan.schedule)})),
	};
}

const routes = [
	['POST', /^\/api\/setup$/, async () => ((state.setupDone = true), await save(), {ok: true})],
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
		if (state.plans.some((p) => p.source.serverId === id || p.destination.serverId === id || p.passwordServer === id)) throw new HttpError(409, 'A backup uses this server. Remove that backup first.');
		state.servers = state.servers.filter((s) => s !== server);
		await engine.saveHosts(state);
		await save();
		return {ok: true};
	}],
	['POST', /^\/api\/find$/, async ({body}) => ({found: await finder.find(serverOf(body.serverId), validate.program(body.kind))})],
	['POST', /^\/api\/folders$/, async ({body}) => ({folders: await engine.folders(body.serverId ? serverOf(body.serverId) : null, validate.absolute(body.path))})],
	['POST', /^\/api\/plans$/, async ({body}) => {
		const fields = validate.plan(body, state.servers);
		const encrypted = body.encrypted !== false;
		const plan = {id: newId(), ...fields, encrypted, password: null, createdAt: Date.now(), initialized: false, runs: []};
		if (encrypted) {
			const password = validate.password(body.password);
			await keep(plan, password, validate.keepPassword(body.keepPassword ?? 'device'), body.passwordServer);
		}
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
		if (plan.encrypted && body.keepPassword && (validate.keepPassword(body.keepPassword) !== placeOf(plan) || (body.keepPassword === 'server' && body.passwordServer !== plan.passwordServer))) {
			if (engine.locked(plan)) throw new HttpError(409, 'Enter the password of this backup first.');
			await keep(plan, plan.password ?? engine.passwords.get(plan.id), body.keepPassword, body.passwordServer);
		}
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
		engine.passwords.delete(plan.id);
		await save();
		await forgetOn(plan.passwordServer, plan.id);
		await engine.remove(plan);
		return {ok: true};
	}],
	['POST', /^\/api\/plans\/(\w+)\/run$/, async ({id}) => {
		await fetchPassword(planOf(id)).catch(() => {});
		if (engine.locked(planOf(id))) throw new HttpError(409, 'Enter the password of this backup first.');
		enqueue(planOf(id));
		return {ok: true};
	}],
	['POST', /^\/api\/plans\/(\w+)\/unlock$/, async ({id, body}) => {
		const plan = planOf(id);
		if (!engine.locked(plan)) return {ok: true};
		if (!(await engine.matches(validate.password(body.password), plan.verifier))) throw new HttpError(400, 'This is not the password of this backup.');
		engine.passwords.set(plan.id, body.password);
		tick();
		return {ok: true};
	}],
	['POST', /^\/api\/plans\/(\w+)\/stop$/, async ({id}) => (stop(planOf(id)), {ok: true})],
	['POST', /^\/api\/plans\/(\w+)\/password$/, async ({id}) => {
		if (!planOf(id).password) throw new HttpError(409, 'The password of this backup is not saved on this device.');
		return {password: planOf(id).password};
	}],
	['POST', /^\/api\/keys$/, async ({body}) => {
		if (state.keys.length >= 20) throw new HttpError(400, 'There are already 20 keys. Remove one first.');
		const {key, record} = api.create(validate.name(body.name), body);
		state.keys.push(record);
		await save();
		return {key};
	}],
	['DELETE', /^\/api\/keys\/(\w+)$/, async ({id}) => {
		state.keys = state.keys.filter((k) => k.id !== id);
		await save();
		return {ok: true};
	}],
	['POST', /^\/api\/telegram$/, async ({body}) => {
		const settings = {...(await telegram.start(body.token)), tz: validate.zone(body.tz)};
		telegram.clear();
		state.telegram = settings;
		await save();
		return {ok: true};
	}],
	['POST', /^\/api\/telegram\/connect$/, async ({body}) => {
		const settings = botOf();
		const found = await telegram.find(settings, body.chat);
		if (found.people) return {connected: false, people: found.people};
		Object.assign(settings, found);
		await save();
		await telegram.send(settings, '✅ Backup Station is connected. Alerts about your backups arrive here.');
		return {connected: true};
	}],
	['POST', /^\/api\/telegram\/test$/, async () => {
		if (!botOf().chat) throw new HttpError(409, 'Connect your Telegram first.');
		await telegram.send(state.telegram, `This is a test from Backup Station.${where}`);
		telegram.clear();
		return {ok: true};
	}],
	['PUT', /^\/api\/telegram$/, async ({body}) => {
		botOf().success = body.success === true;
		await save();
		return {ok: true};
	}],
	['DELETE', /^\/api\/telegram$/, async () => {
		telegram.clear();
		state.telegram = null;
		await save();
		return {ok: true};
	}],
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

// --- API for programs and assistants ------------------------------------------------------------

function health(plan) {
	if (job?.planId === plan.id) return 'running';
	if (queue.includes(plan.id)) return 'waiting';
	if (engine.locked(plan)) return 'locked';
	const last = plan.runs?.[0]?.status;
	if (!last) return 'never_run';
	if (last === 'failed' || last === 'stopped') return last;
	return Date.now() - plan.lastGood > (plan.schedule.every === 'day' ? 2 : 8) * 24 * HOUR ? 'late' : last;
}
const needOpen = async (id) => {
	const plan = planOf(id);
	await fetchPassword(plan).catch(() => {});
	if (engine.locked(plan)) throw new HttpError(409, 'This backup is locked. A person has to type its password in the app.');
	return plan;
};
const outside = api.build({
	known: (error) => error instanceof HttpError || error instanceof engine.Problem || error instanceof validate.Invalid || error instanceof api.ApiError,
	list: async () => {
		const disk = await fsp.statfs(REPOS);
		return {
			disk: {freeBytes: disk.bavail * disk.bsize, totalBytes: disk.blocks * disk.bsize},
			backups: state.plans.map((plan) => {
				const last = plan.runs?.[0];
				return {
					id: plan.id, name: plan.name, state: health(plan), encrypted: plan.encrypted, lastGoodAt: plan.lastGood ?? null, nextAt: plan.retryAt ?? nextSlot(plan.schedule), usedBytes: plan.bytes ?? null,
					progress: job?.planId === plan.id ? {phase: job.phase, percent: job.progress && Math.floor(job.progress.percent * 100), bytes: job.progress?.bytes ?? null, totalBytes: job.progress?.totalBytes ?? null} : null,
					lastRun: last ? {startedAt: last.start, endedAt: last.end, result: last.status, error: last.error ?? null, newFiles: last.newFiles ?? null, addedBytes: last.added ?? null, totalFiles: last.totalFiles ?? null, totalBytes: last.totalBytes ?? null, unreadFiles: last.unread ?? 0} : null,
				};
			}),
		};
	},
	run: async ({id}) => (enqueue(await needOpen(id)), {started: true}),
	stop: async ({id}) => (stop(planOf(id)), {stopped: true}),
	snapshots: async ({id}) => {
		const plan = await needOpen(id);
		return {snapshots: plan.initialized ? await engine.snapshots(plan, state) : []};
	},
	files: async ({id, snapshot, path: folder}) => engine.files(await needOpen(id), state, snapshotOf(new URLSearchParams({snapshot})), validate.absolute(folder)),
});

async function program(request, response, pathname, query, json) {
	if (pathname === '/api/v1/openapi.json' && request.method === 'GET') return json(200, api.openapi());
	const key = api.find(state.keys, request.headers.authorization);
	if (pathname === '/mcp') {
		if (request.method !== 'POST') throw new HttpError(405, 'Use POST. This MCP server does not keep a stream open.');
		const answer = await outside.mcp(await readBody(request), key);
		if (answer) return json(200, answer);
		response.writeHead(202);
		return response.end();
	}
	const path = pathname.slice('/api/v1'.length);
	const file = /^\/backups\/(\w+)\/download$/.exec(path);
	if (file && request.method === 'GET') {
		if (!key.files) throw new HttpError(403, 'This key does not have the permission "files".');
		await needOpen(file[1]);
		return download(response, file[1], query);
	}
	return json(200, await outside.rest(request.method, path, query, key));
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
		if (pathname === '/mcp' || pathname.startsWith('/api/v1/')) return await program(request, response, pathname, query, json);
		if (pathname === '/api/session' && request.method === 'GET') return json(200, {signedIn: signedIn(request), firstRun: !process.env.PASSWORD && !state.login, ownPassword: !process.env.PASSWORD});
		const body = request.method === 'GET' ? null : await readBody(request);
		if (pathname === '/api/login' && request.method === 'POST') return json(200, await login(body, response));
		if (!signedIn(request)) throw new HttpError(401, 'Sign in first.');
		if (pathname === '/api/password' && request.method === 'PUT') return json(200, await changePassword(body, response));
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
	// For a forgotten password: whoever can write in this folder can already read everything in it
	if (fs.existsSync(RESET)) {
		state.login = null;
		await save();
		await fsp.rm(RESET, {force: true});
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
