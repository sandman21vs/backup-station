// Uses the app the way a person would, against the pretend server in host.sh
const {fs, crypto, ok, sleep, call, state, plan, done, again, finish} = require('./helpers');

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
	ok('wrong password refused', (await call('POST', '/api/login', {password: 'x'})).status === 403);
	ok('right password accepted', (await call('POST', '/api/login', {password: 'app-password-1'})).status === 200);
	ok('a password from the settings is not changed here', (await call('PUT', '/api/password', {current: 'app-password-1', password: 'another-one-1'})).status === 409);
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

	// Finding the programs
	const find = async (kind) => (await call('POST', '/api/find', {serverId: server, kind})).body.found;
	const byShape = await find('immich');
	ok('finds Immich without Docker, by its folders', byShape.length === 1 && byShape[0].paths.join() === root && byShape[0].skip.join() === `${root}/thumbs,${root}/encoded-video` && !byShape[0].closed.length, byShape);
	ok('says when a program is not there', (await find('nextcloud')).length === 0);
	ok('looks only for programs it knows', (await call('POST', '/api/find', {serverId: server, kind: 'x; id'})).status === 400);
	fs.mkdirSync('/srv/cloud/data', {recursive: true});
	fs.mkdirSync('/srv/html/config', {recursive: true});
	fs.chmodSync('/srv/cloud/data', 0o700);
	const bind = (Source, Destination) => ({Type: 'bind', Source, Destination});
	const pretend = (list) => {
		const lines = list.map(([name, image, project, mounts]) => [`/${name}`, image, project, mounts].map((v) => JSON.stringify(v)).join('\t'));
		fs.writeFileSync('/ctl/docker', `#!/bin/sh\n[ "$1" = ps ] && { echo abc; exit; }\ncat <<'END'\n${lines.join('\n')}\nEND\n`);
	};
	pretend([
		['immich_server', 'ghcr.io/immich-app/immich-server:v4', 'immich', [bind(root, '/data'), bind('/mnt/old photos', '/mnt/old'), bind('/etc/localtime', '/etc/localtime')]],
		['nc-cron', 'my-nextcloud:apache', 'nc', [bind('/srv/html', '/var/www/html'), bind('/srv/cloud/data', '/var/www/html/data')]],
		['nc-app', 'my-nextcloud:apache', 'nc', [bind('/srv/html', '/var/www/html'), bind('/srv/cloud/data', '/var/www/html/data')]],
		['nc-push', 'my-nextcloud:apache', 'nc', [bind('/srv/html', '/var/www/html')]],
		['nc-db', 'mariadb:11', 'nc', [bind('/srv/db', '/var/lib/mysql')]],
		['other-db', 'postgres:16', 'other', []],
	]);
	await sleep(1500);
	const viaDocker = await find('immich');
	ok('finds Immich through Docker, and mentions photos kept elsewhere', viaDocker.length === 1 && viaDocker[0].paths.join() === root && viaDocker[0].also.join() === '/mnt/old photos', viaDocker);
	const cloud = await find('nextcloud');
	ok('finds Nextcloud once, with data and config', cloud.length === 1 && cloud[0].paths.join() === '/srv/cloud/data,/srv/html/config', cloud);
	ok('suggests the right database command, without its password', /^docker exec nc-db sh -c /.test(cloud[0]?.dump) && cloud[0].dump.includes('$MYSQL_ROOT_PASSWORD'), cloud);
	ok('warns about a folder it cannot read', cloud[0]?.closed.join() === '/srv/cloud/data', cloud);
	pretend([['nc $(touch /srv/pwned)', 'nextcloud', '', [bind("/srv/x'; touch /srv/pwned; '", '/var/www/html')]], ['nextcloud-db;id', 'mysql:8', '', []]]);
	await sleep(1500);
	const nasty = await find('nextcloud');
	ok('strange names cannot run commands', !fs.existsSync('/srv/pwned') && nasty.length === 1 && nasty[0].dump === '' && nasty[0].closed.length === 2, nasty);
	fs.rmSync('/ctl/docker');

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
	finish();
})().catch((e) => (console.error(e), process.exit(2)));
