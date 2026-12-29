// Fills the app with example data, to look at the pages: KEEP the app from compose.yml running, then run this in "tests"
const {fs, crypto, call, state, sleep, done, again} = require('./helpers');
(async () => {
	for (let i = 0; i < 40 && (await call('POST', '/api/login', {password: 'app-password-1'}).catch(() => ({}))).status !== 200; i++) await sleep(500);
	for (const d of ['upload/2026/08', 'library', 'profile', 'backups', 'thumbs', 'encoded-video']) fs.mkdirSync(`/srv/immich/${d}`, {recursive: true});
	for (let i = 1; i < 9; i++) fs.writeFileSync(`/srv/immich/upload/2026/08/holiday-${i}.jpg`, crypto.randomBytes(2400000));
	for (const f of ['library/a', 'profile/me.png', 'backups/immich-db-backup.sql.gz']) fs.writeFileSync(`/srv/immich/${f}`, 'x');
	fs.writeFileSync('/ctl/key.pub', `restrict,port-forwarding ${(await state()).key}\n`);
	if (process.env.FULL !== '1') return console.log('ready');
	let scan;
	for (let i = 0; i < 40 && scan?.status !== 200; i++) (scan = await call('POST', '/api/servers/scan', {host: 'host', port: 22})), await sleep(500);
	const server = (await call('POST', '/api/servers', {name: 'Home server', host: 'host', port: 22, user: 'me', hostKey: scan.body.hostKey})).body.id;
	await sleep(1000);
	const base = {source: {type: 'server', serverId: server}, destination: {type: 'umbrel'}, excludes: [], schedule: {every: 'week', weekday: 0, hour: 4, minute: 0, tz: 'Europe/Zurich'}, keep: 'all', runNow: true, encrypted: true, password: 'demo-password-1'};
	const photos = (await call('POST', '/api/plans', {...base, name: 'Immich photos', kind: 'immich', paths: ['/srv/immich'], keepPassword: 'memory'})).body.id;
	await done(photos);
	for (let i = 0; i < 3; i++) fs.writeFileSync(`/srv/immich/upload/2026/08/new-${i}.jpg`, crypto.randomBytes(900000)), await again(photos);
	const documents = (await call('POST', '/api/plans', {...base, name: 'Documents', kind: 'custom', paths: ['/srv/nope']})).body.id;
	await done(documents);
	console.log('ready');
})();
