// Everything the browser sends goes through here before it is stored or reaches a command line.
class Invalid extends Error {}
const fail = (message) => {
	throw new Invalid(message);
};
exports.Invalid = Invalid;

const text = (value, label, max = 200) => {
	if (typeof value !== 'string' || !value.trim() || value.length > max || /[\0\r\n]/.test(value)) fail(`${label} is missing or not valid.`);
	return value.trim();
};
const whole = (value, label, min, max) => {
	if (!Number.isInteger(value) || value < min || value > max) fail(`${label} is not valid.`);
	return value;
};
const absolute = (value, label = 'Folder') => {
	const path = text(value, label, 1000);
	if (!path.startsWith('/') || path.split('/').includes('..')) fail(`${label} must be a full path, starting with /.`);
	return path.length > 1 ? path.replace(/\/+$/, '') || '/' : path;
};
exports.absolute = absolute;
exports.name = (value) => text(value, 'Name', 60);

exports.address = (body) => {
	const host = text(body.host, 'Address', 253);
	if (!/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(host)) fail('Enter an IP address or a host name, without http://.');
	return {host, port: whole(body.port, 'SSH port', 1, 65535)};
};

exports.server = (body) => {
	const user = text(body.user, 'User', 32);
	if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(user)) fail('User is not valid.');
	const hostKey = text(body.hostKey, 'Server identity', 2000);
	if (!/^[a-z0-9-]+ [A-Za-z0-9+/=]+$/.test(hostKey)) fail('Server identity is not valid.');
	return {name: text(body.name, 'Name', 60), ...exports.address(body), user, hostKey};
};

exports.zone = (value) => {
	try {
		new Intl.DateTimeFormat('en-US', {timeZone: text(value, 'Time zone', 60)});
		return value;
	} catch {
		return fail('Time zone is not valid.');
	}
};

exports.plan = (body, servers) => {
	const end = (value, label) => {
		if (value?.type === 'umbrel') return {type: 'umbrel'};
		if (value?.type !== 'server' || !servers.some((s) => s.id === value.serverId)) fail(`Choose the ${label}.`);
		return {type: 'server', serverId: value.serverId};
	};
	const source = end(body.source, 'computer to back up');
	const destination = end(body.destination, 'place to keep the backups');
	if (source.type === destination.type) fail('One side has to be this device: back up a server to it, or back it up to a server.');
	if (destination.type === 'server') destination.path = absolute(body.destination.path, 'Destination folder');

	const list = (value, label, check) => {
		if (!Array.isArray(value) || value.length > 50) fail(`${label} are not valid.`);
		return [...new Set(value.map(check))];
	};
	const paths = list(body.paths, 'Folders', (p) => absolute(p));
	if (!paths.length) fail('Add at least one folder.');
	const excludes = list(body.excludes ?? [], 'Folders to skip', (p) => text(p, 'Folder to skip', 1000));

	let dump = '';
	if (body.dump) {
		if (source.type !== 'server') fail('A database command only works on a server.');
		dump = text(body.dump, 'Database command', 2000);
	}

	const s = body.schedule ?? {};
	if (!['day', 'week'].includes(s.every)) fail('Choose how often to back up.');
	exports.zone(s.tz);
	const schedule = {every: s.every, weekday: whole(s.weekday ?? 0, 'Day', 0, 6), hour: whole(s.hour, 'Hour', 0, 23), minute: whole(s.minute, 'Minute', 0, 59), tz: s.tz};
	if (!['all', 'smart'].includes(body.keep)) fail('Choose how many backups to keep.');
	return {name: text(body.name, 'Name', 60), kind: ['immich', 'nextcloud', 'umbrel', 'custom'].includes(body.kind) ? body.kind : 'custom', source, destination, paths, excludes, dump, schedule, keep: body.keep};
};

exports.program = (value) => {
	if (!['immich', 'nextcloud'].includes(value)) fail('This program cannot be found by itself.');
	return value;
};

exports.keepPassword = (value) => {
	if (!['device', 'memory', 'server'].includes(value)) fail('Choose where to keep the password.');
	return value;
};

exports.password = (value) => {
	if (typeof value !== 'string' || value.length < 10 || value.length > 200 || /[\0\r\n]/.test(value)) fail('Use a password with at least 10 characters.');
	return value;
};
