// Uses the app the way a person would, against the pretend server in host.sh
const fs = require('fs');
const crypto = require('crypto');
const APP = 'http://app:3000';
let cookie = '';
let bad = 0;
const ok = (name, pass, detail = '') => {
	if (!pass) bad++;
	console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${pass ? '' : ` -> ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(method, url, body, headers = {'content-type': 'application/json'}) {
	const r = await fetch(APP + url, {method, headers: {...(method === 'GET' ? {} : headers), cookie}, body: method === 'GET' ? undefined : JSON.stringify(body ?? {})});
	if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
	return {status: r.status, headers: r.headers, body: r.headers.get('content-type')?.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer())};
}
const state = async () => (await call('GET', '/api/state')).body;
const plan = async (id) => (await state()).plans.find((p) => p.id === id);
async function done(id, limit = 40) {
	for (let i = 0; i < limit * 4; i++) {
		const s = await state();
		const p = s.plans.find((x) => x.id === id);
		if (s.job?.planId !== id && !s.queue.includes(id) && p.runs.length) return p.runs[0];
		await sleep(250);
	}
	return {status: 'timeout'};
}
const again = async (id) => {
	const before = (await plan(id)).runs[0]?.start;
	await call('POST', `/api/plans/${id}/run`);
	for (let i = 0; i < 160; i++) {
		const run = await done(id);
		if (run.start !== before) return run;
		await sleep(250);
	}
	return {status: 'timeout'};
};
const own = (p) => fs.chownSync(p, 1000, 1000);

(async () => {
	const root = '/srv/immich';
	const odd = `${root}/upload/it's a "test" $(touch pwned) ção.jpg`;
	for (const d of ['upload/a', 'library', 'profile', 'backups', 'thumbs', 'encoded-video']) fs.mkdirSync(`${root}/${d}`, {recursive: true});
	for (let i = 0; i < 60; i++) fs.writeFileSync(`${root}/upload/a/photo ${i}.jpg`, crypto.randomBytes(150000));
	fs.writeFileSync(odd, 'odd name');
	fs.writeFileSync(`${root}/thumbs/t.webp`, 'thumb');
	fs.writeFileSync(`${root}/backups/db.sql.gz`, 'dump');
	fs.mkdirSync('/srv/empty', {recursive: true});
	fs.mkdirSync('/files/Photos', {recursive: true});
	fs.writeFileSync('/files/Photos/mine.txt', 'local file');

	// Sign-in and request checks
	ok('no sign-in, no data', (await call('GET', '/api/state')).status === 401);
	ok('wrong password refused', (await call('POST', '/api/login', {password: 'x'})).status === 401);
	ok('right password accepted', (await call('POST', '/api/login', {password: 'app-password-1'})).status === 200);
	ok('form posts from other sites refused', (await call('POST', '/api/servers', {}, {'content-type': 'text/plain'})).status === 415);
	ok('files outside the page not served', (await call('GET', '/..%2fsrc/server.js')).status === 404);

	// Server
	fs.writeFileSync('/ctl/key.pub', `restrict,port-forwarding ${(await state()).key}\n`);
	let scan;
	for (let i = 0; i < 40 && scan?.status !== 200; i++) (scan = await call('POST', '/api/servers/scan', {host: 'host', port: 22})), await sleep(500);
	ok('finds the server identity', /^SHA256:/.test(scan.body.fingerprint), scan.body);
	ok('option as address refused', (await call('POST', '/api/servers/scan', {host: '-oProxyCommand=x', port: 22})).status === 400);
	const server = (await call('POST', '/api/servers', {name: 'Test host', host: 'host', port: 22, user: 'me', hostKey: scan.body.hostKey})).body.id;
	ok('fingerprint kept', (await state()).servers[0].fingerprint === scan.body.fingerprint);
	await sleep(700);
	const t = await call('POST', `/api/servers/${server}/test`);
	ok('connects', t.status === 200 && t.body.user === 'me', t.body);
	ok('lists folders', (await call('POST', '/api/folders', {serverId: server, path: root})).body.folders?.join() === 'backups,encoded-video,library,profile,thumbs,upload');
	ok('folder name cannot run commands', (await call('POST', '/api/folders', {serverId: server, path: "/srv/'; touch /srv/pwned; '"})).status === 422 && !fs.existsSync('/srv/pwned'));

	// First backup, encrypted
	const schedule = {every: 'week', weekday: 0, hour: 4, minute: 0, tz: 'Europe/Zurich'};
	const base = {kind: 'immich', source: {type: 'server', serverId: server}, destination: {type: 'umbrel'}, excludes: [], schedule, keep: 'all', runNow: true};
	const secret = `p@ss'word "$HOME" 1`;
	const make = async (extra) => (await call('POST', '/api/plans', {...base, encrypted: true, password: secret, ...extra})).body.id;
	const immich = await make({name: 'Photos', paths: [root], excludes: [`${root}/thumbs`, `${root}/encoded-video`]});
	const first = await done(immich);
	ok('first backup', first.status === 'ok' && first.totalFiles === 62, first);
	ok('passwords not in the list', !JSON.stringify(await state()).includes('p@ss'));
	ok('password shown on request', (await call('POST', `/api/plans/${immich}/password`)).body.password === secret);
	ok('repository is encrypted', !fs.readFileSync(`/repos/${immich}/config`).includes('version'));
	const seen = fs.existsSync('/ctl/ps') ? fs.readFileSync('/ctl/ps', 'utf8') : '';
	ok('no password in the process list', !seen.includes('p@ss'), seen.slice(0, 300));

	// Second backup sends only what changed; the deleted photo stays in the first
	const gone = fs.readFileSync(`${root}/upload/a/photo 1.jpg`);
	fs.rmSync(`${root}/upload/a/photo 1.jpg`);
	fs.writeFileSync(`${root}/upload/a/new.jpg`, crypto.randomBytes(1000));
	const second = await again(immich);
	ok('second backup sends only the new file', second.status === 'ok' && second.newFiles === 1 && second.added < 100000, second);
	const snaps = (await call('GET', `/api/plans/${immich}/snapshots`)).body.snapshots;
	ok('two backups listed, newest first', snaps?.length === 2 && snaps[0].time > snaps[1].time, snaps);
	const q = (snapshot, path, folder = 0) => new URLSearchParams({snapshot, path, folder});
	const list = await call('GET', `/api/plans/${immich}/files?${q(snaps[0].id, root)}`);
	ok('browses, without skipped folders', list.body.files?.map((f) => f.name).join() === 'backups,library,profile,upload', list.body);
	const back = await call('GET', `/api/plans/${immich}/download?${q(snaps[1].id, `${root}/upload/a/photo 1.jpg`)}`);
	ok('deleted photo comes back identical', back.status === 200 && back.body.equals(gone), back.status);
	const strange = await call('GET', `/api/plans/${immich}/download?${q(snaps[0].id, odd)}`);
	ok('odd file name downloads', strange.body.toString() === 'odd name' && !fs.existsSync('/srv/pwned'), strange.headers.get('content-disposition'));
	const zip = await call('GET', `/api/plans/${immich}/download?${q(snaps[0].id, `${root}/upload`, 1)}`);
	ok('folder downloads as zip', zip.body.subarray(0, 2).toString() === 'PK' && zip.body.length > 8000000, zip.body.length);
	ok('missing file gives an error, not an empty file', (await call('GET', `/api/plans/${immich}/download?${q(snaps[0].id, '/nope')}`)).status === 500);
	ok('option as backup id refused', (await call('GET', `/api/plans/${immich}/files?${q('--help', '/')}`)).status === 400);

	// Not encrypted, database, unreadable files
	const open = await make({name: 'Open', kind: 'custom', encrypted: false, password: undefined, paths: [`${root}/library/..`.replace('/library/..', '/backups')], dump: 'echo "create table x;"'});
	const o = await done(open);
	const os = (await call('GET', `/api/plans/${open}/snapshots`)).body.snapshots;
	ok('works without encryption, with a database', o.status === 'ok' && os.length === 1, o);
	const dumpPath = `/home/me/.cache/backup-station/dump-${open}/database.sql`;
	ok('database copy inside the backup', (await call('GET', `/api/plans/${open}/download?${q(os[0].id, dumpPath)}`)).body.toString() === 'create table x;\n');
	const failing = await make({name: 'Bad db', kind: 'custom', paths: [root], dump: 'echo no access >&2; exit 3'});
	const f = await done(failing);
	ok('failed database command stops the backup', f.status === 'failed' && /database command failed: no access/.test(f.error), f);
	ok('failed backup is tried again later', (await plan(failing)).retryAt > Date.now() + 3000000);
	fs.mkdirSync('/srv/mixed', {recursive: true});
	fs.writeFileSync('/srv/mixed/a', 'a');
	fs.writeFileSync('/srv/mixed/private', 'b', {mode: 0o600});
	const mixed = await done(await make({name: 'Mixed', kind: 'custom', paths: ['/srv/mixed']}));
	ok('unreadable file is reported', mixed.status === 'partial' && mixed.unread === 1 && /private/.test(mixed.firstUnread), mixed);
	ok('empty folder is refused', /empty/.test((await done(await make({name: 'Empty', kind: 'custom', paths: ['/srv/empty']}))).error));
	ok('missing folder is refused', /missing/.test((await done(await make({name: 'Missing', kind: 'custom', paths: ['/srv/nope']}))).error));

	// This device to a server
	const mine = (await call('POST', '/api/plans', {...base, name: 'Mine', kind: 'umbrel', source: {type: 'umbrel'}, destination: {type: 'server', serverId: server, path: '/home/me/copies'}, paths: ['/Photos'], keep: 'smart', encrypted: true, password: secret})).body.id;
	const m = await done(mine);
	const ms = (await call('GET', `/api/plans/${mine}/snapshots`)).body.snapshots;
	ok('this device to a server', m.status === 'ok' && ms?.length === 1, m);
	ok('and back', (await call('GET', `/api/plans/${mine}/download?${q(ms[0].id, '/umbrel-files/Photos/mine.txt')}`)).body.toString() === 'local file');

	// Editing, and things that must not change
	const {id, runs, next, ...current} = await plan(immich);
	ok('settings can change', (await call('PUT', `/api/plans/${immich}`, {...current, name: 'Photos 2'})).status === 200 && (await plan(immich)).name === 'Photos 2');
	ok('server in use cannot be removed', (await call('DELETE', `/api/servers/${server}`)).status === 409);
	ok('delete needs the name', (await call('DELETE', `/api/plans/${open}`, {name: 'x'})).status === 400 && fs.existsSync(`/repos/${open}`));
	ok('delete erases the copies', (await call('DELETE', `/api/plans/${open}`, {name: 'Open'})).status === 200 && !fs.existsSync(`/repos/${open}`));

	// Stop in the middle
	fs.writeFileSync(`${root}/upload/big.bin`, crypto.randomBytes(400000000));
	await call('POST', `/api/plans/${immich}/run`);
	for (let i = 0; i < 100 && !(await state()).job?.progress; i++) await sleep(100);
	await call('POST', `/api/plans/${immich}/stop`);
	const stopped = await done(immich);
	ok('stop works', stopped.status === 'stopped', stopped);
	fs.rmSync(`${root}/upload/big.bin`);
	await sleep(2000);
	fs.writeFileSync('/ctl/ps', '');
	await sleep(1000);
	ok('nothing keeps running on the server after a stop', fs.readFileSync('/ctl/ps', 'utf8') === '', fs.readFileSync('/ctl/ps', 'utf8').slice(0, 200));
	const after = await again(immich);
	ok('next backup works after a stop', after.status === 'ok', after);

	// Trouble
	fs.renameSync(`/repos/${immich}`, '/repos/away');
	const lost = await again(immich);
	ok('missing backup disk does not start over', /previous backups is missing/.test(lost.error) && !fs.existsSync(`/repos/${immich}`), lost);
	fs.renameSync('/repos/away', `/repos/${immich}`);
	fs.writeFileSync('/ctl/off', '');
	await sleep(1200);
	const began = Date.now();
	const off = await again(immich);
	ok('server off gives a clear error, fast', /Could not reach Test host/.test(off.error) && Date.now() - began < 25000, off);
	fs.rmSync('/ctl/off');
	fs.writeFileSync('/ctl/newkey', '');
	await sleep(2500);
	const swapped = await again(immich);
	ok('another machine at the same address is refused', /different identity/.test(swapped.error), swapped);
	ok('state file is private', (fs.statSync('/data/state.json').mode & 0o77) === 0 && (fs.statSync('/data/ssh/id_ed25519').mode & 0o77) === 0);
	console.log(bad ? `${bad} FAILED` : 'ALL PASSED');
	process.exit(bad ? 1 : 0);
})().catch((e) => (console.error(e), process.exit(2)));
