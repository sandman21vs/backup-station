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
		fetch('/api/session').then((r) => r.json()).then(showLogin);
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

// Draws the same page again, inside the first setup or outside it
const stay = (extra = {}) => go(view.name, {step: view.step, ...extra});

// The title goes in the band at the top, everything else below it
function shell(title, ...content) {
	const tab = (name, label) => h('button', {'aria-current': view.name === name ? 'page' : null, onclick: () => go(name)}, label);
	const inSetup = view.name === 'setup';
	document.title = `${title.querySelector('h1').textContent} · Backup Station`;
	root.replaceChildren(h('div.band', {}, h('div.wrap', {}, h('header', {}, h('img', {src: '/icon.svg', alt: ''}), h('strong', {}, 'Backup Station'),
		inSetup ? h('button.link', {onclick: leaveSetup}, 'Skip setup') : h('nav', {'aria-label': 'Pages'}, tab('home', 'Backups'), tab('servers', 'Servers'), tab('alerts', 'Alerts'), tab('access', 'API'))),
	inSetup && view.step > 0 && h('ol.steps', {}, STEPS.map((label, i) => h('li', {'aria-current': i + 1 === view.step ? 'step' : null, class: i + 1 < view.step ? 'past' : null}, label))), title)),
	h('main.wrap', {}, ...content.flat().filter(Boolean)));
}

// Text to paste somewhere else, with a button that copies it
function copy(text) {
	const button = h('button', {type: 'button', onclick: async () => {
		// Browsers offer the clipboard only on https and localhost, and an Umbrel is usually on http
		if (navigator.clipboard) await navigator.clipboard.writeText(text);
		else {
			getSelection().selectAllChildren(code);
			document.execCommand('copy');
		}
		button.textContent = 'Copied';
		setTimeout(() => (button.textContent = 'Copy'), 2000);
	}}, 'Copy');
	const code = h('p.code', {}, text);
	return h('div.copy', {}, code, button);
}

// --- First setup ---------------------------------------------------------------------------------

const STEPS = ['Server', 'Alerts', 'Backup'];
const leaveSetup = async () => {
	await api('POST', '/api/setup').catch(() => {});
	await refresh();
	go('home');
};
const next = (label, primary = true) => h(primary ? 'button.primary' : 'button', {onclick: () => go('setup', {step: view.step + 1})}, label);

function setup() {
	if (view.step === 1) return servers();
	if (view.step === 2) return alerts();
	if (view.step === 3) return edit();
	shell(h('div', {}, h('h1', {}, 'Keep a safe copy of your files'),
		h('p', {}, 'Backup Station copies folders from your servers to this device on a schedule. Each backup is a full picture of that day, and you can download any file from it.')),
		h('section.part', {}, h('h2', {}, 'It takes three steps'), h('p', {}),
		h('ol.plain', {}, h('li', {}, h('b', {}, 'Add a server. '), 'You paste one command on it, so this app can sign in.'), h('li', {}, h('b', {}, 'Choose if you want alerts. '), 'A Telegram message when a backup is ready or something is wrong. You can skip this.'), h('li', {}, h('b', {}, 'Create your first backup. '), 'Choose the folders, the day and where the password is kept.')),
		h('p.muted.small', {}, 'Have at hand: the address of the server, its user name and a way to type a command on it. Almost everything can be changed later.'),
		h('button.primary', {onclick: () => go('setup', {step: 1})}, 'Start')));
}

// --- Sign-in -------------------------------------------------------------------------------------

function matching(password, repeat) {
	if (password.value !== repeat.value) throw new Error('The two passwords are not the same.');
}

