// Runs restic. Servers are reached over SSH, and restic runs there with a private tunnel back to a
// repository server that only lives during the backup and only accepts new data (append-only).
const {spawn} = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const DATA = process.env.DATA_DIR || '/data';
const REPOS = process.env.REPOS_DIR || '/repos';
const LOCAL_FILES = '/umbrel-files';
const KEY = path.join(DATA, 'ssh', 'id_ed25519');
const KNOWN = path.join(DATA, 'ssh', 'known_hosts');
const BINARIES = '/opt/restic';
const REMOTE_DIR = '.cache/backup-station';
const BASE_ENV = {PATH: process.env.PATH, HOME: '/tmp', LANG: 'C.UTF-8', RESTIC_CACHE_DIR: path.join(DATA, 'cache')};

class Problem extends Error {}
exports.Problem = Problem;

const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
exports.quote = quote;

// Runs a command. Output lines go to onLine/onError as they arrive; the last part is also returned.
function run(command, args, {env, input, onLine, onError, job, timeout} = {}) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, {env: env ?? BASE_ENV, stdio: ['pipe', 'pipe', 'pipe']});
		if (job) job.child = child;
		const timer = timeout && setTimeout(() => child.kill('SIGKILL'), timeout);
		const collect = (stream, handler) => {
			let tail = '';
			let buffer = '';
			stream.setEncoding('utf8');
			stream.on('data', (data) => {
				tail = (tail + data).slice(handler ? -200000 : -20000000);
				if (!handler) return;
				buffer += data;
				const lines = buffer.split('\n');
				buffer = lines.pop();
				lines.forEach(handler);
			});
			stream.on('end', () => handler && buffer && handler(buffer));
			return () => tail;
		};
		const out = collect(child.stdout, onLine);
		const err = collect(child.stderr, onError);
		child.stdin.on('error', () => {});
		if (input?.pipe) input.pipe(child.stdin);
		else child.stdin.end(input ?? '');
		child.on('error', reject);
		child.on('close', (code) => {
			clearTimeout(timer);
			if (job) job.child = null;
			resolve({code: code ?? -1, out: out(), err: err()});
		});
	});
}
exports.run = run;

const lastLine = (value) => value.trim().split('\n').filter(Boolean).pop() ?? '';

// --- SSH -----------------------------------------------------------------------------------------

exports.setup = async (state) => {
	await fsp.mkdir(path.dirname(KEY), {recursive: true, mode: 0o700});
	if (!fs.existsSync(KEY)) await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'backup-station', '-f', KEY]);
	await exports.saveHosts(state);
};
exports.publicKey = async () => (await fsp.readFile(`${KEY}.pub`, 'utf8')).trim();
exports.saveHosts = (state) => fsp.writeFile(KNOWN, state.servers.map((s) => `${s.id} ${s.hostKey}\n`).join(''), {mode: 0o600});

const sshArgs = (server, extra = []) => [
	'-F', '/dev/null', '-T', '-i', KEY,
	...['IdentitiesOnly=yes', 'BatchMode=yes', 'ConnectTimeout=15', 'ServerAliveInterval=30', 'ServerAliveCountMax=4', 'StrictHostKeyChecking=yes', `UserKnownHostsFile=${KNOWN}`, `HostKeyAlias=${server.id}`, 'LogLevel=ERROR', ...extra].flatMap((o) => ['-o', o]),
	'-p', String(server.port), `${server.user}@${server.host}`,
];

function sshProblem(server, result) {
	const text = result.err;
	if (/Host key verification failed|IDENTIFICATION HAS CHANGED/.test(text)) return new Problem(`${server.name} answered with a different identity than before. If you did not reinstall it, do not continue.`);
	if (/Permission denied/.test(text)) return new Problem(`${server.name} did not accept the key of this app. Add the key shown in Servers to that user.`);
	if (/timed out|No route|refused|resolve/i.test(text)) return new Problem(`Could not reach ${server.name}. Check that it is on and the address is right.`);
	return new Problem(`${server.name}: ${lastLine(text) || 'the connection failed'}`);
}

// Runs a shell script on a server. The script travels through stdin, so nothing in it shows in the process list.
async function remote(server, script, options = {}) {
	const {ssh = [], forward = [], ...rest} = options;
	const args = sshArgs(server, ssh);
	const result = await run('ssh', [...args.slice(0, -1), ...forward, args.at(-1), 'sh', '-s'], {input: script, timeout: 60000, ...rest});
	if (result.code === 255) throw sshProblem(server, result);
	return result;
}

