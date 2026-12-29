// Alerts through the user's own Telegram bot. Messages carry backup names only: no passwords, no file names.
const crypto = require('crypto');
const {Problem} = require('./engine');
const {Invalid} = require('./validate');

const API = process.env.TELEGRAM_API || 'https://api.telegram.org';

// The address holds the token, so errors from fetch are never passed on
async function call(token, method, body = {}) {
	let result;
	try {
		const response = await fetch(`${API}/bot${token}/${method}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body), signal: AbortSignal.timeout(15000)});
		result = await response.json();
	} catch {
		throw Object.assign(new Problem('Could not reach Telegram. Check the internet connection of this device.'), {again: true});
	}
	if (result.ok) return result.result;
	const code = result.error_code;
	if (code === 401 || code === 404) throw new Problem('Telegram did not accept this token. Copy it again from BotFather.');
	if (code === 409) throw new Problem('This bot is already used by another program. Create a new one with BotFather.');
	if (code === 403) throw new Problem('The bot is blocked in your Telegram. Open the chat with it and press Start.');
	throw Object.assign(new Problem('Telegram refused the message. Try again later.'), {again: code === 429 || code >= 500});
}

exports.start = async (token) => {
	if (typeof token !== 'string' || !/^\d{5,20}:[A-Za-z0-9_-]{30,80}$/.test(token.trim())) throw new Invalid('This does not look like a bot token. It has numbers, a colon and a long text.');
	const bot = await call(token.trim(), 'getMe');
	return {token: token.trim(), bot: bot.username, code: crypto.randomBytes(8).toString('hex'), chat: null, name: '', success: true};
};

// Anyone can write to a bot. A chat gets the alerts if it sent the code shown in the app, or if the person signed in to the
// app picks it. Without either, answers with who wrote.
exports.find = async (settings, picked) => {
	const updates = await call(settings.token, 'getUpdates', {allowed_updates: ['message']});
	const messages = updates.map((u) => u.message).filter((m) => m?.chat?.type === 'private');
	const name = ({chat}) => [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || 'No name';
	const message = picked === undefined ? messages.find((m) => m.text === `/start ${settings.code}`) : messages.find((m) => m.chat.id === picked);
	if (message) return {chat: message.chat.id, name: name(message)};
	if (!messages.length || picked !== undefined) throw new Problem('Your message has not arrived yet. Open the bot, press Start and try again.');
	const people = new Map(messages.map((m) => [m.chat.id, {id: m.chat.id, name: name(m), user: m.chat.username ?? ''}]));
	return {people: [...people.values()].slice(-5)};
};

exports.send = (settings, text, silent = false) => call(settings.token, 'sendMessage', {chat_id: settings.chat, text, disable_notification: silent});

// Keeps alerts until they are delivered: right after a restart there may be no internet yet
const waiting = [];
let sending = false;
let retryAt = 0;
exports.problem = '';
exports.notify = (settings, text, silent) => {
	if (!settings?.chat) return;
	waiting.push([text, silent]);
	if (waiting.length > 20) waiting.shift();
	exports.flush(settings);
};
exports.flush = async (settings, now = Date.now()) => {
	if (sending || !settings?.chat || now < retryAt) return;
	sending = true;
	try {
		while (waiting.length) {
			await exports.send(settings, ...waiting[0]);
			waiting.shift();
			exports.problem = '';
		}
	} catch (error) {
		exports.problem = error.message;
		console.error(`alert not sent: ${error.message}`);
		if (error.again) retryAt = Date.now() + (Number(process.env.ALERT_RETRY) || 60000);
		else waiting.length = 0;
	} finally {
		sending = false;
	}
};
exports.clear = () => {
	waiting.length = 0;
	retryAt = 0;
	exports.problem = '';
};