function askPassword() {
	const input = (kind) => h('input', {type: 'password', autocomplete: kind, required: true});
	const [current, password, repeat] = [input('current-password'), input('new-password'), input('new-password')];
	const error = h('p.error', {role: 'alert'});
	const box = dialog(h('form', {onsubmit: action(error, async () => {
		matching(password, repeat);
		await api('PUT', '/api/password', {current: current.value, password: password.value});
		box.close();
		dialog(h('h2', {}, 'Password changed'), h('p', {}, 'Other browsers have to sign in again.'), h('form', {method: 'dialog'}, h('button.primary', {}, 'Done')));
	})}, h('h2', {}, 'Change the password'), h('p.muted', {}, 'This is the password that opens this app. The passwords of your backups stay the same.'),
	field('Password now', current), field('New password', password, 'At least 10 characters.'), field('New password again', repeat), error,
	h('div.row', {}, h('button.primary', {}, 'Change password'), h('button', {type: 'button', onclick: () => box.close()}, 'Cancel'))));
}

function showLogin({firstRun, ownPassword}) {
	clearTimeout(timer);
	const password = h('input', {type: 'password', autocomplete: firstRun ? 'new-password' : 'current-password', required: true, autofocus: true});
	const repeat = h('input', {type: 'password', autocomplete: 'new-password', required: true});
	const error = h('p.error', {role: 'alert'});
	const submit = action(error, async () => {
		if (firstRun) matching(password, repeat);
		await api('POST', '/api/login', {password: password.value});
		await refresh();
		begin();
	});
	root.replaceChildren(h('main.front', {}, h('form', {onsubmit: submit}, h('img', {src: '/icon.svg', alt: ''}), h('h1', {}, 'Backup Station'),
		h('p', {}, firstRun ? 'Choose a password to open this app. You can change it later.' : ownPassword ? 'Enter the password you chose for this app.' : 'Enter the password of this app.'),
		field('Password', password, firstRun && 'At least 10 characters.'), firstRun && field('Same password again', repeat), error, h('button.primary', {}, firstRun ? 'Save and open' : 'Sign in'),
		!firstRun && ownPassword && h('details', {}, h('summary', {}, 'Forgot it?'), h('p', {}, 'Create an empty file named ', h('code', {}, 'reset-password'), ' in the data folder of this app, and restart the app. It asks for a new password, and your backups stay.')))));
	password.focus();
}

// --- Backups -------------------------------------------------------------------------------------

function status(plan) {
	if (data.job?.planId === plan.id) return ['Running', 'good'];
	if (data.queue.includes(plan.id)) return ['Waiting', 'muted'];
	if (plan.locked) return ['Locked', 'bad'];
	const last = plan.runs[0];
	if (!last) return ['Not run yet', 'muted'];
	if (last.status === 'failed') return ['Failed', 'bad'];
	if (last.status === 'stopped') return ['Stopped', 'warn'];
	const late = Date.now() - plan.lastGood > (plan.schedule.every === 'day' ? 2 : 8) * 86400000;
	if (late) return ['Late', 'bad'];
	return last.status === 'partial' ? ['Some files missing', 'warn'] : ['Up to date', 'good'];
}

const span = (minutes) => (minutes < 1.5 ? 'about a minute' : minutes < 60 ? `about ${Math.round(minutes)} min` : `about ${Math.floor(minutes / 60)} h ${Math.round((minutes % 60) / 5) * 5} min`);
// How long the rest takes at the speed so far. Said only once there is enough to go by.
function left({started, progress}) {
	const seconds = (Date.now() - started) / 1000;
	if (!progress?.bytes || seconds < 20 || progress.percent < 0.005 || progress.percent > 0.995) return '';
	return `, ${span((progress.totalBytes - progress.bytes) / (progress.bytes / seconds) / 60)} left`;
}

const RESULTS = {ok: 'Good backup', partial: 'Some files missing', failed: 'Failed', stopped: 'Stopped'};
function shelf(plan, running) {
	const day = (time) => new Date(time).toLocaleString('en-GB', {day: 'numeric', month: 'numeric'});
	const room = Math.max(3, Math.min(12, Math.floor((Math.min(innerWidth, 792) - 40) / 54) - 1));
	const boxes = plan.runs.slice(0, room).reverse().map((run) => h(`li.${run.status}`, {title: `${RESULTS[run.status]}, ${when(run.start)}${run.totalBytes ? `, ${size(run.totalBytes)}` : ''}`}, h('span', {}, day(run.start))));
	const percent = Math.floor((data.job?.progress?.percent ?? 0) * 100);
	const last = running ? h('li.filling', {title: 'Running now'}, h('span', {}, `${percent}%`)) : h('li.next', {title: `Next: ${when(plan.next)}`}, h('span', {}, day(plan.next)));
	if (running) last.style.setProperty('--done', `${percent}%`);
	return h('ol.shelf', {'aria-label': 'Last backups, oldest first'}, boxes, last);
}

