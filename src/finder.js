// Finds where Immich and Nextcloud keep their files on a server, so nobody has to know the paths by heart.
// It only suggests: the person sees the folders and the command before anything is saved.
const engine = require('./engine');

const PLACES = '"$HOME" /srv /opt /mnt /media /data /home /DATA /var/www /volume1 /volume2';
const under = (path, folder) => (path === '/' ? `/${folder}` : `${path}/${folder}`);

// Asks Docker for names, images and folders only. The settings of a container hold passwords, so they are never requested.
const CONTAINERS = `PATH="$PATH:/usr/local/bin:/snap/bin"; ids=$(docker ps -q 2>/dev/null) && [ -n "$ids" ] && docker inspect --format '{{json .Name}}	{{json .Config.Image}}	{{json (index .Config.Labels "com.docker.compose.project")}}	{{json .Mounts}}' $ids 2>/dev/null || true`;
async function containers(server) {
	const {out} = await engine.remote(server, CONTAINERS, {timeout: 30000});
	return out.split('\n').filter(Boolean).flatMap((line) => {
		try {
			const [name, image, project, mounts] = line.split('\t').map((part) => JSON.parse(part));
			return [{name: name.replace(/^\//, ''), image, project: project ?? '', mounts: (mounts ?? []).filter((m) => m.Source?.startsWith('/') && m.Destination)}];
		} catch {
			return [];
		}
	});
}
const mounted = (container, ...places) => container.mounts.find((m) => places.includes(m.Destination))?.Source;

function immich(all) {
	return all.filter((c) => /immich-server|imagegenius\/immich|immich.*server/i.test(`${c.image} ${c.name}`)).flatMap((c) => {
		const base = c.mounts.find((m) => ['/data', '/usr/src/app/upload', '/photos'].includes(m.Destination));
		if (!base) return [];
		// Parts of the library can be on other disks. Libraries added from outside are only mentioned.
		const parts = c.mounts.filter((m) => m.Destination.startsWith(`${base.Destination}/`) && !/\/(thumbs|encoded-video)$/.test(m.Destination)).map((m) => m.Source);
		const also = c.mounts.filter((m) => m !== base && !m.Destination.startsWith(`${base.Destination}/`) && !/^\/(etc|dev|cache|config|run|var|usr|tmp|sys|proc)(\/|$)/.test(m.Destination)).map((m) => m.Source);
		return [{paths: [base.Source, ...parts], skip: ['thumbs', 'encoded-video'].map((f) => under(base.Source, f)), also, dump: ''}];
	});
}

// The passwords stay inside the database container: its own shell fills them in
function dumpOf(all, app) {
	const db = all.find((c) => /(^|\/)[^/]*(mariadb|mysql|postgres)/i.test(c.image) && (app.project ? c.project === app.project : /nextcloud/i.test(c.name)));
	if (!db || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(db.name)) return '';
	if (/postgres/i.test(db.image)) return `docker exec ${db.name} sh -c 'pg_dump -U "$POSTGRES_USER" "\${POSTGRES_DB:-$POSTGRES_USER}"'`;
	return `docker exec ${db.name} sh -c '$(command -v mariadb-dump || command -v mysqldump) --single-transaction -u root -p"\${MARIADB_ROOT_PASSWORD:-$MYSQL_ROOT_PASSWORD}" "\${MARIADB_DATABASE:-\${MYSQL_DATABASE:-nextcloud}}"'`;
}

function nextcloud(all) {
	const found = all.filter((c) => /nextcloud/i.test(`${c.image} ${c.name}`)).flatMap((c) => {
		// The linuxserver image has its own layout
		if (/linuxserver/i.test(c.image) && mounted(c, '/data') && mounted(c, '/config')) return [{paths: [mounted(c, '/data'), mounted(c, '/config')], skip: [], also: [], dump: dumpOf(all, c)}];
		const html = mounted(c, '/var/www/html');
		const own = mounted(c, '/var/www/html/data', '/mnt/ncdata');
		const data = own ?? (html && under(html, 'data'));
		const config = mounted(c, '/var/www/html/config') ?? (html && under(html, 'config'));
		return data && config ? [{paths: [data, config], skip: [], also: [], dump: dumpOf(all, c), sure: Boolean(own)}] : [];
	});
	// Helpers of the same Nextcloud, such as notify_push, may not mount the data. The container that does knows better.
	return found.filter((f) => f.sure !== false || !found.some((g) => g.sure && g.paths[1] === f.paths[1])).map(({sure, ...f}) => f);
}

// Without Docker: folders with the shape these programs always give them
const SHAPES = {
	immich: `-type d -name encoded-video`,
	nextcloud: `-type f \\( -name .ncdata -o -name .ocdata \\)`,
};
async function byShape(server, kind) {
	const {out} = await engine.remote(server, `timeout 25 find ${PLACES} -maxdepth 6 ${SHAPES[kind]} 2>/dev/null | head -20 | while IFS= read -r hit; do
	base=\${hit%/*}
	${kind === 'immich' ? '[ -d "$base/upload" ] && [ -d "$base/thumbs" ] && printf "%s\\n" "$base"' : 'if [ -f "\${base%/*}/config/config.php" ] || [ -d "\${base%/*}/config" ]; then printf "%s\\t%s\\n" "$base" "\${base%/*}/config"; else printf "%s\\n" "$base"; fi'}
done; true`, {timeout: 40000});
	return out.split('\n').filter((l) => l.startsWith('/')).map((line) => {
		const paths = line.split('\t');
		return {paths, skip: kind === 'immich' ? ['thumbs', 'encoded-video'].map((f) => under(paths[0], f)) : [], also: [], dump: ''};
	});
}

// Which of these folders are missing, or closed to this user. Looks one level down, where most surprises are.
async function trouble(server, paths) {
	const script = paths.map((path, i) => {
		const p = engine.quote(path);
		return `if [ ! -r ${p} ] || [ ! -x ${p} ]; then if [ -e ${p} ]; then echo "${i} closed"; else echo "${i} missing"; fi; else for f in ${p}/* ${p}/.[!.]*; do if [ -e "$f" ] && [ ! -r "$f" ]; then echo "${i} closed"; break; fi; done; fi`;
	}).join('\n');
	const {out} = await engine.remote(server, `${script}\ntrue`, {timeout: 30000});
	return new Map(out.split('\n').filter(Boolean).map((l) => l.split(' ')).map(([i, why]) => [paths[i], why]));
}

exports.find = async (server, kind) => {
	const all = await containers(server);
	let found = kind === 'immich' ? immich(all) : nextcloud(all);
	if (!found.length) found = await byShape(server, kind);
	// Several containers of one program share the same folders. The one that knows its database wins.
	const unique = new Map();
	for (const one of found) {
		one.paths = [...new Set(one.paths)];
		const key = one.paths.join('\0');
		if (!unique.has(key) || (!unique.get(key).dump && one.dump)) unique.set(key, one);
	}
	found = [...unique.values()].slice(0, 5);
	if (!found.length) return [];
	const bad = await trouble(server, [...new Set(found.flatMap((f) => f.paths))]);
	return found.map((f) => ({...f, closed: f.paths.filter((p) => bad.has(p))}));
};