exports.remote = remote;

exports.scan = async ({host, port}) => {
	for (const type of ['ed25519', 'ecdsa', 'rsa']) {
		const {out} = await run('ssh-keyscan', ['-T', '8', '-p', String(port), '-t', type, host], {timeout: 12000});
		const line = out.split('\n').find((l) => l && !l.startsWith('#'));
		if (!line) continue;
		const hostKey = line.split(' ').slice(1, 3).join(' ');
		const print = await run('ssh-keygen', ['-lf', '-'], {input: `host ${hostKey}\n`});
		return {hostKey, fingerprint: print.out.split(' ')[1]};
	}
	throw new Problem('No SSH server answered at this address. Check the address, the port and that SSH is turned on.');
};

const ARCHES = {x86_64: 'amd64', amd64: 'amd64', aarch64: 'arm64', arm64: 'arm64'};
exports.test = async (server) => {
	const result = await remote(server, 'uname -sm; id -un');
	const [system, user] = result.out.trim().split('\n');
	const [os, arch] = (system ?? '').split(' ');
	if (os !== 'Linux' || !ARCHES[arch]) throw new Problem(`${server.name} is not supported: ${system || 'unknown system'}. Only 64-bit Linux works for now.`);
	return {arch: ARCHES[arch], user};
};