function planCard(plan) {
	const [label, tone] = status(plan);
	const running = data.job?.planId === plan.id;
	const busy = running || data.queue.includes(plan.id);
	const last = plan.runs[0];
	const error = h('p.error', {role: 'alert'});
	const act = (path) => action(error, async () => {
		await api('POST', `/api/plans/${plan.id}/${path}`);
		await refresh();
		render();
	});
	const progress = data.job?.progress;
	const good = plan.runs.find((r) => r.totalFiles);
	return h('section.part', {},
		h('div.row.spread', {}, h('h2', {}, plan.name), h(`span.state.${tone}`, {}, label)),
		h('p.muted', {}, `${place(plan.source)} to ${place(plan.destination).replace('This', 'this')}, ${plan.encrypted ? 'encrypted' : 'not encrypted'}`),
		shelf(plan, running),
		running && h('div', {}, h('progress', progress ? {max: 1, value: progress.percent, 'aria-label': 'Progress'} : {'aria-label': 'Working'}),
			h('p', {}, progress ? `${data.job.phase}: ${size(progress.bytes)} of ${size(progress.totalBytes)}${left(data.job)}` : `${data.job.phase}…`)),
		plan.locked && unlockForm(plan),
		!running && !plan.locked && last?.error && h('p.bad', {}, `${last.error.replace(/\.$/, '')}.`, plan.retryAt ? ` Trying again ${when(plan.retryAt)}.` : ''),
		!running && last?.unread > 0 && h('p.warn', {}, `${count(last.unread)} files could not be read${last.firstUnread ? `, for example ${last.firstUnread}` : ''}. The user on the server may not have permission.`),
		h('dl', {},
			h('div', {}, h('dt', {}, 'Last good backup'), h('dd', {}, plan.lastGood ? ago(plan.lastGood) : 'None yet')),
			h('div', {}, h('dt', {}, 'Next'), h('dd', {}, plan.locked ? 'After you enter the password' : when(plan.next))),
			good && h('div', {}, h('dt', {}, 'Protected'), h('dd', {}, `${count(good.totalFiles)} files, ${size(good.totalBytes)}`)),
			plan.destination.type === 'umbrel' && plan.lastGood && plan.bytes > 0 && h('div', {}, h('dt', {}, 'Space used here'), h('dd', {}, size(plan.bytes)))),
		error,
		h('div.row.actions', {},
			plan.lastGood && !plan.locked && h('button.primary', {onclick: () => go('files', {plan})}, 'Get files back'),
			busy ? h('button', {onclick: act('stop')}, 'Stop') : !plan.locked && h('button', {onclick: act('run')}, 'Back up now'),
			!running && h('button', {onclick: () => go('edit', {plan})}, 'Settings')));
}

// One sentence that answers the question people open this page with
function headline() {
	const plans = data.plans;
	if (!plans.length) return data.servers.length ? ['Nothing is backed up yet', 'Choose what to copy and when. After the first time, only new and changed files are sent.'] : ['Nothing is backed up yet', 'Start with the computer you want to protect. This app connects to it over SSH, so nothing has to be installed there.'];
	const free = `${size(data.disk.free)} free on this device.`;
	const wrong = plans.filter((p) => status(p)[1] === 'bad');
	if (wrong.length) return [wrong.length === 1 ? `${wrong[0].name} needs your attention` : `${wrong.length} backups need your attention`, free];
	const running = plans.find((p) => p.id === data.job?.planId);
	if (running) return [`Backing up ${running.name}`, `You can close this page, it goes on by itself. ${free}`];
	const newest = Math.max(...plans.map((p) => p.lastGood ?? 0));
	if (plans.some((p) => !p.lastGood)) return [newest ? 'Not everything is backed up yet' : 'Ready for the first backup', free];
	return [plans.some((p) => status(p)[1] === 'warn') ? 'Backed up, with something to look at' : 'Your files are backed up', `Last backup: ${ago(newest).toLowerCase()}. ${free}`];
}

