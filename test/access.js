// Passwords after a restart, Telegram alerts, API keys and MCP
const {fs, APP, ok, sleep, call, state, plan, done, again, finish} = require('./helpers');
const TOKEN = '123456789:AAtest_token-aaaaaaaaaaaaaaaaaaaaaaaaa';
const control = (value) => fetch('http://telegram:9000/control', {method: 'POST', body: JSON.stringify(value)});
const messages = async () => (await fetch('http://telegram:9000/messages')).json();
const until = async (check, seconds = 20) => {
	for (let i = 0; i < seconds * 5; i++) {
		if (await Promise.resolve(check()).catch(() => false)) return true;
		await sleep(200);
	}
	return false;
};
const heard = (pattern, seconds) => until(async () => (await messages()).some((m) => pattern.test(m.text)), seconds);
const login = () => call('POST', '/api/login', {password: 'app-password-1'});
async function restart() {
	for (const pid of fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
		let line = '';
		try { line = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8'); } catch {}
		if (line.startsWith('node\0/app/src/server.js')) process.kill(Number(pid), 'SIGKILL');
	}
	await sleep(500);
	await until(async () => (await fetch(`${APP}/healthz`)).ok);
	await login();
}
const session = async () => (await call('GET', '/api/session')).body;
const onDisk = (word) => fs.readdirSync('/data', {recursive: true}).some((f) => { try { return fs.readFileSync(`/data/${f}`).includes(word); } catch { return false; } });

(async () => {
	fs.mkdirSync('/srv/photos', {recursive: true});
	for (let i = 0; i < 20; i++) fs.writeFileSync(`/srv/photos/${i}.jpg`, Buffer.alloc(100000, i));
	await until(async () => (await fetch(`${APP}/healthz`)).ok);
	ok('a new app has no password and asks for one', (await session()).firstRun === true && (await call('GET', '/api/state')).status === 401);
	ok('a short password is refused', (await call('POST', '/api/login', {password: 'short'})).status === 400 && (await session()).firstRun);
	ok('the first visit chooses the password', (await login()).status === 200 && !(await session()).firstRun);
	ok('after that, another one does not open it', (await call('POST', '/api/login', {password: 'some-other-one'})).status === 403);
	ok('the first visit opens the setup', (await state()).setup === true);
	ok('memory cannot go to the disk', (await state()).noSwap === true);
	fs.writeFileSync('/ctl/key.pub', `restrict,port-forwarding ${(await state()).key}\n`);
	let scan;
	await until(async () => (scan = await call('POST', '/api/servers/scan', {host: 'host', port: 22})).status === 200);
	const server = (await call('POST', '/api/servers', {name: 'Test host', host: 'host', port: 22, user: 'me', hostKey: scan.body.hostKey})).body.id;
	await until(async () => (await call('POST', `/api/servers/${server}/test`)).status === 200);

	// Telegram
	ok('nonsense token refused', (await call('POST', '/api/telegram', {token: 'x/../y', tz: 'UTC'})).status === 400);
	const wrong = await call('POST', '/api/telegram', {token: TOKEN.replace('AA', 'BB'), tz: 'UTC'});
	ok('wrong token refused, and not repeated in the error', wrong.status === 422 && !JSON.stringify(wrong.body).includes('BBtest'), wrong.body);
	ok('token accepted', (await call('POST', '/api/telegram', {token: ` ${TOKEN} `, tz: 'Europe/Zurich'})).status === 200);
	const {code} = (await state()).telegram;
	await control({updates: [{message: {text: '/start', chat: {id: 666, type: 'private', first_name: 'Stranger'}}}, {message: {text: `/start ${code}`, chat: {id: 667, type: 'group'}}}]});
	const asked = await call('POST', '/api/telegram/connect');
	ok('someone who only pressed Start is shown, not connected', asked.body.connected === false && asked.body.people.length === 1 && asked.body.people[0].name === 'Stranger' && !(await state()).telegram.connected);
	ok('a chat that never wrote, or a group, cannot be picked', (await call('POST', '/api/telegram/connect', {chat: 5})).status === 422 && (await call('POST', '/api/telegram/connect', {chat: 667})).status === 422 && !(await state()).telegram.connected);
	await call('POST', '/api/telegram/connect', {chat: 666});
	ok('the person can say which chat is theirs', (await state()).telegram.name === 'Stranger' && (await messages())[0]?.chat_id === 666);
	await control({clear: true});
	await control({updates: [{message: {text: `/start ${code}`, chat: {id: 42, type: 'private', first_name: 'Ana'}}}]});
	await call('POST', '/api/telegram/connect');
	ok('finds the right chat by itself', (await state()).telegram.name === 'Ana' && (await messages())[0]?.chat_id === 42);
	ok('the token never leaves the app', !JSON.stringify(await state()).includes('AAtest'));

	// Three places for the password
	const schedule = {every: 'week', weekday: 0, hour: 4, minute: 0, tz: 'Europe/Zurich'};
	const base = {kind: 'custom', source: {type: 'server', serverId: server}, destination: {type: 'umbrel'}, paths: ['/srv/photos'], excludes: [], schedule, keep: 'all', runNow: true, encrypted: true};
	const make = async (extra) => (await call('POST', '/api/plans', {...base, ...extra})).body.id;
	const inMemory = await make({name: 'Memory', password: "only'in memory 1", keepPassword: 'memory'});
	const onServer = await make({name: 'Server', password: "kept 'on' $HOME server", keepPassword: 'server', passwordServer: server});
	const saved = await make({name: 'Saved', password: 'saved on device 1', keepPassword: 'device'});
	const m = await done(inMemory);
	ok('password in memory: backs up', m.status === 'ok', m);
	ok('password on a server: backs up', (await done(onServer)).status === 'ok');
	ok('password on the device: backs up', (await done(saved)).status === 'ok');
	ok('only the password meant for the disk is on the disk', onDisk('saved on device 1') && !onDisk('in memory 1') && !onDisk('HOME server'));
	ok('password file on the server is private', (fs.statSync(`/home/me/.config/backup-station/${onServer}.password`).mode & 0o77) === 0);
	ok('password in memory cannot be shown', (await call('POST', `/api/plans/${inMemory}/password`)).status === 409);
	ok('message tells files and size', await heard(/"Memory" finished\. Added: 20 files, .+ In total: 20 files, 2\.0 MB\.\nhttp:\/\/umbrel\.local:8050$/), await messages());
	ok('the setup is over after the first backup', (await state()).setup === false);

	// Restart
	await control({clear: true, fail: 1});
	await restart();
	ok('after a restart only the memory one waits', await until(async () => { const s = await state(); return s.plans.find((p) => p.id === inMemory).locked && !s.plans.find((p) => p.id === onServer).locked && !s.plans.find((p) => p.id === saved).locked; }), (await state()).plans.map((p) => [p.name, p.locked]));
	ok('locked: no backup, no files', (await call('POST', `/api/plans/${inMemory}/run`)).status === 409 && (await call('GET', `/api/plans/${inMemory}/snapshots`)).status === 422);
	await sleep(4000);
	await control({fail: 0});
	ok('reminder arrives once the internet is back', await heard(/needs the password of "Memory"\./, 45), await messages());
	ok('wrong password does not open it', (await call('POST', `/api/plans/${inMemory}/unlock`, {password: 'not the password'})).status === 400 && (await plan(inMemory)).locked);
	ok('right password opens it', (await call('POST', `/api/plans/${inMemory}/unlock`, {password: "only'in memory 1"})).status === 200 && !(await plan(inMemory)).locked);
	ok('and it backs up again', (await again(inMemory)).status === 'ok');
	ok('server password works after a restart', (await again(onServer)).status === 'ok');
	ok('one reminder, not many', (await messages()).filter((x) => /needs the password/.test(x.text)).length === 1);

	// Moving a password
	const move = async (id, extra) => { const {runs, next, ...current} = await plan(id); return (await call('PUT', `/api/plans/${id}`, {...current, ...extra})).status; };
	ok('from the device to memory', (await move(saved, {keepPassword: 'memory'})) === 200 && !onDisk('saved on device 1') && (await again(saved)).status === 'ok');
	ok('from the server to the device, and the server copy goes', (await move(onServer, {keepPassword: 'device'})) === 200 && !fs.existsSync(`/home/me/.config/backup-station/${onServer}.password`) && onDisk('HOME server'));

	// API and MCP
	const key = async (extra) => (await call('POST', '/api/keys', {name: 'k', ...extra})).body.key;
	const [viewer, runner, reader] = [await key({}), await key({run: true}), await key({files: true})];
	const get = async (k, url, method = 'GET') => { const r = await fetch(`${APP}/api/v1${url}`, {method, headers: {authorization: `Bearer ${k}`}}); return {status: r.status, body: await r.json().catch(() => null)}; };
	ok('no key, no answer', (await get('x', '/backups')).status === 401 && (await get(`bs_${'0'.repeat(64)}`, '/backups')).status === 401);
	ok('being signed in does not replace a key', (await call('GET', '/api/v1/backups')).status === 401);
	const seen = await get(viewer, '/backups');
	ok('a key sees the state', seen.body.backups?.length === 3 && seen.body.backups[0].state === 'ok' && seen.body.backups[0].lastRun.totalFiles === 20, seen);
	ok('and no password, token or key', !/password|AAtest|bs_|hash/i.test(JSON.stringify(seen.body)));
	ok('a key cannot use the page', (await fetch(`${APP}/api/state`, {headers: {authorization: `Bearer ${reader}`}})).status === 401);
	ok('without permission: no start, no files', (await get(viewer, `/backups/${saved}/run`, 'POST')).status === 403 && (await get(runner, `/backups/${saved}/snapshots`)).status === 403);
	ok('with permission: starts', (await get(runner, `/backups/${saved}/run`, 'POST')).status === 200);
	await done(saved);
	const snapshot = (await get(reader, `/backups/${saved}/snapshots`)).body.snapshots[0].id;
	ok('with permission: lists files', (await get(reader, `/backups/${saved}/files?snapshot=${snapshot}&path=/srv/photos`)).body.files.length === 20);
	const file = await fetch(`${APP}/api/v1/backups/${saved}/download?snapshot=${snapshot}&path=/srv/photos/7.jpg`, {headers: {authorization: `Bearer ${reader}`}});
	ok('with permission: downloads', Buffer.from(await file.arrayBuffer()).equals(Buffer.alloc(100000, 7)));
	ok('download without permission refused', (await get(runner, `/backups/${saved}/download?snapshot=${snapshot}&path=/srv/photos/7.jpg`)).status === 403);
	ok('the API describes itself', Object.keys((await get('x', '/openapi.json')).body.paths).length === 6);
	const mcp = async (k, method, params) => { const id = method.startsWith('notifications/') ? undefined : 1; const r = await fetch(`${APP}/mcp`, {method: 'POST', headers: {authorization: `Bearer ${k}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream'}, body: JSON.stringify({jsonrpc: '2.0', id, method, params})}); return r.status === 200 ? r.json() : r.status; };
	ok('MCP starts', (await mcp(viewer, 'initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 't', version: '1'}})).result?.protocolVersion === '2025-06-18');
	ok('MCP takes notifications', (await mcp(viewer, 'notifications/initialized', {})) === 202);
	ok('MCP without a key refused', (await mcp('x', 'tools/list')) === 401);
	const tools = async (k) => (await mcp(k, 'tools/list')).result.tools.map((t) => t.name).join();
	ok('MCP offers only what the key allows', (await tools(viewer)) === 'list_backups' && (await tools(runner)) === 'list_backups,run_backup,stop_backup' && (await tools(reader)) === 'list_backups,list_snapshots,list_files');
	ok('MCP runs a tool', JSON.parse((await mcp(reader, 'tools/call', {name: 'list_files', arguments: {id: saved, snapshot, path: '/srv/photos'}})).result.content[0].text).files.length === 20);
	ok('MCP refuses a tool the key lacks', (await mcp(viewer, 'tools/call', {name: 'run_backup', arguments: {id: saved}})).error?.code === -32602);
	ok('MCP explains a failure', (await mcp(runner, 'tools/call', {name: 'run_backup', arguments: {id: 'nope'}})).result?.isError === true);
	ok('keys are not stored readable', !onDisk(viewer) && !JSON.stringify(await state()).includes(viewer.slice(3)));
	const viewerId = (await state()).apiKeys[0].id;
	await call('DELETE', `/api/keys/${viewerId}`);
	ok('a removed key stops working', (await get(viewer, '/backups')).status === 401);

	// A server that goes away
	await control({clear: true});
	fs.writeFileSync('/ctl/off', '');
	ok('server off: one message', await heard(/server "Test host" cannot be used/, 120), await messages());
	fs.rmSync('/ctl/off');
	ok('server back: one message', await heard(/server "Test host" is back/, 60), await messages());
	ok('no repeated messages', (await messages()).filter((x) => /cannot be used/.test(x.text)).length === 1);

	// The password of the app
	ok('changing it needs the one in use', (await call('PUT', '/api/password', {current: 'not-this-one', password: 'my-new-password'})).status === 403);
	ok('changing it needs a long one', (await call('PUT', '/api/password', {current: 'app-password-1', password: 'short'})).status === 400);
	const other = (await fetch(`${APP}/api/login`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({password: 'app-password-1'})})).headers.get('set-cookie').split(';')[0];
	const opens = async (c) => (await fetch(`${APP}/api/state`, {headers: {cookie: c}})).status === 200;
	ok('another browser is signed in', await opens(other));
	ok('the password is changed', (await call('PUT', '/api/password', {current: 'app-password-1', password: 'my-new-password'})).status === 200 && (await session()).signedIn);
	ok('the other browser is signed out', !(await opens(other)));
	ok('the old password stops working', (await login()).status === 403);
	ok('the new one works', (await call('POST', '/api/login', {password: 'my-new-password'})).status === 200);
	ok('the password is not stored readable', !onDisk('my-new-password'));
	const plans = (await state()).plans.length;
	fs.writeFileSync('/data/reset-password', '');
	await restart();
	ok('a forgotten password can be reset, and the backups stay', (await state()).plans?.length === plans && plans > 0 && !fs.existsSync('/data/reset-password'));
	ok('the reset works only once', (await call('POST', '/api/login', {password: 'my-new-password'})).status === 403);
	finish();
})().catch((e) => (console.error(e), process.exit(2)));
