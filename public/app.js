'use strict';
const root = document.getElementById('app');
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
let data = null;
let view = {name: 'home'};
let timer;

// Builds an element. Text always goes in as text, never as HTML.
function h(tag, props = {}, ...children) {
	const [name, ...classes] = tag.split('.');
	const element = document.createElement(name);
	if (classes.length) element.className = classes.join(' ');
	for (const [key, value] of Object.entries(props ?? {})) {
		if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
		else if (key in element && typeof value !== 'string') element[key] = value;
		else if (value !== null && value !== undefined) element.setAttribute(key, value);
	}
	element.append(...children.flat(9).filter((c) => c !== null && c !== undefined && c !== false));
	return element;
}

async function api(method, url, body) {
	const response = await fetch(url, {method, headers: method === 'GET' ? {} : {'content-type': 'application/json'}, body: method === 'GET' ? undefined : JSON.stringify(body ?? {})});
	const result = await response.json().catch(() => ({error: 'The app did not answer. Try again.'}));
	if (response.status === 401 && url !== '/api/login') {
		showLogin(false);
		throw new Error('Sign in again.');
	}
	if (!response.ok) throw new Error(result.error);
	return result;
}

const size = (bytes) => {
	if (bytes === null || bytes === undefined) return 'Not known';
	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	let unit = 0;
	while (bytes >= 1000 && unit < 4) (bytes /= 1000), unit++;
	return `${bytes.toFixed(unit > 1 && bytes < 100 ? 1 : 0)} ${units[unit]}`;
};
const count = (number) => (number ?? 0).toLocaleString('en-GB');
const when = (time) => new Date(time).toLocaleString('en-GB', {weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'});
const ago = (time) => {
	const minutes = Math.round((Date.now() - time) / 60000);
	if (minutes < 1) return 'Just now';
	if (minutes < 60) return `${minutes} min ago`;
	if (minutes < 2880) return `${Math.round(minutes / 60)} h ago`;
	return `${Math.round(minutes / 1440)} days ago`;
};
const place = (end) => (end.type === 'umbrel' ? 'This device' : data.servers.find((s) => s.id === end.serverId)?.name ?? 'Removed server');

// Runs an action from a button: shows it is busy and puts a failure next to it
const action = (error, work) => async (event) => {
	event.preventDefault();
	const button = event.submitter ?? event.currentTarget;
	button.disabled = true;
	error.textContent = '';
	try {
		await work(event);
	} catch (problem) {
		error.textContent = problem.message;
	} finally {
		button.disabled = false;
	}
};

const field = (label, input, help) => {
	input.id ||= `f${Math.random().toString(36).slice(2)}`;
	return h('div.field', {}, h('label', {for: input.id}, label), input, help && h('p.muted.small', {}, help));
};
const choice = (name, value, title, text, checked, change) => h('label.choice', {}, h('input', {type: 'radio', name, value, checked, onchange: change}), h('span', {}, h('b', {}, title), h('span.muted.small', {}, text)));

function dialog(...content) {
	const box = h('dialog', {onclose: () => box.remove()}, ...content);
	document.body.append(box);
	box.showModal();
	return box;
}

function go(name, extra = {}) {
	view = {name, ...extra};
	render();
	scrollTo(0, 0);
}

function shell(...content) {
	const tab = (name, label) => h('button', {'aria-current': view.name === name ? 'page' : null, onclick: () => go(name)}, label);
	root.replaceChildren(h('main', {}, h('header', {}, h('img', {src: '/icon.svg', alt: ''}), h('strong', {}, 'Backup Station'), h('nav', {}, tab('home', 'Backups'), tab('servers', 'Servers'))), ...content));
}

// --- Sign-in -------------------------------------------------------------------------------------

function showLogin(firstRun) {
	clearTimeout(timer);
	const password = h('input', {type: 'password', autocomplete: firstRun ? 'new-password' : 'current-password', required: true, autofocus: true});
	const error = h('p.error', {role: 'alert'});
	const submit = action(error, async () => {
		await api('POST', '/api/login', {password: password.value});
		await refresh();
		go('home');
	});
	root.replaceChildren(h('main', {}, h('form.card.center', {onsubmit: submit}, h('img', {src: '/icon.svg', alt: ''}), h('h1', {}, 'Backup Station'),
		h('p.muted', {}, firstRun ? 'Choose a password for this page.' : 'Enter the password of this app. Umbrel shows it when you open the app.'), field('Password', password), error, h('button.primary', {}, firstRun ? 'Save password' : 'Sign in'))));
	password.focus();
}

// --- Backups -------------------------------------------------------------------------------------

function status(plan) {
	if (data.job?.planId === plan.id) return ['Running', 'good'];
	if (data.queue.includes(plan.id)) return ['Waiting', 'muted'];
	const last = plan.runs[0];
	if (!last) return ['Not run yet', 'muted'];
	if (last.status === 'failed') return ['Failed', 'bad'];
	if (last.status === 'stopped') return ['Stopped', 'warn'];
	const late = Date.now() - plan.lastGood > (plan.schedule.every === 'day' ? 2 : 8) * 86400000;
	if (late) return ['Late', 'bad'];
	return last.status === 'partial' ? ['Some files missing', 'warn'] : ['Up to date', 'good'];
}

function planCard(plan) {
	const [label, tone] = status(plan);
	const running = data.job?.planId === plan.id;
	const last = plan.runs[0];
	const error = h('p.error', {role: 'alert'});
	const act = (path) => action(error, async () => {
		await api('POST', `/api/plans/${plan.id}/${path}`);
		await refresh();
		render();
	});
	const progress = data.job?.progress;
	return h('section.card', {},
		h('div.row.spread', {}, h('h2', {}, plan.name), h(`span.state.${tone}`, {}, label)),
		h('p.muted.small', {}, `${place(plan.source)} to ${place(plan.destination).replace('This', 'this')} · ${plan.encrypted ? 'Encrypted' : 'Not encrypted'}`),
		running && h('div', {}, h('progress', progress ? {max: 1, value: progress.percent, 'aria-label': 'Progress'} : {'aria-label': 'Working'}),
			h('p.small', {}, progress ? `${data.job.phase}: ${Math.floor(progress.percent * 100)}%, ${size(progress.bytes)} of ${size(progress.totalBytes)}` : `${data.job.phase}…`)),
		!running && last?.error && h('p.bad', {}, last.error, plan.retryAt ? ` Trying again ${when(plan.retryAt)}.` : ''),
		!running && last?.unread > 0 && h('p.warn', {}, `${count(last.unread)} files could not be read${last.firstUnread ? `, for example ${last.firstUnread}` : ''}. The user on the server may not have permission.`),
		h('dl', {},
			h('div', {}, h('dt', {}, 'Last good backup'), h('dd', {}, plan.lastGood ? ago(plan.lastGood) : 'None yet')),
			h('div', {}, h('dt', {}, 'Next'), h('dd', {}, when(plan.next))),
			h('div', {}, h('dt', {}, 'Space used'), h('dd', {}, plan.destination.type === 'umbrel' ? size(plan.bytes) : 'On the server')),
			last?.snapshot && h('div', {}, h('dt', {}, 'Added last time'), h('dd', {}, `${count(last.newFiles)} files, ${size(last.added)}`))),
		error,
		h('div.row.actions', {},
			running || data.queue.includes(plan.id) ? h('button', {onclick: act('stop')}, 'Stop') : h('button.primary', {onclick: act('run')}, 'Back up now'),
			plan.lastGood && h('button', {onclick: () => go('files', {plan})}, 'Get files back'),
			!running && h('button', {onclick: () => go('edit', {plan})}, 'Settings')));
}

function home() {
	const add = () => go(data.servers.length ? 'edit' : 'servers');
	shell(
		h('div.row.spread.title', {}, h('div', {}, h('h1', {}, 'Backups'), h('p.muted', {}, `${size(data.disk.free)} free of ${size(data.disk.total)}`)), data.plans.length > 0 && h('button.primary', {onclick: add}, 'New backup')),
		data.plans.length ? data.plans.map(planCard) : h('section.card', {}, h('h2', {}, data.servers.length ? 'Set up your first backup' : 'Start by adding a server'),
			h('p.muted', {}, data.servers.length ? 'Choose what to copy and when. Only new and changed files are sent after the first time.' : 'Add the computer you want to protect. Nothing has to be installed on it: this app connects over SSH.'),
			h('button.primary', {onclick: add}, data.servers.length ? 'New backup' : 'Add a server')));
}

// --- Create and edit -----------------------------------------------------------------------------

const KINDS = {
	immich: {title: 'Immich', text: 'Photos, videos and the database copy that Immich makes every night', name: 'Immich photos', hint: 'Choose the folder set as UPLOAD_LOCATION in Immich. It has folders named upload, library and backups inside.', skip: ['thumbs', 'encoded-video'], note: 'Thumbnails and converted videos are skipped, because Immich can make them again.'},
	nextcloud: {title: 'Nextcloud', text: 'Files, settings and database', name: 'Nextcloud', hint: 'Choose the data folder and the config folder. The user needs permission to read them.', skip: [], dump: "docker exec nextcloud-db sh -c 'mariadb-dump --single-transaction -u root -p\"$MYSQL_ROOT_PASSWORD\" nextcloud'"},
	umbrel: {title: 'This device', text: 'Files kept here, copied to one of your servers', name: 'My files', hint: 'Shows the folder you shared with this app in umbrelOS.', skip: []},
	custom: {title: 'Other folders', text: 'Any folder on a server', name: 'Files', hint: 'Choose one or more folders.', skip: []},
};

function pickFolder(serverId, start) {
	return new Promise((resolve) => {
		let current = start;
		const title = h('p.code');
		const list = h('ul.list');
		const error = h('p.error', {role: 'alert'});
		const open = async (path) => {
			error.textContent = '';
			list.replaceChildren(h('li.muted', {}, 'Opening…'));
			try {
				const {folders} = await api('POST', '/api/folders', {serverId, path});
				current = path;
				title.textContent = path;
				const join = (name) => (path === '/' ? `/${name}` : `${path}/${name}`);
				list.replaceChildren(...(path === '/' ? [] : [h('li', {}, h('button.link', {onclick: () => open(path.replace(/\/[^/]+$/, '') || '/')}, 'Up one level'))]), ...folders.map((name) => h('li', {}, h('button.link', {onclick: () => open(join(name))}, name))), ...(folders.length ? [] : [h('li.muted', {}, 'No folders inside')]));
			} catch (problem) {
				list.replaceChildren(path === '/' ? '' : h('li', {}, h('button.link', {onclick: () => open(path.replace(/\/[^/]+$/, '') || '/')}, 'Up one level')));
				error.textContent = problem.message;
			}
		};
		const done = (value) => (resolve(value), box.close());
		const box = dialog(h('h2', {}, 'Choose a folder'), h('p', {}), title, error, list, h('div.row', {}, h('button.primary', {onclick: () => done(current)}, 'Use this folder'), h('button', {onclick: () => done(null)}, 'Cancel')));
		open(start);
	});
}

const randomPassword = () => {
	const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
	const bytes = crypto.getRandomValues(new Uint32Array(25));
	return [...bytes].map((b, i) => (i && i % 5 === 0 ? '-' : '') + letters[b % letters.length]).join('');
};

function edit() {
	const old = view.plan;
	const kinds = old ? [old.kind] : Object.keys(KINDS);
	let kind = old?.kind ?? 'immich';
	let paths = [...(old?.paths ?? [])];
	let touched = Boolean(old);

	const servers = h('select', {disabled: Boolean(old)}, data.servers.map((s) => h('option', {value: s.id, selected: s.id === (old?.source.serverId ?? old?.destination.serverId)}, `${s.name} (${s.host})`)));
	const name = h('input', {value: old?.name ?? '', required: true, maxLength: 60, oninput: () => (touched = true)});
	const target = h('input', {value: old?.destination.path ?? '', placeholder: '/home/me/umbrel-backup', disabled: Boolean(old)});
	const folders = h('ul.list');
	const excludes = h('textarea', {rows: 3, placeholder: 'One per line'}, (old?.excludes ?? []).join('\n'));
	const dump = h('textarea', {rows: 3, spellcheck: false}, old?.dump ?? '');
	const every = h('select', {}, h('option', {value: 'week', selected: old?.schedule.every !== 'day'}, 'Every week'), h('option', {value: 'day', selected: old?.schedule.every === 'day'}, 'Every day'));
	const weekday = h('select', {}, DAYS.map((d, i) => h('option', {value: String(i), selected: i === (old?.schedule.weekday ?? 0)}, d)));
	const pad = (n) => String(n).padStart(2, '0');
	const time = h('input', {type: 'time', required: true, value: old ? `${pad(old.schedule.hour)}:${pad(old.schedule.minute)}` : '04:00'});
	const keep = h('select', {}, h('option', {value: 'all', selected: old?.keep !== 'smart'}, 'All of them'), h('option', {value: 'smart', selected: old?.keep === 'smart'}, '7 daily, 8 weekly and 12 monthly'));
	const password = h('input', {value: randomPassword(), spellcheck: false, autocomplete: 'off'});
	const saved = h('input', {type: 'checkbox'});
	const now = h('input', {type: 'checkbox', checked: true});
	const error = h('p.error', {role: 'alert'});
	const hint = h('p.muted');
	const skipNote = h('p.muted.small');
	const secretBox = h('div', {}, field('Backup password', password, 'Without this password nobody can open the backups, not even you. Keep a copy outside this device and outside the server.'), h('label.choice', {}, saved, h('span', {}, 'I saved this password in a safe place')));
	const openBox = h('div.notice', {hidden: true}, h('p', {}, h('b', {}, 'Anyone who gets the disk can read these backups.')), h('p.small', {}, 'Encryption costs almost nothing in speed. Turn it off only if you have a reason. This cannot be changed later.'));
	const encrypted = (value, title, text, checked) => choice('encryption', value, title, text, checked, () => {
		secretBox.hidden = value !== 'yes';
		openBox.hidden = value === 'yes';
	});
	const targetField = field('Folder on the server for the backups', target, 'It is created if it does not exist.');
	const serverField = field('Server', servers);
	const dumpField = h('details', {open: Boolean(old?.dump)}, h('summary', {}, 'Database'), field('Command that writes the database to its output', dump, 'Runs on the server before each backup. Copying the files of a running database can give a broken copy, so use a command like the example. The user must be allowed to run it.'));

	const drawFolders = () => folders.replaceChildren(...paths.map((p) => h('li', {}, h('code.name', {}, p), h('button', {type: 'button', 'aria-label': `Remove ${p}`, onclick: () => ((paths = paths.filter((x) => x !== p)), drawFolders())}, 'Remove'))));
	const setKind = (value) => {
		kind = value;
		const k = KINDS[kind];
		hint.textContent = k.hint;
		skipNote.textContent = k.note ?? '';
		targetField.hidden = kind !== 'umbrel';
		dumpField.hidden = kind === 'umbrel' || kind === 'immich';
		serverField.querySelector('label').textContent = kind === 'umbrel' ? 'Server that keeps the backups' : 'Server to back up';
		if (!old) {
			dump.value = k.dump ?? '';
			dumpField.open = Boolean(k.dump);
			paths = [];
			excludes.value = '';
			if (!touched) name.value = k.name;
		}
		drawFolders();
	};
	const addFolder = action(error, async () => {
		const chosen = await pickFolder(kind === 'umbrel' ? null : servers.value, '/');
		if (!chosen || paths.includes(chosen)) return;
		paths.push(chosen);
		const skip = KINDS[kind].skip.map((s) => `${chosen}/${s}`);
		if (!old && skip.length) excludes.value = [excludes.value, ...skip].filter(Boolean).join('\n');
		drawFolders();
	});
	weekday.hidden = false;
	const dayField = field('Day', weekday);
	const showDay = () => (dayField.hidden = every.value === 'day');
	every.addEventListener('change', showDay);
	servers.addEventListener('change', () => ((paths = []), drawFolders()));

	const submit = action(error, async () => {
		const secret = !old && document.querySelector('[name=encryption]:checked').value === 'yes';
		if (secret && !saved.checked) throw new Error('Save the backup password first, then tick the box below it.');
		const [hour, minute] = time.value.split(':').map(Number);
		const server = {type: 'server', serverId: servers.value};
		const body = {
			name: name.value, kind, paths, excludes: excludes.value.split('\n').map((l) => l.trim()).filter(Boolean), dump: dumpField.hidden ? '' : dump.value.replace(/\s*\n\s*/g, ' ').trim(), keep: keep.value,
			source: kind === 'umbrel' ? {type: 'umbrel'} : server, destination: kind === 'umbrel' ? {...server, path: target.value} : {type: 'umbrel'},
			schedule: {every: every.value, weekday: Number(weekday.value), hour, minute, tz: old?.schedule.tz ?? TZ},
		};
		if (old) await api('PUT', `/api/plans/${old.id}`, body);
		else await api('POST', '/api/plans', {...body, encrypted: secret, password: secret ? password.value : undefined, runNow: now.checked});
		await refresh();
		go('home');
	});

	shell(
		h('div.title', {}, h('h1', {}, old ? old.name : 'New backup')),
		h('form', {onsubmit: submit},
			h('section.card', {}, !old && h('fieldset', {}, h('legend', {}, 'What do you want to protect?'), kinds.map((k) => choice('kind', k, KINDS[k].title, KINDS[k].text, k === kind, () => setKind(k)))), serverField, targetField,
				h('h3', {}, 'Folders'), hint, folders, h('p', {}, h('button', {type: 'button', onclick: addFolder}, 'Add folder')), skipNote,
				h('details', {}, h('summary', {}, 'Folders to skip'), field('Skip these', excludes, 'Full paths, or names such as *.tmp.')), dumpField),
			h('section.card', {}, h('fieldset', {}, h('legend', {}, 'When'), h('div.grid', {}, field('How often', every), dayField, field('Time', time)), h('p.muted.small', {}, `Time zone: ${old?.schedule.tz ?? TZ}. If a backup is missed, it runs as soon as possible.`)), field('Backups to keep', keep, 'A file that did not change takes no extra space.')),
			!old && h('section.card', {}, h('fieldset', {}, h('legend', {}, 'Encryption'), encrypted('yes', 'Encrypt the backups', 'Recommended', true), encrypted('no', 'Do not encrypt', 'Anyone with access to the disk can read them', false)), secretBox, openBox),
			h('section.card', {}, field('Name', name), !old && h('label.choice', {}, now, h('span', {}, 'Make the first backup now')), error, h('div.row', {}, h('button.primary', {}, old ? 'Save' : 'Create backup'), h('button', {type: 'button', onclick: () => go('home')}, 'Cancel')))),
		old && h('section.card', {}, h('h2', {}, 'More'), h('p', {}), h('div.row', {}, old.encrypted && h('button', {onclick: () => showPassword(old)}, 'Show backup password'), h('button.danger', {onclick: () => removePlan(old)}, 'Delete backup'))));
	setKind(kind);
	showDay();
}

async function showPassword(plan) {
	const {password} = await api('POST', `/api/plans/${plan.id}/password`);
	const box = dialog(h('h2', {}, 'Backup password'), h('p.muted', {}, 'Keep a copy outside this device and outside the server.'), h('p.code', {}, password), h('button', {onclick: () => box.close()}, 'Close'));
}

function removePlan(plan) {
	const confirm = h('input', {autocomplete: 'off'});
	const error = h('p.error', {role: 'alert'});
	const local = plan.destination.type === 'umbrel';
	const box = dialog(h('form', {onsubmit: action(error, async () => {
		await api('DELETE', `/api/plans/${plan.id}`, {name: confirm.value});
		box.close();
		await refresh();
		go('home');
	})}, h('h2', {}, `Delete ${plan.name}?`), h('p', {}, local ? 'All copies in this backup are erased from this device. This cannot be undone.' : `The copies already on ${place(plan.destination)} stay there. This app forgets them and their password.`), field('Type the name of the backup to confirm', confirm), error, h('div.row', {}, h('button.danger', {}, 'Delete'), h('button', {type: 'button', onclick: () => box.close()}, 'Cancel'))));
}

// --- Get files back ------------------------------------------------------------------------------

function files() {
	const {plan} = view;
	const error = h('p.error', {role: 'alert'});
	const crumbs = h('div.crumbs');
	const list = h('ul.list');
	const select = h('select', {});
	const link = (path, folder) => `/api/plans/${plan.id}/download?${new URLSearchParams({snapshot: select.value, path, folder: folder ? '1' : '0'})}`;
	let request = 0;
	const open = async (path) => {
		const mine = ++request;
		error.textContent = '';
		list.replaceChildren(h('li.muted', {}, 'Opening…'));
		const parts = path.split('/').filter(Boolean);
		crumbs.replaceChildren(h('button.link', {onclick: () => open('/')}, 'Start'), ...parts.flatMap((part, i) => ['/', h('button.link', {onclick: () => open(`/${parts.slice(0, i + 1).join('/')}`)}, part)]));
		try {
			const result = await api('GET', `/api/plans/${plan.id}/files?${new URLSearchParams({snapshot: select.value, path})}`);
			if (mine !== request) return;
			// Jump over folders that hold a single folder, so the first screen shows something useful
			if (path === (view.auto ?? '/') && result.files.length === 1 && result.files[0].type === 'dir') return open((view.auto = result.files[0].path));
			list.replaceChildren(...result.files.map((f) => h('li', {}, f.type === 'dir' ? h('button.link.name', {onclick: () => open(f.path)}, f.name) : h('span.name', {}, f.name), h('span.muted.small', {}, f.type === 'dir' ? '' : size(f.size)), ['dir', 'file'].includes(f.type) && h('a.button', {href: link(f.path, f.type === 'dir'), 'aria-label': `Download ${f.name}`}, f.type === 'dir' ? 'Download zip' : 'Download'))), ...(result.files.length ? [] : [h('li.muted', {}, 'This folder is empty')]), ...(result.more ? [h('li.muted', {}, 'Only the first 5,000 items are shown. Download the folder to get them all.')] : []));
		} catch (problem) {
			if (mine !== request) return;
			list.replaceChildren();
			error.textContent = problem.message;
		}
	};
	select.addEventListener('change', () => ((view.auto = '/'), open('/')));
	shell(h('div.title', {}, h('h1', {}, 'Get files back'), h('p.muted', {}, plan.name)), h('section.card', {}, field('From the backup of', select), crumbs, error, list), h('button', {onclick: () => go('home')}, 'Back'));
	list.replaceChildren(h('li.muted', {}, 'Reading the backups…'));
	api('GET', `/api/plans/${plan.id}/snapshots`).then(({snapshots}) => {
		select.replaceChildren(...snapshots.map((s) => h('option', {value: s.id}, `${when(s.time)}${s.files ? `, ${count(s.files)} files, ${size(s.bytes)}` : ''}`)));
		if (snapshots.length) open('/');
		else list.replaceChildren(h('li.muted', {}, 'No backups yet'));
	}, (problem) => ((error.textContent = problem.message), list.replaceChildren()));
}

// --- Servers -------------------------------------------------------------------------------------

function servers() {
	const name = h('input', {required: true, maxLength: 60, placeholder: 'Home server'});
	const host = h('input', {required: true, placeholder: '192.168.1.50', autocapitalize: 'none', spellcheck: false});
	const user = h('input', {required: true, placeholder: 'me', autocapitalize: 'none', spellcheck: false});
	const port = h('input', {type: 'number', value: '22', min: '1', max: '65535', required: true});
	const error = h('p.error', {role: 'alert'});
	const command = `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${`restrict,port-forwarding ${data.key}`}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
	const submit = action(error, async () => {
		const address = {host: host.value.trim(), port: Number(port.value)};
		const found = await api('POST', '/api/servers/scan', address);
		const problem = h('p.error', {role: 'alert'});
		const box = dialog(h('h2', {}, 'Is this your server?'), h('p.muted', {}, `This is the identity of ${address.host}. To be sure, run the command below on the server and compare.`), h('p.code', {}, found.fingerprint), h('p.code', {}, `ssh-keygen -lf /etc/ssh/ssh_host_${found.hostKey.split(' ')[0].includes('ed25519') ? 'ed25519' : found.hostKey.split(' ')[0].includes('ecdsa') ? 'ecdsa' : 'rsa'}_key.pub`), problem, h('div.row', {}, h('button.primary', {onclick: action(problem, async () => {
			const {id} = await api('POST', '/api/servers', {name: name.value, ...address, user: user.value.trim(), hostKey: found.hostKey});
			box.close();
			await refresh();
			go('servers', {tested: id});
		})}, 'Yes, add it'), h('button', {onclick: () => box.close()}, 'Cancel')));
	});
	const card = (server) => {
		const result = h('p.small', {role: 'status'});
		const problem = h('p.error', {role: 'alert'});
		const test = h('button', {onclick: action(problem, async () => {
			result.textContent = 'Connecting…';
			try {
				await api('POST', `/api/servers/${server.id}/test`);
				result.textContent = 'Connected. This server is ready.';
			} catch (e) {
				result.textContent = '';
				throw e;
			}
		})}, 'Test connection');
		if (view.tested === server.id) queueMicrotask(() => test.click());
		return h('section.card', {}, h('h2', {}, server.name), h('p.muted', {}, `${server.user}@${server.host}${server.port === 22 ? '' : `, port ${server.port}`}`), result, problem, h('div.row', {}, test, h('button.danger', {onclick: action(problem, async () => {
			await api('DELETE', `/api/servers/${server.id}`);
			await refresh();
			go('servers');
		})}, 'Remove')));
	};
	shell(h('div.title', {}, h('h1', {}, 'Servers'), h('p.muted', {}, 'Computers this app can reach over SSH. Nothing has to be installed on them.')), data.servers.map(card),
		h('section.card', {}, h('h2', {}, 'Add a server'), h('p', {}), h('h3', {}, '1. Let this app in'), h('p.muted', {}, 'Run this on the server, signed in as the user that can read the files:'), h('p.code', {}, command), h('p.muted.small', {}, 'The key only works for this app. To take the access away, delete that line from the file.'),
			h('h3', {}, '2. Tell the app where it is'), h('form', {onsubmit: submit}, h('div.grid', {}, field('Name', name), field('Address', host), field('User', user), field('SSH port', port)), error, h('button.primary', {}, 'Continue'))));
}

// --- Main ----------------------------------------------------------------------------------------

const render = () => ({home, edit, files, servers})[view.name]();

async function refresh() {
	clearTimeout(timer);
	data = await api('GET', '/api/state');
	timer = setTimeout(poll, data.job ? 2000 : 15000);
}
async function poll() {
	try {
		await refresh();
		// Only the overview redraws by itself: redrawing a form would lose what is being typed
		if (view.name === 'home' && !document.querySelector('dialog') && !(document.activeElement?.tagName === 'BUTTON' && !data.job)) render();
	} catch {
		if (data) timer = setTimeout(poll, 10000);
	}
}

api('GET', '/api/session').then(async ({signedIn, firstRun}) => {
	if (!signedIn) return showLogin(firstRun);
	await refresh();
	render();
}, (error) => root.replaceChildren(h('main', {}, h('p.error', {}, error.message))));