exports.folders = async (server, folder) => {
	if (!server) {
		const full = path.join(LOCAL_FILES, folder);
		const entries = await fsp.readdir(full, {withFileTypes: true}).catch(() => null);
		if (!entries) throw new Problem('No folder is shared with this app yet. In umbrelOS, right-click this app, open its settings and choose the folder.');
		return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
	}
	const result = await remote(server, `cd ${quote(folder)} && ls -1Ap | grep '/$' | head -500 || true`);
	if (/can't cd|cannot|denied|No such/i.test(result.err)) throw new Problem(`The user ${server.user} cannot open ${folder} on ${server.name}.`);
	return result.out.split('\n').filter(Boolean).map((l) => l.slice(0, -1)).sort();
};

const sums = {};
const checksum = async (arch) => (sums[arch] ??= crypto.createHash('sha256').update(await fsp.readFile(path.join(BINARIES, arch))).digest('hex'));

// Puts this app's restic on the server, in the user's own cache folder. Nothing is installed.
async function installRestic(server, arch, job) {
	const sum = await checksum(arch);
	const check = `cd "$HOME" && [ "$(sha256sum ${REMOTE_DIR}/restic 2>/dev/null | cut -d' ' -f1)" = ${sum} ] && echo same`;
	if ((await remote(server, check)).out.trim() === 'same') return;
	const upload = `cd "$HOME" && umask 077 && mkdir -p ${REMOTE_DIR} && cat > ${REMOTE_DIR}/restic.new && chmod 700 ${REMOTE_DIR}/restic.new && mv ${REMOTE_DIR}/restic.new ${REMOTE_DIR}/restic`;
	const result = await run('ssh', [...sshArgs(server), upload], {input: fs.createReadStream(path.join(BINARIES, arch)), timeout: 600000, job});
	if (result.code === 255) throw sshProblem(server, result);
	if ((await remote(server, check)).out.trim() !== 'same') throw new Problem(`Could not copy restic to ${server.name}: ${lastLine(result.err) || 'the file did not arrive complete'}`);
}

// --- Repositories --------------------------------------------------------------------------------

// Passwords of the backups that ask for it after every restart. They are never written to disk.
const passwords = new Map();
exports.passwords = passwords;
exports.locked = (plan) => plan.encrypted && !plan.password && !passwords.has(plan.id);
const secret = (plan) => {
	if (!plan.encrypted) return {env: {}, args: ['--insecure-no-password']};
	if (exports.locked(plan)) throw new Problem('This backup is locked. Enter its password first.');
	return {env: {RESTIC_PASSWORD: plan.password ?? passwords.get(plan.id)}, args: []};
};
// Says if a typed password is right without keeping it. As slow to guess as the password of the backups themselves.
const stretch = (password, salt) => new Promise((resolve, reject) => crypto.scrypt(password, salt, 32, {N: 32768, r: 8, p: 1, maxmem: 67108864}, (error, key) => (error ? reject(error) : resolve(key))));
exports.verifier = async (password) => {
	const salt = crypto.randomBytes(16).toString('hex');
	return {salt, hash: (await stretch(password, salt)).toString('hex')};
};
exports.matches = async (password, verifier) => crypto.timingSafeEqual(await stretch(password, verifier.salt), Buffer.from(verifier.hash, 'hex'));
// A password can also live on another server. It is read into memory when needed, never written here.
const FILE = (id) => `"$HOME/.config/backup-station/${id}.password"`;
exports.savePassword = async (server, id, password) => {
	const result = await remote(server, `umask 077; mkdir -p "$HOME/.config/backup-station" && printf %s ${quote(password)} > ${FILE(id)}\n`);
	if (result.code !== 0 || (await exports.loadPassword(server, id)) !== password) throw new Problem(`Could not save the password on ${server.name}: ${lastLine(result.err) || 'it did not arrive complete'}`);
};
exports.loadPassword = async (server, id) => {
	const result = await remote(server, `cat ${FILE(id)}`, {timeout: 30000});
	if (result.code !== 0) throw new Problem(`The password is no longer on ${server.name}.`);
	return result.out;
};
exports.dropPassword = (server, id) => remote(server, `rm -f ${FILE(id)}`, {timeout: 30000});
// Memory can be written to a swap file on the disk, unless the container is not allowed to use one
exports.noSwap = () => fsp.readFile('/sys/fs/cgroup/memory.swap.max', 'utf8').then((v) => v.trim() === '0', () => false);
const localRepo = (plan) => path.join(REPOS, plan.id);

// How this container opens the repository of a plan: straight from disk, or over SFTP on a server
function access(plan, state) {
	const {env, args} = secret(plan);
	if (plan.destination.type === 'umbrel') return {env: {...BASE_ENV, ...env, RESTIC_REPOSITORY: localRepo(plan)}, args};
	const server = state.servers.find((s) => s.id === plan.destination.serverId);
	const command = ['ssh', ...sshArgs(server), '-s', 'sftp'].join(' ');
	return {env: {...BASE_ENV, ...env, RESTIC_REPOSITORY: `sftp:${server.user}@${server.host}:${plan.destination.path}`}, args: [...args, '-o', `sftp.command=${command}`]};
}

async function restic(plan, state, args, options = {}) {
	const open = access(plan, state);
	return run('restic', [...open.args, ...args], {...options, env: open.env});
}

function resticProblem(result, doing) {
	if (result.code === 12) return new Problem('The backup password is wrong for these backups.');
	if (result.code === 11) return new Problem('These backups are in use by another program. Try again later.');
	let message = lastLine(result.err);
	try {
		const parsed = JSON.parse(message);
		message = parsed.message ?? parsed.error?.message ?? message;
	} catch {}
	return new Problem(`${doing}: ${message.replace(/^Fatal: /, '') || `restic stopped with code ${result.code}`}`);
}

async function prepare(plan, state, job) {
	const found = await restic(plan, state, ['cat', 'config'], {job, timeout: 120000});
	if (found.code === 0) return;
	if (found.code !== 10) throw resticProblem(found, 'Could not open the backups');
	// Never start over silently: a missing repository usually means a missing disk
	if (plan.initialized) throw new Problem('The folder with the previous backups is missing. Check that its disk is connected.');
	const created = await restic(plan, state, ['init'], {job, timeout: 120000});
	if (created.code !== 0) throw resticProblem(created, 'Could not create the place for the backups');
}

// --- Backup --------------------------------------------------------------------------------------

const backupArgs = (plan) => ['backup', '--json', '--tag', plan.id, '--group-by', 'tags', ...plan.excludes.flatMap((e) => ['--exclude', e])];

function follow(job) {
	const seen = {summary: null, errors: 0, firstError: ''};
	return {
		seen,
		onLine(line) {
			let message;
			try {
				message = JSON.parse(line);
			} catch {
				return;
			}
			if (message.message_type === 'status') job.progress = {percent: message.percent_done ?? 0, files: message.files_done ?? 0, totalFiles: message.total_files ?? 0, bytes: message.bytes_done ?? 0, totalBytes: message.total_bytes ?? 0};
			if (message.message_type === 'summary') seen.summary = message;
		},
		onError(line) {
			try {
				const message = JSON.parse(line);
				if (message.message_type !== 'error') return;
				seen.errors++;
				seen.firstError ||= message.item || message.error?.message || '';
			} catch {}
		},
	};
}

const EXIT = {90: 'The database command failed', 91: 'A folder to back up is missing', 92: 'A folder to back up is empty'};

async function fromServer(plan, server, job) {
	const {arch} = await exports.test(server);
	job.phase = 'Preparing the server';
	await installRestic(server, arch, job);

	const port = 20000 + crypto.randomInt(20000);
	const remotePort = 40000 + crypto.randomInt(20000);
	const token = crypto.randomBytes(24).toString('hex');
	const users = path.join(DATA, 'htpasswd');
	await fsp.writeFile(users, `${plan.id}:{SHA}${crypto.createHash('sha1').update(token).digest('base64')}\n`, {mode: 0o600});
	const store = spawn('rest-server', ['--path', REPOS, '--listen', `127.0.0.1:${port}`, '--htpasswd-file', users, '--private-repos', '--append-only'], {env: BASE_ENV, stdio: ['ignore', 'ignore', 'pipe']});
	let storeError = '';
	store.on('error', (error) => (storeError = error.message));
	store.stderr.on('data', (data) => (storeError = (storeError + data).slice(-2000)));

	try {
		await waitFor(port, () => storeError);
		const {env, args} = secret(plan);
		const variables = {...env, RESTIC_REPOSITORY: `rest:http://127.0.0.1:${remotePort}/${plan.id}/`, RESTIC_REST_USERNAME: plan.id, RESTIC_REST_PASSWORD: token, RESTIC_PROGRESS_FPS: '1'};
		const dump = `dump-${plan.id}`;
		const script = [
			'set -u; umask 077; cd "$HOME" || exit 1',
			`D="$HOME/${REMOTE_DIR}"; export RESTIC_CACHE_DIR="$D/cache"`,
			...Object.entries(variables).map(([name, value]) => `export ${name}=${quote(value)}`),
			...plan.paths.flatMap((p) => [`[ -e ${quote(p)} ] || { echo ${quote(p)} >&2; exit 91; }`, `[ ! -d ${quote(p)} ] || [ -n "$(ls -A ${quote(p)} | head -n 1)" ] || { echo ${quote(p)} >&2; exit 92; }`]),
			...(plan.dump ? [
				`trap 'rm -rf "$D/${dump}"' EXIT; trap 'exit 1' HUP INT TERM; mkdir -p "$D/${dump}"`,
				`( unset ${Object.keys(variables).join(' ')}; sh -c ${quote(plan.dump)} ) < /dev/null > "$D/${dump}/database.sql" || exit 90`,
				`[ -s "$D/${dump}/database.sql" ] || { echo "it wrote nothing" >&2; exit 90; }`,
			] : []),
			'N="nice -n 15"; command -v ionice >/dev/null 2>&1 && N="$N ionice -c 3"',
			`$N "$D/restic" ${[...args, ...backupArgs(plan)].map(quote).join(' ')} --host ${quote(server.name)} -- ${plan.paths.map(quote).join(' ')}${plan.dump ? ` "$D/${dump}"` : ''} < /dev/null`,
		].join('\n');
		job.phase = plan.dump ? 'Saving the database and copying files' : 'Copying files';
		const watch = follow(job);
		const result = await remote(server, script + '\n', {ssh: ['ExitOnForwardFailure=yes'], forward: ['-R', `127.0.0.1:${remotePort}:127.0.0.1:${port}`], timeout: 0, job, ...watch});
		if (EXIT[result.code]) throw new Problem(`${EXIT[result.code]}: ${lastLine(result.err)}`);
		return {result, seen: watch.seen};
	} finally {
		store.kill('SIGTERM');
		await fsp.rm(users, {force: true});
	}
}

async function waitFor(port, error) {
	for (let i = 0; i < 50; i++) {
		const up = await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false);
		if (up) return;
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Problem(`The backup receiver did not start: ${lastLine(error())}`);
}

async function fromHere(plan, state, job) {
	for (const p of plan.paths) {
		const entries = await fsp.readdir(path.join(LOCAL_FILES, p)).catch(() => null);
		if (!entries) throw new Problem(`A folder to back up is missing: ${p}. Check the folder shared with this app in umbrelOS.`);
		if (!entries.length) throw new Problem(`A folder to back up is empty: ${p}`);
	}
	job.phase = 'Copying files';
	const watch = follow(job);
	const open = access(plan, state);
	const result = await run('restic', [...open.args, ...backupArgs(plan), '--host', 'umbrel', '--', ...plan.paths.map((p) => path.join(LOCAL_FILES, p))], {env: {...open.env, RESTIC_PROGRESS_FPS: '1'}, job, ...watch});
	return {result, seen: watch.seen};
}

exports.backup = async (plan, state, job, save) => {
	const stopped = () => {
		if (job.cancelled) throw new Problem('Stopped by you.');
	};
	job.phase = 'Opening the backups';
	// Only one job runs at a time and nobody else writes to the folder of this app, so a lock found there was
	// left by an interrupted backup. On a server others could be using it: only locks of dead programs go.
	const here = plan.destination.type === 'umbrel';
	if (plan.initialized || here) await restic(plan, state, ['unlock', ...(here ? ['--remove-all'] : [])], {job, timeout: 120000});
	await prepare(plan, state, job);
	plan.initialized = true;
	// Saved at once: the device may be turned off during the first, long backup
	await save();
	stopped();

	const {result, seen} = plan.source.type === 'server' ? await fromServer(plan, state.servers.find((s) => s.id === plan.source.serverId), job) : await fromHere(plan, state, job);
	stopped();
	// 3 = finished, but some files could not be read
	if (![0, 3].includes(result.code) || !seen.summary?.snapshot_id) throw resticProblem(result, 'The backup did not finish');

	job.progress = null;
	if (plan.keep === 'smart') {
		job.phase = 'Removing old backups';
		const forget = await restic(plan, state, ['forget', '--tag', plan.id, '--group-by', 'tags', '--keep-daily', '7', '--keep-weekly', '8', '--keep-monthly', '12', '--prune'], {job});
		stopped();
		if (forget.code !== 0) throw resticProblem(forget, 'The backup is safe, but old ones could not be removed');
	}
	job.phase = 'Checking the backups';
	const part = (Math.floor(Date.now() / 86400000) % 52) + 1;
	const check = await restic(plan, state, ['check', `--read-data-subset=${part}/52`], {job});
	stopped();
	if (check.code !== 0) throw resticProblem(check, 'The check found a problem in the backups');

	return {
		snapshot: seen.summary.snapshot_id.slice(0, 8),
		newFiles: seen.summary.files_new + seen.summary.files_changed,
		totalFiles: seen.summary.total_files_processed,
		totalBytes: seen.summary.total_bytes_processed,
		added: seen.summary.data_added_packed ?? seen.summary.data_added,
		unread: result.code === 3 ? Math.max(1, seen.errors) : 0,
		firstUnread: seen.firstError,
	};
};

exports.usage = async (plan) => {
	if (plan.destination.type !== 'umbrel') return null;
	let total = 0;
	const walk = async (folder) => {
		for (const entry of await fsp.readdir(folder, {withFileTypes: true}).catch(() => [])) {
			const full = path.join(folder, entry.name);
			if (entry.isDirectory()) await walk(full);
			else total += (await fsp.stat(full).catch(() => ({size: 0}))).size;
		}
	};
	await walk(localRepo(plan));
	return total;
};

// --- Browse and restore --------------------------------------------------------------------------

exports.snapshots = async (plan, state) => {
	const result = await restic(plan, state, ['snapshots', '--json', '--no-lock'], {timeout: 120000});
	if (result.code !== 0) throw resticProblem(result, 'Could not read the backups');
	return JSON.parse(result.out || '[]').map((s) => ({id: s.short_id, time: s.time, files: s.summary?.total_files_processed, bytes: s.summary?.total_bytes_processed})).reverse();
};

exports.files = async (plan, state, snapshot, folder) => {
	const found = [];
	let more = false;
	const result = await restic(plan, state, ['ls', '--json', '--no-lock', snapshot, folder], {
		timeout: 180000,
		onLine(line) {
			let node;
			try {
				node = JSON.parse(line);
			} catch {
				return;
			}
			if (!node.path || node.path === folder || path.posix.dirname(node.path) !== folder) return;
			if (found.length >= 5000) more = true;
			else found.push({name: node.name, path: node.path, type: node.type, size: node.size ?? 0, time: node.mtime});
		},
	});
	if (result.code !== 0) throw resticProblem(result, 'Could not open this folder');
	found.sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || a.name.localeCompare(b.name));
	return {files: found, more};
};

exports.download = (plan, state, snapshot, target, folder) => {
	const open = access(plan, state);
	return spawn('restic', [...open.args, 'dump', '--no-lock', ...(folder ? ['--archive', 'zip'] : []), snapshot, target], {env: open.env, stdio: ['ignore', 'pipe', 'pipe']});
};

exports.remove = async (plan) => {
	if (plan.destination.type === 'umbrel' && /^[a-f0-9]{12}$/.test(plan.id)) await fsp.rm(localRepo(plan), {recursive: true, force: true});
};