function unlockForm(plan) {
	const password = h('input', {type: 'password', autocomplete: 'off', required: true});
	const error = h('p.error', {role: 'alert'});
	const keeper = data.servers.find((s) => s.id === plan.passwordServer);
	return h('form.notice', {onsubmit: action(error, async () => {
		await api('POST', `/api/plans/${plan.id}/unlock`, {password: password.value});
		await refresh();
		render();
	})}, h('p', {}, keeper ? `The password could not be read from ${keeper.name} yet. This app keeps trying, or you can type it.` : 'This device restarted, so it needs the backup password again. Backups wait until you type it.'), field('Backup password', password), error, h('button.primary', {}, 'Unlock'));
}

function home() {
	const add = () => go(data.servers.length ? 'edit' : 'servers');
	const [title, text] = headline();
	shell(h('div.row.spread', {}, h('div', {}, h('h1', {}, title), h('p', {}, text)), h('button.primary', {onclick: add}, data.servers.length ? 'New backup' : 'Add a server')),
		data.plans.map(planCard),
		h('section.part', {}, !data.telegram?.connected && data.plans.length > 0 && h('p.muted', {}, 'Want to know when a backup is ready or fails? ', h('button.link', {onclick: () => go('alerts')}, 'Turn on Telegram alerts')),
			h('p.muted', {}, 'New here? ', h('button.link', {onclick: () => go('setup', {step: 0})}, 'Open the step-by-step guide')),
			data.ownPassword && h('p.muted', {}, 'Password of this app: ', h('button.link', {onclick: askPassword}, 'Change it'))));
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
	const finding = h('div', {role: 'status'});
	const skipNote = h('p.muted.small');
	const secretBox = h('div', {}, field('Backup password', password, 'Without this password nobody can open the backups, not even you. Keep a copy outside this device and outside the server.'), h('label.choice', {}, saved, h('span', {}, 'I saved this password in a safe place')));
	const openBox = h('div.notice', {hidden: true}, h('p', {}, h('b', {}, 'Anyone who gets the disk can read these backups.')), h('p.small', {}, 'Encryption costs almost nothing in speed. Turn it off only if you have a reason. This cannot be changed later.'));
	const encrypted = (value, title, text, checked) => choice('encryption', value, title, text, checked, () => {
		secretBox.hidden = value !== 'yes';
		placeBox.hidden = value !== 'yes';
		openBox.hidden = value === 'yes';
	});
	const places = h('fieldset');
	const keeper = h('select', {}, data.servers.map((s) => h('option', {value: s.id, selected: s.id === old?.passwordServer}, `${s.name} (${s.host})`)));
	const keeperField = field('Server that keeps the password', keeper, 'Choose one with an encrypted disk. Without that, someone who takes both devices can open the backups.');
	const swapNote = h('p.warn.small', {}, 'This device may write its memory to the disk when it runs low, and the password could go with it.');
	const moveNote = h('p.notice', {hidden: true}, 'The password was saved on the disk of this device until now, and erasing it from an SSD is not certain. To be safe against theft, also create a new backup with another password and delete this one later.');
	const showPlace = () => {
		const value = places.querySelector(':checked').value;
		keeperField.hidden = value !== 'server';
		swapNote.hidden = value === 'device' || data.noSwap;
		moveNote.hidden = !(old?.keepPassword === 'device' && value !== 'device');
	};
	const place = (value, title, text) => choice('place', value, title, text, value === (old?.keepPassword ?? 'device'), showPlace);
	places.append(h('legend', {}, 'Where to keep the password'),
		place('device', 'On this device', 'Backups run without you. Someone who steals this device can open them.'),
		place('memory', 'Only in memory', `Safe if this device is stolen. After every restart you type the password again, and backups wait until then.${data.telegram?.connected ? ' Telegram reminds you.' : ' Turn on Telegram alerts to be reminded.'}`),
		data.servers.length > 0 && place('server', 'On another server', 'Safe if only this device is stolen. It reads the password from that server when it starts, so backups run without you.') || '');
	const placeBox = h('div', {}, places, keeperField, swapNote, moveNote);
	const placeBody = () => ({keepPassword: places.querySelector(':checked').value, passwordServer: keeper.value});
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
		look();
	};
	// Fills in the folders by itself. An answer that comes late, or after the person chose a folder, is not used.
	let search = 0;
	const use = (one) => {
		paths = [...one.paths];
		excludes.value = one.skip.join('\n');
		if (one.dump) {
			dump.value = one.dump;
			dumpField.open = true;
		}
		drawFolders();
		const list = (items) => items.map((p) => h('code', {}, p)).flatMap((c, i) => (i ? [', ', c] : [c]));
		finding.replaceChildren(h('p.good', {}, `Found ${KINDS[kind].title} on this server. Check that these are the right folders.`),
			one.closed.length ? h('p.bad', {}, `The user ${data.servers.find((s) => s.id === servers.value).user} cannot read everything in `, ...list(one.closed), '. Give it permission on the server first, or files will be missing.') : '',
			one.also.length ? h('p.warn', {}, `${KINDS[kind].title} also uses `, ...list(one.also), '. If your own files are there, add it too.') : '');
	};
	const look = async () => {
		const mine = ++search;
		finding.replaceChildren();
		if (old || !servers.value || !['immich', 'nextcloud'].includes(kind)) return;
		finding.replaceChildren(h('p.muted', {}, `Looking for ${KINDS[kind].title} on this server…`));
		const {found} = await api('POST', '/api/find', {serverId: servers.value, kind}).catch(() => ({found: []}));
		if (mine !== search) return;
		if (paths.length || !found.length) return finding.replaceChildren(paths.length ? '' : h('p.muted', {}, `${KINDS[kind].title} was not found by itself. Choose the folders below.`));
		if (found.length === 1) return use(found[0]);
		finding.replaceChildren(h('p', {}, h('b', {}, 'More than one was found. Which one?')), ...found.map((one) => h('p', {}, h('button', {type: 'button', onclick: () => use(one)}, one.paths.join(' and ')))));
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
	servers.addEventListener('change', () => setKind(kind));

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
		if (old) await api('PUT', `/api/plans/${old.id}`, {...body, ...(old.encrypted && !old.locked ? placeBody() : {})});
		else await api('POST', '/api/plans', {...body, encrypted: secret, password: secret ? password.value : undefined, ...(secret ? placeBody() : {}), runNow: now.checked});
		await refresh();
		go('home');
	});

	shell(
		h('div', {}, h('h1', {}, old ? old.name : view.step ? 'Create your first backup' : 'New backup')),
		h('form', {onsubmit: submit},
			h('section.part', {}, !old && h('fieldset', {}, h('legend', {}, 'What do you want to protect?'), kinds.map((k) => choice('kind', k, KINDS[k].title, KINDS[k].text, k === kind, () => setKind(k)))), serverField, targetField,
				h('h3', {}, 'Folders'), hint, finding, folders, h('p', {}, h('button', {type: 'button', onclick: addFolder}, 'Add folder')), skipNote,
				h('details', {}, h('summary', {}, 'Folders to skip'), field('Skip these', excludes, 'Full paths, or names such as *.tmp.')), dumpField),
			h('section.part', {}, h('fieldset', {}, h('legend', {}, 'When'), h('div.grid', {}, field('How often', every), dayField, field('Time', time)), h('p.muted.small', {}, `Time zone: ${old?.schedule.tz ?? TZ}. If a backup is missed, it runs as soon as possible.`)), field('Backups to keep', keep, 'A file that did not change takes no extra space.')),
			!old && h('section.part', {}, h('fieldset', {}, h('legend', {}, 'Encryption'), encrypted('yes', 'Encrypt the backups', 'Recommended', true), encrypted('no', 'Do not encrypt', 'Anyone with access to the disk can read them', false)), secretBox, openBox, placeBox),
			old?.encrypted && !old.locked && h('section.part', {}, placeBox),
			h('section.part', {}, field('Name', name), !old && h('label.choice', {}, now, h('span', {}, 'Make the first backup now')), error, h('div.row', {}, h('button.primary', {}, old ? 'Save' : 'Create backup'), h('button', {type: 'button', onclick: () => (view.step ? leaveSetup() : go('home'))}, 'Cancel')))),
		old && h('section.part', {}, h('h2', {}, 'More'), h('p', {}), h('div.row', {}, old.keepPassword === 'device' && old.encrypted && h('button', {onclick: () => showPassword(old)}, 'Show backup password'), h('button.danger', {onclick: () => removePlan(old)}, 'Delete backup'))));
	setKind(kind);
	showDay();
	showPlace();
}

