// Run with: node --test scripts/lib
const test = require('node:test');
const assert = require('node:assert');
const { adfToText, storyToText, coverage, extractFigmaLinks, summarizeFigma, scoreTotal, diffRuns, buildFeature, chatPayload, buildReviewComment } = require('./story');

test('extractFigmaLinks finds file and design links with node ids, deduplicated', () => {
  const fields = { design: [{ url: 'https://www.figma.com/file/DemoFile1234567890?node-id=100%3A200' }],
    description: 'see https://www.figma.com/design/AbCdEfGhIjKlMn/App?node-id=12-34&t=x and again https://www.figma.com/file/DemoFile1234567890?node-id=100%3A200' };
  const links = extractFigmaLinks(fields);
  assert.strictEqual(links.length, 2);
  assert.deepStrictEqual(links.map(l => [l.fileKey, l.nodeId]), [['DemoFile1234567890', '100:200'], ['AbCdEfGhIjKlMn', '12:34']]);
});

test('summarizeFigma lists frames and texts', () => {
  const resp = { nodes: { '1:2': { document: { type: 'FRAME', name: 'Login screen', children: [
    { type: 'TEXT', characters: 'Enter your password' }, { type: 'TEXT', characters: 'Enter your password' },
    { type: 'FRAME', name: 'Locked', children: [{ type: 'TEXT', characters: 'Try later', visible: false }] }] } } } };
  const s = summarizeFigma(resp);
  assert.match(s, /\[FRAME\] Login screen/);
  assert.strictEqual((s.match(/Enter your password/g) || []).length, 1);
  assert.doesNotMatch(s, /Try later/);
});

test('scoreTotal clamps and grades', () => {
  const r = scoreTotal([{ criterion: 'a', score: 30, max: 25 }, { criterion: 'b', score: 10, max: 25 }]);
  assert.strictEqual(r.total, 70);
  assert.strictEqual(r.grade, 'Needs work');
  assert.strictEqual(r.breakdown[0].score, 25);
});

test('diffRuns keeps ids, flags changes, removed and resolved', () => {
  const first = diffRuns(null, [{ title: 'A', refs: ['R1'] }, { title: 'B', refs: ['R2'] }], [{ id: 'Q1' }, { id: 'Q2' }]);
  assert.deepStrictEqual(first.rows.map(r => [r.id, r.change]), [['TC-001', 'New'], ['TC-002', 'New']]);
  const prev = { testCases: first.rows.map(r => ({ id: r.id, title: r.title, hash: r.hash })), openQuestions: [{ id: 'Q1' }, { id: 'Q2' }] };
  const second = diffRuns(prev, [
    { title: 'A', refs: ['R1'], previousId: 'TC-001' },
    { title: 'C', refs: ['A2'] },
  ], [{ id: 'Q1' }]);
  assert.deepStrictEqual(second.rows.map(r => [r.id, r.change]), [['TC-001', 'Unchanged'], ['TC-003', 'New']]);
  assert.deepStrictEqual(second.removed.map(r => r.id), ['TC-002']);
  assert.deepStrictEqual(second.resolved.map(q => q.id), ['Q2']);
  const third = diffRuns(prev, [{ title: 'A reworded', refs: ['R1'], previousId: 'TC-001' }, { title: 'B', refs: ['A2'], previousId: 'TC-002', changeReason: 'Limit is now 5' }], []);
  assert.deepStrictEqual(third.rows.map(r => [r.id, r.change, r.changeReason]), [['TC-001', 'Unchanged', ''], ['TC-002', 'Updated', 'Limit is now 5']]);
});

test('buildFeature writes tagged scenarios', () => {
  const f = buildFeature('DEMO-1', 'Lock account', [{ id: 'TC-001', title: 'Lock after 5', refs: ['R1', 'Q2'],
    gherkin: { given: ['a user', 'max is 5'], when: ['5 wrong passwords'], then: ['account is locked'] } }]);
  assert.match(f, /@DEMO-1\nFeature: Lock account/);
  assert.match(f, /@TC-001 @R1 @Q2\n  Scenario: Lock after 5\n    Given a user\n    And max is 5\n    When 5 wrong passwords\n    Then account is locked/);
});

test('buildReviewComment builds valid-looking ADF with all sections', () => {
  const score = scoreTotal([{ criterion: 'Clear AC', score: 20, max: 25, reason: 'no limits' }]);
  const doc = buildReviewComment({ score, testCount: 3, coverage: { percent: 100, covered: 2, total: 2 },
    diff: { isRerun: true, resolved: [{ id: 'Q2' }], summary: { new: 1, updated: 0, unchanged: 2, removed: 1, resolvedQuestions: 1 } },
    open: [{ id: 'Q1', question: 'Max length?', category: 'Boundary', related: ['R1'] }],
    designFindings: [{ type: 'mismatch', finding: '8 fixed boxes', related: ['R2'] }],
    answered: [{ question: 'Per user?', answer: 'Yes' }] });
  const text = JSON.stringify(doc);
  assert.strictEqual(doc.type, 'doc');
  for (const s of ['Story quality 80/100', 'Since the last review', '(Q2)', 'Open questions', 'Design findings', 'Assumptions', 'Max length?']) assert.ok(text.includes(s), s);
  // ADF: every listItem holds a paragraph, every text node has text
  const walk = n => { if (n.type === 'text') assert.ok(typeof n.text === 'string'); (n.content || []).forEach(walk); };
  walk(doc);
});

test('chatPayload builds slack and teams shapes', () => {
  assert.match(chatPayload('slack', 'T', ['a'], 'http://x').text, /\*T\*\n• a\n<http:\/\/x\|Open in Jira>/);
  const t = chatPayload('teams', 'T', ['a'], 'http://x');
  assert.strictEqual(t.attachments[0].content.type, 'AdaptiveCard');
});

test('adfToText handles plain strings and ADF', () => {
  assert.strictEqual(adfToText('hello'), 'hello');
  const adf = { type: 'doc', content: [
    { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'AC' }] },
    { type: 'bulletList', content: [
      { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] },
      { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { text: '@Ali' } }, { type: 'text', text: ' two' }] }] },
    ] },
  ] };
  const out = adfToText(adf);
  assert.match(out, /### AC/);
  assert.match(out, /- one/);
  assert.match(out, /- @Ali two/);
});

test('storyToText includes links and comments', () => {
  const issue = { key: 'DEMO-1', fields: { summary: 'Login', issuetype: { name: 'Story' }, status: { name: 'To Do' }, description: 'AC: lock after 3 tries',
    issuelinks: [{ inwardIssue: { key: 'DEMO-2', fields: { summary: 'Lock bug', issuetype: { name: 'Bug' }, status: { name: 'Closed' } } } }] } };
  const text = storyToText(issue, [{ author: { displayName: 'BA' }, created: '2026-11-01T10:00', body: 'Lock is per user' }]);
  assert.match(text, /DEMO-2 \[Bug\]/);
  assert.match(text, /BA — 2026-11-01\nLock is per user/);
});

test('coverage finds uncovered and drops unknown refs', () => {
  const tcs = [{ title: 'a', refs: ['R1', 'Q1'] }, { title: 'b', refs: ['R9'] }];
  const c = coverage([{ id: 'R1' }, { id: 'R2' }], [{ id: 'A1' }], [{ id: 'Q1' }], tcs);
  assert.deepStrictEqual(c.uncovered, ['R2', 'A1']);
  assert.deepStrictEqual(c.invalid, ['b: R9']);
  assert.strictEqual(c.percent, 33);
  assert.deepStrictEqual(tcs[1].refs, []);
});
