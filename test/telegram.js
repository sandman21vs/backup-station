// A pretend Telegram. /control changes how it behaves, /messages shows what it received.
const http = require('http');
const TOKEN = '123456789:AAtest_token-aaaaaaaaaaaaaaaaaaaaaaaaa';
let updates = [];
let sent = [];
let fail = 0;
http.createServer(async (request, response) => {
	let body = '';
	for await (const chunk of request) body += chunk;
	const input = body ? JSON.parse(body) : {};
	const answer = (status, value) => (response.writeHead(status, {'content-type': 'application/json'}), response.end(JSON.stringify(value)));
	if (request.url === '/control') return (updates = input.updates ?? updates), (fail = input.fail ?? fail), input.clear && (sent = []), answer(200, {});
	if (request.url === '/messages') return answer(200, sent);
	const [, token, method] = /^\/bot([^/]+)\/(\w+)$/.exec(request.url) ?? [];
	if (fail) return fail === 1 ? request.socket.destroy() : answer(fail, {ok: false, error_code: fail});
	if (token !== TOKEN) return answer(401, {ok: false, error_code: 401});
	if (method === 'getMe') return answer(200, {ok: true, result: {username: 'my_test_bot'}});
	if (method === 'getUpdates') return answer(200, {ok: true, result: updates});
	if (method === 'sendMessage') return sent.push(input), answer(200, {ok: true, result: {}});
	answer(404, {ok: false, error_code: 404});
}).listen(9000);