async function showPassword(plan) {
	const {password} = await api('POST', `/api/plans/${plan.id}/password`);
	const box = dialog(h('h2', {}, 'Backup password'), h('p.muted', {}, 'Keep a copy outside this device and outside the server.'), copy(password), h('button', {onclick: () => box.close()}, 'Close'));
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
	shell(h('div', {}, h('h1', {}, 'Get files back'), h('p', {}, plan.name)), h('section.part', {}, field('From the backup of', select), crumbs, error, list), h('button', {onclick: () => go('home')}, 'Back'));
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
			stay({tested: id});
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
		return h('section.part', {}, h('h2', {}, server.name), h('p.muted', {}, `${server.user}@${server.host}${server.port === 22 ? '' : `, port ${server.port}`}`), result, problem, h('div.row', {}, test, h('button.danger', {onclick: action(problem, async () => {
			await api('DELETE', `/api/servers/${server.id}`);
			await refresh();
			stay();
		})}, 'Remove')));
	};
	const ready = view.step && data.servers.length > 0;
	shell(h('div', {}, h('h1', {}, ready ? 'Your server is connected' : view.step ? 'Connect your server' : 'Servers'), h('p', {}, 'Computers this app can reach over SSH. Nothing has to be installed on them.')), data.servers.map(card),
		ready && h('div.row.next', {}, next('Next: alerts')),
		h(ready ? 'details.part' : 'section.part', {}, h(ready ? 'summary' : 'h2', {}, ready ? 'Add another server' : 'Add a server'), h('h3', {}, '1. Let this app in'), h('p.muted', {}, 'Run this on the server, signed in as the user that can read the files:'), copy(command), h('p.muted.small', {}, 'The key only works for this app. To take the access away, delete that line from the file.'),
			h('h3', {}, '2. Tell the app where it is'), h('form', {onsubmit: submit}, h('div.grid', {}, field('Name', name), field('Address', host), field('User', user), field('SSH port', port)), error, h(ready ? 'button' : 'button.primary', {}, 'Continue'))));
}

