// Local mock of the Jira Cloud REST API, the Figma API and a Slack/Teams webhook, serving demo data only.
// Lets you run both workflows end to end without a real Jira site. See test/README.md.
const http = require('http');
const fs = require('fs');
const path = require('path');
const PORT = +process.argv[2] || 8787;
const BASE = `http://host.docker.internal:${PORT}`;
const LOG = path.join(__dirname, 'requests.log');
const STATE = path.join(__dirname, 'state.json');
fs.writeFileSync(LOG, '');
const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { props: {}, comments: [] };
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 1));

const p = text => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const ul = items => ({ type: 'bulletList', content: items.map(t => ({ type: 'listItem', content: [p(t)] })) });
const h = (text, level = 3) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text }] });
const ISSUES = {
  'DEMO-1': {
    id: '10001', key: 'DEMO-1', self: `${BASE}/rest/api/3/issue/10001`,
    fields: {
      summary: 'Lock account after repeated failed logins',
      issuetype: { name: 'Story' }, status: { name: 'To Do' }, components: [{ name: 'Auth' }],
      description: { type: 'doc', version: 1, content: [
        p('As a registered user, I want my account to be locked after several failed login attempts, so that nobody can guess my password.'),
        h('Acceptance Criteria', 2),
        h('1. Failed attempts'), ul(['A login with a wrong password counts as a failed attempt.', 'The maximum number of failed attempts is configurable. The initial value is 5.']),
        h('2. Lock'), ul(['When the user reaches the maximum, the account is locked for a configurable period (initially 30 minutes).', 'While locked, the login button is disabled and a message shows when the user can try again.', 'The user can reset the password from the lock message.']),
        h('3. Notifications'), ul(['The user receives an email when the account is locked.', "Support admins receive an email with the user's name, email and the time of each failed attempt."]),
        h('4. Unlock'), ul(['When the period ends, the user can log in again.']),
        p('Design: https://www.figma.com/design/DemoFigmaFile01/Login?node-id=1-2'),
      ] },
      issuelinks: [{ type: { name: 'Relates' }, inwardIssue: { key: 'DEMO-2', fields: { summary: 'Lock message shows the wrong unlock time after DST change', issuetype: { name: 'Bug' }, status: { name: 'Closed' } } } }],
    },
  },
};
ISSUES['DEMO-3'] = { id: '10003', key: 'DEMO-3', self: `${BASE}/rest/api/3/issue/10003`, fields: {
  summary: 'Export monthly invoices as PDF', issuetype: { name: 'Story' }, status: { name: 'To Do' }, components: [{ name: 'Billing' }],
  description: { type: 'doc', version: 1, content: [p('As an accountant, I want to export all invoices of a month as one PDF.'), h('Acceptance Criteria', 2),
    ul(['The user picks a month and clicks Export.', 'The PDF lists every invoice of that month, newest first.', 'The file name is invoices-YYYY-MM.pdf.'])] },
  issuelinks: [] } };
const BASE_COMMENTS = [{ id: '1', author: { displayName: 'Demo BA' }, created: '2026-12-01T10:00:00.000+0000',
  body: { type: 'doc', version: 1, content: [p('Only wrong-password attempts count. Unknown emails do not count. The counter resets after a successful login.')] } }];
const FIGMA = { nodes: { '1:2': { document: { type: 'FRAME', name: 'Login', children: [
  { type: 'TEXT', characters: 'Email' }, { type: 'TEXT', characters: 'Password' }, { type: 'TEXT', characters: 'Log in' },
  { type: 'FRAME', name: 'Locked state', children: [{ type: 'TEXT', characters: 'Your account is locked. Try again in 30 minutes.' }, { type: 'TEXT', characters: 'Reset password' }] },
] } } } };

const send = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
http.createServer((req, res) => {
  let raw = '';
  req.on('data', d => (raw += d)).on('end', () => {
    const url = new URL(req.url, BASE);
    fs.appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), m: req.method, u: req.url, auth: !!req.headers.authorization, figmaToken: !!req.headers['x-figma-token'], body: raw.slice(0, 20000) }) + '\n');
    let m;
    if ((m = url.pathname.match(/^\/rest\/api\/[23]\/issue\/([A-Z]+-\d+)\/properties\/([\w-]+)$/))) {
      const k = m[1] + '/' + m[2];
      if (req.method === 'PUT') { state.props[k] = JSON.parse(raw); save(); return send(res, 200, {}); }
      return state.props[k] ? send(res, 200, { key: m[2], value: state.props[k] }) : send(res, 404, { errorMessages: ['The property was not found'] });
    }
    if ((m = url.pathname.match(/^\/rest\/api\/[23]\/issue\/([A-Z]+-\d+)\/comment$/))) {
      if (req.method === 'POST') { const c = { id: String(100 + state.comments.length), issue: m[1], author: { displayName: 'Story QA Review' }, created: new Date().toISOString(), body: JSON.parse(raw).body }; state.comments.push(c); save(); return send(res, 201, c); }
      const all = m[1] === 'DEMO-1' ? [...BASE_COMMENTS, ...(state.extraComments || []), ...state.comments.filter(c => c.issue === m[1])] : state.comments.filter(c => c.issue === m[1]);
      return send(res, 200, { startAt: 0, maxResults: 50, total: all.length, comments: all });
    }
    if ((m = url.pathname.match(/^\/rest\/api\/[23]\/issue\/([A-Z]+-\d+)$/))) return ISSUES[m[1]] ? send(res, 200, ISSUES[m[1]]) : send(res, 404, { errorMessages: ['Issue does not exist'] });
    if (/^\/rest\/api\/[23]\/search/.test(url.pathname)) { const issues = Object.values(ISSUES).map(i => ({ id: i.id, key: i.key, self: i.self, fields: { summary: i.fields.summary } }));
      return send(res, 200, { startAt: 0, maxResults: 50, total: issues.length, isLast: true, issues }); }
    if (/^\/figma\/v1\/files\//.test(url.pathname)) return send(res, 200, FIGMA);
    if (url.pathname === '/admin/extra-comment' && req.method === 'POST') { state.extraComments = [...(state.extraComments || []), JSON.parse(raw)]; save(); return send(res, 200, {}); }
    if (url.pathname === '/slack' || url.pathname === '/teams') { res.writeHead(200); return res.end('ok'); }
    send(res, 404, { errorMessages: ['mock: no route ' + req.method + ' ' + url.pathname] });
  });
}).listen(PORT, () => console.log('mock listening on ' + PORT));