// --- Alerts --------------------------------------------------------------------------------------

function alerts() {
	const bot = data.telegram;
	const error = h('p.error', {role: 'alert'});
	const result = h('p.small', {role: 'status'});
	const again = async () => (await refresh(), stay());
	const remove = h('button.danger', {onclick: action(error, async () => {
		await api('DELETE', '/api/telegram');
		await again();
	})}, bot?.connected ? 'Turn off alerts' : 'Use another bot');
	let card;
	if (!bot) {
		const token = h('input', {required: true, autocomplete: 'off', spellcheck: false, placeholder: '123456789:AAE…'});
		card = h('section.part', {}, h('h2', {}, '1. Create your bot'), h('p.muted', {}, 'The messages come from a bot that only you control. It is free and takes a minute.'),
			h('ol.plain', {}, h('li', {}, 'Open ', h('a', {href: 'https://t.me/BotFather', target: '_blank', rel: 'noreferrer'}, '@BotFather'), ' in Telegram and press ', h('b', {}, 'Start'), '.'), h('li', {}, 'Send ', h('code', {}, '/newbot'), '.'), h('li', {}, 'Type a name for it, for example My backups.'), h('li', {}, 'Type a user name that ends in bot, for example my_home_backups_bot.'), h('li', {}, 'BotFather answers with a token. Copy it and paste it here.')),
			h('form', {onsubmit: action(error, async () => {
				await api('POST', '/api/telegram', {token: token.value, tz: TZ});
				await again();
			})}, field('Bot token', token, 'It works like a password for the bot. It stays on this device.'), error, h('button.primary', {}, 'Continue')));
	} else if (!bot.connected) {
		const people = h('div.people');
		// Looks for the message by itself, so there is no chat number to find and copy
		const look = async () => {
			if (!card.isConnected) return;
			try {
				const found = await api('POST', '/api/telegram/connect');
				if (found.connected) return again();
				if (people.childElementCount !== found.people.length + 1) people.replaceChildren(h('p', {}, h('b', {}, 'Your bot got a message. Is this you?')),
					...found.people.map((who) => h('div.row', {}, h('button.primary', {onclick: action(error, async () => {
						await api('POST', '/api/telegram/connect', {chat: who.id});
						await again();
					})}, `Yes, I am ${who.name}`), who.user && h('span.muted', {}, `@${who.user}`))));
				error.textContent = '';
			} catch (problem) {
				if (!/not arrived/.test(problem.message)) error.textContent = problem.message;
			}
			setTimeout(look, 4000);
		};
		card = h('section.part', {}, h('h2', {}, '2. Say hello to your bot'), h('p.muted', {}, 'Open your bot with the button and press Start in Telegram. This page finds your chat by itself.'),
			h('p', {}, h('a.button.primary', {href: `https://t.me/${bot.bot}?start=${bot.code}`, target: '_blank', rel: 'noreferrer'}, `Open @${bot.bot}`)),
			h('p.muted.small', {}, 'On another phone or computer, send this message to the bot:'), copy(`/start ${bot.code}`),
			h('p', {role: 'status'}, 'Waiting for your message…'), people, error, h('div.row', {}, remove));
		setTimeout(look, 3000);
	} else {
		const success = h('input', {type: 'checkbox', checked: bot.success, onchange: action(error, async () => {
			await api('PUT', '/api/telegram', {success: success.checked});
			await refresh();
		})});
		card = h('section.part', {}, h('h2', {}, 'Telegram is connected'), h('p.muted', {}, `Messages from @${bot.bot} go to ${bot.name || 'you'}.`),
			h('div.row', {}, h('button.primary', {onclick: action(error, async () => {
				result.textContent = '';
				await api('POST', '/api/telegram/test');
				result.textContent = 'Sent. Look at your Telegram.';
			})}, 'Send a test message')), result, error, bot.problem && h('p.bad', {}, `The last alert was not sent. ${bot.problem}`),
			h('label.choice', {}, success, h('span', {}, h('b', {}, 'Tell me when a backup is ready'), h('span.muted.small', {}, 'With the number of files and the size'))),
			h('p', {}, 'You always get a message when:'), h('ul.plain', {}, h('li', {}, 'a backup fails or some files could not be read;'), h('li', {}, 'a server cannot be reached for half an hour, then once a day;'), h('li', {}, 'this device restarted and needs a backup password, once a day.')),
			h('p.muted.small', {}, 'Reminders come between 9:00 and 20:00. Other messages at night arrive without a sound. If this device is off or has no internet, it cannot warn you.'),
			h('div.row', {}, remove));
	}
	shell(h('div', {}, h('h1', {}, !view.step ? 'Alerts' : bot?.connected ? 'You will hear from your backups' : 'Do you want alerts?'), h('p', {}, 'A Telegram message when a backup is ready or needs you.')), card, view.step && h('div.row.next', {}, next(bot?.connected ? 'Next: first backup' : 'Skip, I do not want alerts', Boolean(bot?.connected))));
}

// --- API and assistants --------------------------------------------------------------------------

function access() {
	const name = h('input', {required: true, maxLength: 60, placeholder: 'Claude on my laptop'});
	const run = h('input', {type: 'checkbox'});
	const read = h('input', {type: 'checkbox'});
	const error = h('p.error', {role: 'alert'});
	const row = (key) => h('li', {}, h('span.name', {}, h('b', {}, key.name), h('br'), h('span.muted.small', {}, `${['See the state', key.run && 'start and stop', key.files && 'see and download files'].filter(Boolean).join(', ')} · ${key.usedAt ? `Used ${ago(key.usedAt).toLowerCase()}` : 'Never used'}`)),
		h('button.danger', {'aria-label': `Remove ${key.name}`, onclick: action(error, async () => {
			await api('DELETE', `/api/keys/${key.id}`);
			await refresh();
			stay();
		})}, 'Remove'));
	const created = (key) => {
		const box = dialog(h('h2', {}, 'Your new key'), h('p.muted', {}, 'Copy it now. It is not shown again.'), copy(key),
			h('h3', {}, 'Claude Code'), copy(`claude mcp add --transport http backup-station ${location.origin}/mcp --header "Authorization: Bearer ${key}"`),
			h('h3', {}, 'Any program'), copy(`curl -H "Authorization: Bearer ${key}" ${location.origin}/api/v1/backups`),
			h('button', {onclick: () => (box.close(), stay())}, 'Done'));
	};
	shell(h('div', {}, h('h1', {}, 'API and AI assistants'), h('p', {}, 'Let another program, or an assistant that speaks MCP, follow your backups.')),
		data.apiKeys.length > 0 && h('section.part', {}, h('h2', {}, 'Keys'), h('ul.list', {}, data.apiKeys.map(row))),
		h('section.part', {}, h('h2', {}, 'New key'), h('p.muted', {}, 'Give each program its own key, so you can take one away without touching the others.'),
			h('form', {onsubmit: action(error, async () => {
				const {key} = await api('POST', '/api/keys', {name: name.value, run: run.checked, files: read.checked});
				await refresh();
				created(key);
			})}, field('What will use it', name), h('fieldset', {}, h('legend', {}, 'What it can do'),
				h('p.muted.small', {}, 'Every key can see the names, state and size of your backups.'),
				h('label.choice', {}, run, h('span', {}, h('b', {}, 'Start and stop backups'))),
				h('label.choice', {}, read, h('span', {}, h('b', {}, 'See and download files'), h('span.muted.small', {}, 'It can read everything inside your backups. Leave this off if you are not sure.')))), error, h('button.primary', {}, 'Create key'))),
		h('section.part', {}, h('h2', {}, 'Good to know'), h('p.muted', {}, 'No key can see passwords, delete backups, or change servers. Use this only on your home network or a VPN, because the connection itself is not encrypted.'), h('p', {}, 'Address for assistants: ', h('code', {}, `${location.origin}/mcp`)), h('p', {}, h('a', {href: '/api/v1/openapi.json', target: '_blank'}, 'Description of the API (OpenAPI)'))));
}

// --- Main ----------------------------------------------------------------------------------------

const render = () => ({home, edit, files, servers, alerts, access, setup})[view.name]();
const begin = () => (data.setup ? go('setup', {step: data.servers.length ? 1 : 0}) : go('home'));

async function refresh() {
	clearTimeout(timer);
	data = await api('GET', '/api/state');
	timer = setTimeout(poll, data.job ? 2000 : 15000);
}
async function poll() {
	try {
		await refresh();
		// Only the overview redraws by itself: redrawing a form would lose what is being typed
		if (view.name === 'home' && !document.querySelector('dialog') && document.activeElement?.tagName !== 'INPUT' && ![...document.querySelectorAll('main input')].some((i) => i.value) && !(document.activeElement?.tagName === 'BUTTON' && !data.job)) render();
	} catch {
		if (data) timer = setTimeout(poll, 10000);
	}
}

api('GET', '/api/session').then(async ({signedIn, firstRun, ownPassword}) => {
	if (!signedIn) return showLogin({firstRun, ownPassword});
	await refresh();
	begin();
}, (error) => root.replaceChildren(h('main.wrap', {}, h('p.error', {}, error.message))));
