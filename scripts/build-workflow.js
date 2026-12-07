// Generates the n8n workflows in workflow/ from prompts/, the schemas below and scripts/lib/story.js.
// Run: node scripts/build-workflow.js
const fs = require('fs');
const path = require('path');
const lib = require('./lib/story');

const root = path.join(__dirname, '..');
const prompt = name => fs.readFileSync(path.join(root, 'prompts', name), 'utf8').trim();
const inline = (...fns) => fns.map(f => f.toString()).join('\n');

// ---------- JSON schemas for the structured output parsers ----------
const str = { type: 'string' };
const ids = { type: 'array', items: str };
const obj = (props, required = Object.keys(props)) => ({ type: 'object', required, properties: props });
const arr = items => ({ type: 'array', items });
const ANALYZE_SCHEMA = obj({
  requirements: arr(obj({ id: str, text: str })),
  clarifications: arr(obj({ id: str, text: str, source: str })),
  questions: arr(obj({ id: str, question: str, category: str, related: ids })),
  designFindings: arr(obj({ finding: str, type: { type: 'string', enum: ['missing-state', 'mismatch', 'copy'] }, related: ids })),
  score: arr(obj({ criterion: str, score: { type: 'number' }, max: { type: 'number' }, reason: str })),
  regressions: arr(obj({ key: str, check: str })),
});
const TC_SCHEMA = obj({
  testCases: arr(obj({
    previousId: str, changeReason: str, title: str, refs: ids, preconditions: str, steps: str, testData: str, expected: str,
    priority: { type: 'string', enum: ['High', 'Medium', 'Low'] },
    type: { type: 'string', enum: ['Positive', 'Negative', 'Boundary', 'Edge', 'UI', 'Regression'] },
    gherkin: obj({ given: ids, when: ids, then: ids }),
  })),
});

// ---------- node helpers ----------
const N = (name, type, typeVersion, parameters, [x, y], extra = {}) => ({
  id: name.toLowerCase().replace(/\W+/g, '-').replace(/^-|-$/g, ''), name, type, typeVersion, position: [Math.round(x * 220), Math.round(y * 180)], parameters, ...extra });
const code = (name, jsCode, pos, extra) => N(name, 'n8n-nodes-base.code', 2, { jsCode }, pos, extra);
const retry = { retryOnFail: true, maxTries: 4, waitBetweenTries: 5000 };
const chain = (name, sys, userText, pos, extra = {}) => N(name, '@n8n/n8n-nodes-langchain.chainLlm', 1.9, {
  promptType: 'define', text: userText, hasOutputParser: true, messages: { messageValues: [{ message: sys }] },
}, pos, { ...retry, ...extra });
const parser = (name, schema, [x, y]) => N(name, '@n8n/n8n-nodes-langchain.outputParserStructured', 1.3, {
  schemaType: 'manual', inputSchema: JSON.stringify(schema, null, 2),
}, [x, y + 1.2]);
const ifTrue = (name, expr, pos) => N(name, 'n8n-nodes-base.if', 2.2, {
  conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 }, combinator: 'and',
    conditions: [{ id: name.toLowerCase().replace(/\W+/g, ''), leftValue: expr, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }] },
  looseTypeValidation: true, options: {},
}, pos);
const JIRA = { jiraSoftwareCloudApi: { id: '', name: 'Jira Cloud account' } };
const jiraHttp = (name, method, url, pos, extra = {}, body) => N(name, 'n8n-nodes-base.httpRequest', 4.2, {
  method, url, authentication: 'predefinedCredentialType', nodeCredentialType: 'jiraSoftwareCloudApi',
  ...(body ? { sendBody: true, specifyBody: 'json', jsonBody: body } : {}), options: {},
}, pos, { credentials: JIRA, ...extra });
const set = (name, fields, pos) => N(name, 'n8n-nodes-base.set', 3.4, {
  assignments: { assignments: fields.map(([n, value, type], i) => ({ id: 'f' + i, name: n, value, type })) }, options: {},
}, pos);
const sticky = (name, content, [x, y], w = 420, h = 200, color = 5) => N(name, 'n8n-nodes-base.stickyNote', 1, { content, width: w, height: h, color }, [x, y]);
const PROP = 'story-qa-review';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'models/gemini-3.5-flash';
const BASE = "$('Get Story').first().json.self.split('/rest/')[0]";

// ---------- shared analysis group: Get Story … Analyze Story ----------
// Input item must carry json.storyKey. Reads $('Config') for maxQuestions and figmaEnabled.
function analysisGroup({ x0, withPrevious, tolerant }) {
  const buildStory = `${inline(lib.adfToText, lib.storyToText, lib.summarizeFigma)}
const issue = $('Get Story').first().json;
const comments = $('Get Comments').all().map(i => i.json).filter(c => c && c.body);
comments.sort((a, b) => String(a.created).localeCompare(String(b.created)));
// Only use Figma results fetched for THIS story (the node may hold an earlier loop run).
const wantFigma = !!$('Extract Figma Links').first().json.fileKey;
const design = wantFigma ? $('Fetch Figma').all().map(i => summarizeFigma(i.json)).filter(Boolean).join('\\n\\n') : '';
let text = storyToText(issue, comments, design);
${withPrevious ? `const prevRaw = $('Get Previous Review').first().json;
const previous = prevRaw && prevRaw.value && prevRaw.value.version ? prevRaw.value : null;
if (previous && previous.openQuestions.length) text += '\\n\\n## Previous open questions\\n\\n' + previous.openQuestions.map(q => q.id + ': ' + q.question).join('\\n');
const extra = $('Story Form').first().json['Extra context'] || '';
if (extra.trim()) text += '\\n\\n## Extra context from the tester\\n\\n' + extra.trim();` : 'const previous = null;'}
return [{ json: { key: issue.key, summary: issue.fields.summary, link: ${BASE} + '/browse/' + issue.key, storyText: text, previous, designUsed: !!design } }];`;

  const extractFigma = `${inline(lib.extractFigmaLinks)}
if (!$('Config').first().json.figmaEnabled) return [{ json: {} }];
const issue = $('Get Story').first().json;
const comments = $('Get Comments').all().map(i => i.json);
const links = extractFigmaLinks({ fields: issue.fields, comments });
const byFile = {};
for (const l of links) (byFile[l.fileKey] = byFile[l.fileKey] || []).push(l.nodeId);
const items = Object.entries(byFile).slice(0, 3).map(([fileKey, nodes]) => ({ json: { fileKey, nodeIds: nodes.filter(Boolean).join(',') } }));
return items.length ? items : [{ json: {} }];`;

  const x = i => x0 + i;
  const nodes = [
    N('Get Story', 'n8n-nodes-base.jira', 1, { jiraVersion: 'cloud', resource: 'issue', operation: 'get', issueKey: '={{ $json.storyKey }}', additionalFields: {} }, [x(0), 0], { credentials: JIRA }),
    N('Get Comments', 'n8n-nodes-base.jira', 1, { jiraVersion: 'cloud', resource: 'issueComment', operation: 'getAll', issueKey: "={{ $('Get Story').first().json.key }}", returnAll: true, options: {} },
      [x(1), 0], { credentials: JIRA, alwaysOutputData: true }),
  ];
  const links = [['Get Story', 'Get Comments']];
  let last = 'Get Comments', col = 2;
  if (withPrevious) {
    nodes.push(jiraHttp('Get Previous Review', 'GET', `={{ ${BASE} }}/rest/api/3/issue/{{ $('Get Story').first().json.key }}/properties/${PROP}`, [x(col), 0],
      { alwaysOutputData: true, onError: 'continueRegularOutput', executeOnce: true }));
    links.push([last, 'Get Previous Review']); last = 'Get Previous Review'; col++;
  }
  nodes.push(
    code('Extract Figma Links', extractFigma, [x(col), 0]),
    ifTrue('Has Figma?', '={{ !!$json.fileKey }}', [x(col + 1), 0]),
    N('Fetch Figma', 'n8n-nodes-base.httpRequest', 4.2, {
      method: 'GET',
      url: "={{ 'https://api.figma.com/v1/files/' + $json.fileKey + ($json.nodeIds ? '/nodes?ids=' + encodeURIComponent($json.nodeIds) : '?depth=3') }}",
      authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth', options: {},
    }, [x(col + 2), -0.8], { onError: 'continueRegularOutput', alwaysOutputData: true }),
    code('Build Story Text', buildStory, [x(col + 3), 0], { executeOnce: true }),
    chain('Analyze Story', '=' + prompt('01-analyze.md').replace('{{maxQuestions}}', "{{ $('Config').first().json.maxQuestions }}"), '={{ $json.storyText }}', [x(col + 4), 0], tolerant ? { onError: 'continueRegularOutput' } : {}),
    parser('Analyze Schema', ANALYZE_SCHEMA, [x(col + 4.4), 0]),
  );
  links.push([last, 'Extract Figma Links'], ['Extract Figma Links', 'Has Figma?'], ['Has Figma?', 'Fetch Figma', 0], ['Has Figma?', 'Build Story Text', 1],
    ['Fetch Figma', 'Build Story Text'], ['Build Story Text', 'Analyze Story']);
  const ai = [['Analyze Schema', 'ai_outputParser', 'Analyze Story']];
  return { nodes, links, ai, nextX: x(col + 5) };
}

// ---------- Workflow 1: interactive review form ----------
function reviewWorkflow() {
  const QUESTIONS_FORM = `const a = $('Analyze Story').first().json.output;
const fields = (a.questions || []).map(q => ({
  fieldLabel: q.id + '. ' + q.question,
  fieldType: 'textarea',
  placeholder: 'Leave empty if you do not know: it goes to Jira as an open question',
}));
fields.push({ fieldLabel: 'Anything else the test cases should know?', fieldType: 'textarea' });
return [{ json: { formFields: fields } }];`;

  const MERGE_ANSWERS = `const a = $('Analyze Story').first().json.output;
const story = $('Build Story Text').first().json;
const form = $('Answer Questions').first().json;
const answered = [], open = [];
for (const q of a.questions || []) {
  const label = Object.keys(form).find(k => k.startsWith(q.id + '. '));
  const ans = label ? String(form[label] || '').trim() : '';
  if (ans) answered.push({ id: 'A' + q.id.slice(1), question: q.question, answer: ans });
  else open.push(q);
}
const note = String(form['Anything else the test cases should know?'] || '').trim();
if (note) answered.push({ id: 'A0', question: 'Tester note', answer: note });
const previousTestCases = story.previous ? story.previous.testCases.map(t => ({ id: t.id, title: t.title, refs: t.refs, expected: t.expected || '' })) : [];
return [{ json: { requirements: [...a.requirements, ...a.clarifications], answered, open,
  designFindings: a.designFindings || [], regressions: a.regressions || [], previousTestCases } }];`;

  const COVERAGE = `${inline(lib.coverage)}
const ctx = $('Merge Answers').first().json;
const tcs = $input.first().json.output.testCases || [];
const c = coverage(ctx.requirements, ctx.answered, ctx.open, tcs);
const byId = Object.fromEntries([...ctx.requirements, ...ctx.answered.map(x => ({ id: x.id, text: x.question + ' -> ' + x.answer }))].map(r => [r.id, r]));
return [{ json: { testCases: tcs, hasGaps: c.uncovered.length > 0, uncovered: c.uncovered.map(id => byId[id]), existingTitles: tcs.map(t => t.title) } }];`;

  const FINALIZE = `${inline(lib.coverage, lib.scoreTotal, lib.tcHash, lib.diffRuns, lib.buildFeature, lib.chatPayload, lib.buildReviewComment)}
const ctx = $('Merge Answers').first().json;
const story = $('Build Story Text').first().json;
const a = $('Analyze Story').first().json.output;
const cfg = $('Config').first().json;
let tcs = $('Coverage Check').first().json.testCases;
if ($('Coverage Check').first().json.hasGaps && $('Fill Gaps').isExecuted) tcs = tcs.concat(...$('Fill Gaps').all().map(i => (i.json.output && i.json.output.testCases) || []));
const cov = coverage(ctx.requirements, ctx.answered, ctx.open, tcs);
const diff = diffRuns(story.previous, tcs, ctx.open);
const score = scoreTotal(a.score);
const openIds = new Set(ctx.open.map(q => q.id));
const row = (r, change, status) => ({
  'TC ID': story.key + '-' + r.id, 'Title': r.title, 'Requirement / Question': (r.refs || []).join(', '),
  'Preconditions': r.preconditions || '', 'Steps': r.steps || '', 'Test Data': r.testData || '', 'Expected Result': r.expected || '',
  'Priority': r.priority || '', 'Type': r.type || '', 'Blocked By': (r.refs || []).filter(x => openIds.has(x)).join(', ') || '-',
  'Change': change, 'Change Note': r.changeReason || '', 'Status': status });
const rows = diff.rows.map(r => row(r, r.change, 'Not Run')).concat(diff.removed.map(r => row(r, 'Removed', 'Retire')));
const comment = buildReviewComment({ score, testCount: tcs.length, coverage: cov, diff, open: ctx.open, answered: ctx.answered,
  designFindings: a.designFindings, uncovered: cov.uncovered });
const state = { version: 1, runAt: new Date().toISOString(), score: score.total,
  testCases: diff.rows.map(r => ({ id: r.id, title: r.title, refs: r.refs, expected: String(r.expected || '').slice(0, 200), hash: r.hash })),
  openQuestions: ctx.open.map(q => ({ id: q.id, question: q.question })) };
const lines = [\`Story quality: \${score.total}/100 (\${score.grade})\`, \`\${tcs.length} test cases, coverage \${cov.percent}%\`,
  \`\${ctx.open.length} open questions posted to Jira\`, \`\${(a.designFindings || []).length} design findings\`];
if (diff.isRerun) lines.push(\`Since last review: \${diff.summary.new} new, \${diff.summary.updated} updated, \${diff.summary.removed} removed, \${diff.summary.resolvedQuestions} questions resolved\`);
return [{ json: { rows, feature: buildFeature(story.key, story.summary, diff.rows), comment: JSON.stringify(comment), state,
  chat: chatPayload(cfg.chatType, 'QA review: ' + story.key + ' – ' + story.summary, lines, story.link),
  key: story.key, fileBase: story.key + '_TestCases' } }];`;

  const g = analysisGroup({ x0: 2, withPrevious: true });
  const X = g.nextX;
  const nodes = [
    N('Story Form', 'n8n-nodes-base.formTrigger', 2.7, {
      formTitle: 'Story QA Review',
      formDescription: 'Enter a Jira story key. The AI reads the story, its comments and its Figma design, asks you only what is still unclear, then builds traced test cases.',
      formFields: { values: [
        { fieldLabel: 'Jira Story Key', placeholder: 'PROJ-123', requiredField: true },
        { fieldLabel: 'Extra context', fieldType: 'textarea', placeholder: 'Optional: business rules or links not in Jira' },
      ] },
      responseMode: 'lastNode',
      options: { appendAttribution: false, buttonLabel: 'Review story' },
    }, [0, 0]),
    set('Config', [
      ['storyKey', "={{ $json['Jira Story Key'].trim().toUpperCase() }}", 'string'],
      ['maxQuestions', 12, 'number'],
      ['figmaEnabled', false, 'boolean'],
      ['postJiraComment', true, 'boolean'],
      ['saveReviewState', true, 'boolean'],
      ['chatWebhookUrl', '', 'string'],
      ['chatType', 'slack', 'string'],
    ], [1, 0]),
    ...g.nodes,
    code('Build Questions Form', QUESTIONS_FORM, [X, 0]),
    N('Answer Questions', 'n8n-nodes-base.form', 2.6, {
      operation: 'page', defineForm: 'json', jsonOutput: '={{ JSON.stringify($json.formFields) }}',
      options: { formTitle: "={{ 'Open questions for ' + $('Get Story').first().json.key }}",
        formDescription: "={{ 'Story quality score: ' + $('Analyze Story').first().json.output.score.reduce((s, x) => s + Math.min(x.score, x.max), 0) + '/100. Answer what you know; empty answers are posted to Jira as open questions for the BA.' }}",
        buttonLabel: 'Generate test cases' },
    }, [X + 1, 0]),
    code('Merge Answers', MERGE_ANSWERS, [X + 2, 0]),
    chain('Generate Test Cases', prompt('02-generate.md'), '={{ JSON.stringify($json, null, 1) }}', [X + 3, 0]),
    parser('Test Case Schema', TC_SCHEMA, [X + 3.4, 0]),
    code('Coverage Check', COVERAGE, [X + 4, 0]),
    ifTrue('Has Gaps?', '={{ $json.hasGaps }}', [X + 5, 0]),
    chain('Fill Gaps', prompt('03-gap-fill.md'), '={{ JSON.stringify({ uncovered: $json.uncovered, existingTitles: $json.existingTitles }, null, 1) }}', [X + 6, -0.8]),
    parser('Gap Schema', TC_SCHEMA, [X + 6.4, -0.8]),
    code('Finalize', FINALIZE, [X + 7, 0], { executeOnce: true }),
    // Branch 1 (top, runs first): save state, comment, notify
    ifTrue('Save State?', "={{ $('Config').first().json.saveReviewState }}", [X + 8, -2]),
    jiraHttp('Save Review State', 'PUT', `={{ ${BASE} }}/rest/api/3/issue/{{ $('Get Story').first().json.key }}/properties/${PROP}`, [X + 9, -2],
      { onError: 'continueRegularOutput' }, "={{ JSON.stringify($('Finalize').first().json.state) }}"),
    ifTrue('Post Comment?', "={{ $('Config').first().json.postJiraComment }}", [X + 8, -1.1]),
    N('Comment on Jira', 'n8n-nodes-base.jira', 1, { jiraVersion: 'cloud', resource: 'issueComment', operation: 'add', issueKey: "={{ $('Get Story').first().json.key }}",
      jsonParameters: true, commentJson: "={{ $('Finalize').first().json.comment }}", options: {} }, [X + 9, -1.1], { credentials: JIRA, onError: 'continueRegularOutput' }),
    ifTrue('Notify Chat?', "={{ !!$('Config').first().json.chatWebhookUrl }}", [X + 8, -0.3]),
    N('Send to Slack / Teams', 'n8n-nodes-base.httpRequest', 4.2, { method: 'POST', url: "={{ $('Config').first().json.chatWebhookUrl }}",
      sendBody: true, specifyBody: 'json', jsonBody: "={{ JSON.stringify($('Finalize').first().json.chat) }}", options: {} }, [X + 9, -0.3], { onError: 'continueRegularOutput' }),
    // Branch 2 (bottom, runs last): files back to the form
    N('Gherkin File', 'n8n-nodes-base.convertToFile', 1.2, { operation: 'toText', sourceProperty: 'feature', binaryPropertyName: 'feature',
      options: { fileName: "={{ $json.fileBase.replace('_TestCases', '') + '.feature' }}" } }, [X + 8, 0.8]),
    code('Rows', "return $('Finalize').first().json.rows.map(r => ({ json: r }));", [X + 9, 0.8]),
    N('To Excel', 'n8n-nodes-base.convertToFile', 1.2, { operation: 'xlsx', binaryPropertyName: 'data',
      options: { fileName: "={{ $('Finalize').first().json.fileBase + '.xlsx' }}", sheetName: 'Test Cases', headerRow: true } }, [X + 10, 0.8]),
    N('Download Files', 'n8n-nodes-base.form', 2.6, { operation: 'completion', respondWith: 'returnBinary', inputDataFieldName: 'data, feature',
      completionTitle: 'Test cases ready', completionMessage: 'Your Excel and Gherkin files are downloading. The review was posted on the Jira story.' }, [X + 11, 0.8]),
    N('AI Model (Gemini)', '@n8n/n8n-nodes-langchain.lmChatGoogleGemini', 1.2, { modelName: GEMINI_MODEL, options: { temperature: 0.2, maxOutputTokens: 65536 } },
      [X - 1, 2.4], { credentials: { googlePalmApi: { id: '', name: 'Google Gemini (PaLM) Api account' } } }),
    N('AI Model (Claude, optional)', '@n8n/n8n-nodes-langchain.lmChatAnthropic', 1.6, { model: { __rl: true, mode: 'list', value: 'claude-sonnet-5', cachedResultName: 'Claude Sonnet 5' }, options: { temperature: 0.2 } },
      [X + 1, 2.8]),
    sticky('Note: setup', '## Story QA Review\n1. Add your **Jira Cloud** credential to every Jira node and to *Get Previous Review* / *Save Review State*.\n2. Add a **Gemini** key to *AI Model (Gemini)*.\n3. Optional: on *Fetch Figma* choose a **Header Auth** credential (name `X-Figma-Token`, value your Figma token), then set **Config → figmaEnabled** to true.\n4. Optional: Slack or Teams webhook URL in **Config** (`chatType`: slack | teams).\n5. Activate, then open the form URL.', [0, -2.6], 520, 260, 4),
    sticky('Note: model', '## Switch the AI model\nGemini (free tier) is connected to all three AI steps. To use Claude, add an Anthropic credential to the Claude node and connect it to *Analyze Story*, *Generate Test Cases* and *Fill Gaps* instead.', [X + 2.5, 2.3], 420, 170, 5),
  ];
  const links = [
    ['Story Form', 'Config'], ['Config', 'Get Story'], ...g.links,
    ['Analyze Story', 'Build Questions Form'], ['Build Questions Form', 'Answer Questions'], ['Answer Questions', 'Merge Answers'],
    ['Merge Answers', 'Generate Test Cases'], ['Generate Test Cases', 'Coverage Check'], ['Coverage Check', 'Has Gaps?'],
    ['Has Gaps?', 'Fill Gaps', 0], ['Has Gaps?', 'Finalize', 1], ['Fill Gaps', 'Finalize'],
    ['Finalize', 'Save State?'], ['Save State?', 'Save Review State', 0],
    ['Finalize', 'Post Comment?'], ['Post Comment?', 'Comment on Jira', 0],
    ['Finalize', 'Notify Chat?'], ['Notify Chat?', 'Send to Slack / Teams', 0],
    ['Finalize', 'Gherkin File'], ['Gherkin File', 'Rows'], ['Rows', 'To Excel'], ['To Excel', 'Download Files'],
  ];
  const ai = [...g.ai,
    ...['Analyze Story', 'Generate Test Cases', 'Fill Gaps'].map(t => ['AI Model (Gemini)', 'ai_languageModel', t]),
    ['Test Case Schema', 'ai_outputParser', 'Generate Test Cases'], ['Gap Schema', 'ai_outputParser', 'Fill Gaps']];
  return assemble('Story QA Review', nodes, links, ai);
}

// ---------- Workflow 2: scheduled sprint readiness ----------
function sprintWorkflow() {
  const SCORE = `${inline(lib.scoreTotal, lib.buildReviewComment)}
const res = $('Analyze Story').first().json;
const story = $('Build Story Text').first().json;
const a = res.output;
if (!a) return [{ json: { key: story.key, summary: story.summary, link: story.link, failed: String((res.error && (res.error.message || res.error)) || 'AI step failed').slice(0, 160) } }];
const score = scoreTotal(a.score);
const comment = buildReviewComment({ score, open: a.questions || [], designFindings: a.designFindings || [] });
return [{ json: { key: story.key, summary: story.summary, link: story.link, score: score.total, grade: score.grade,
  openQuestions: (a.questions || []).length, designFindings: (a.designFindings || []).length,
  weakest: score.breakdown.slice().sort((x, y) => x.score / x.max - y.score / y.max)[0], comment: JSON.stringify(comment) } }];`;

  const REPORT = `${inline(lib.chatPayload)}
const cfg = $('Config').first().json;
const all = $input.all().map(i => i.json).filter(r => r.key);
const rows = all.filter(r => !r.failed).sort((a, b) => a.score - b.score);
const failed = all.filter(r => r.failed);
if (!all.length) return [{ json: { empty: true } }];
const avg = rows.length ? Math.round(rows.reduce((s, r) => s + r.score, 0) / rows.length) : 0;
const ready = rows.filter(r => r.grade === 'Ready').length;
const lines = [\`\${rows.length} \${rows.length === 1 ? 'story' : 'stories'} · average \${avg}/100 · \${ready} ready, \${rows.length - ready} need work\` + (failed.length ? \` · \${failed.length} skipped\` : ''),
  ...rows.map(r => \`\${r.key} — \${r.score}/100 (\${r.grade}) · \${r.openQuestions} open questions\` + (r.designFindings ? \` · \${r.designFindings} design findings\` : '') +
    (r.weakest && r.grade !== 'Ready' ? \` · weakest: \${r.weakest.criterion}\` : '') + \` · \${r.link}\`),
  ...failed.map(r => \`\${r.key} — skipped, AI error: \${r.failed} · \${r.link}\`)];
return [{ json: { rows, avg, chat: chatPayload(cfg.chatType, 'Sprint readiness report', lines, null), text: lines.join('\\n') } }];`;

  const g = analysisGroup({ x0: 5, withPrevious: false, tolerant: true });
  const X = g.nextX;
  const nodes = [
    N('Every Sunday 9:00', 'n8n-nodes-base.scheduleTrigger', 1.2, { rule: { interval: [{ field: 'weeks', triggerAtDay: [0], triggerAtHour: 9 }] } }, [0, -0.6]),
    N('Run now', 'n8n-nodes-base.manualTrigger', 1, {}, [0, 0.6]),
    set('Config', [
      ['jql', 'sprint in futureSprints() AND issuetype = Story ORDER BY rank', 'string'],
      ['maxStories', 25, 'number'],
      ['pauseSeconds', 10, 'number'],
      ['maxQuestions', 8, 'number'],
      ['figmaEnabled', false, 'boolean'],
      ['postJiraComment', false, 'boolean'],
      ['chatWebhookUrl', '', 'string'],
      ['chatType', 'slack', 'string'],
    ], [1, 0]),
    N('Find Stories', 'n8n-nodes-base.jira', 1, { jiraVersion: 'cloud', resource: 'issue', operation: 'getAll', returnAll: false, limit: "={{ $json.maxStories }}",
      options: { jql: '={{ $json.jql }}', fields: 'summary' } }, [2, 0], { credentials: JIRA }),
    N('Each Story', 'n8n-nodes-base.splitInBatches', 3, { batchSize: 1, options: {} }, [3, 0]),
    set('Story Key', [['storyKey', '={{ $json.key }}', 'string']], [4, 0]),
    ...g.nodes,
    code('Score Story', SCORE, [X, 0]),
    ifTrue('Post Comment?', "={{ $('Config').first().json.postJiraComment && !$json.failed }}", [X + 1, 0]),
    N('Comment on Jira', 'n8n-nodes-base.jira', 1, { jiraVersion: 'cloud', resource: 'issueComment', operation: 'add', issueKey: "={{ $('Score Story').first().json.key }}",
      jsonParameters: true, commentJson: "={{ $('Score Story').first().json.comment }}", options: {} }, [X + 2, -0.8], { credentials: JIRA, onError: 'continueRegularOutput' }),
    N('Pause (rate limit)', 'n8n-nodes-base.wait', 1.1, { resume: 'timeInterval', amount: "={{ $('Config').first().json.pauseSeconds }}", unit: 'seconds' }, [X + 3, 0]),
    code('Next Story', "return [{ json: $('Score Story').first().json }];", [X + 4, 0]),
    code('Readiness Report', REPORT, [4, -2]),
    ifTrue('Notify Chat?', "={{ !!$('Config').first().json.chatWebhookUrl && !$json.empty }}", [5, -2]),
    N('Send to Slack / Teams', 'n8n-nodes-base.httpRequest', 4.2, { method: 'POST', url: "={{ $('Config').first().json.chatWebhookUrl }}",
      sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.chat) }}', options: {} }, [6, -2]),
    N('AI Model (Gemini)', '@n8n/n8n-nodes-langchain.lmChatGoogleGemini', 1.2, { modelName: GEMINI_MODEL, options: { temperature: 0.2, maxOutputTokens: 65536 } },
      [X - 1.5, 2.4], { credentials: { googlePalmApi: { id: '', name: 'Google Gemini (PaLM) Api account' } } }),
    sticky('Note: sprint', '## Sprint Readiness\nRuns every Sunday at 9:00 (or click *Run now*). Scores every story the **Config → jql** finds, then sends one report to Slack or Teams, weakest stories first.\nSet `postJiraComment` to true to also post each story\'s score and open questions on the story.', [0, -3], 520, 220, 4),
  ];
  const links = [
    ['Every Sunday 9:00', 'Config'], ['Run now', 'Config'], ['Config', 'Find Stories'], ['Find Stories', 'Each Story'],
    ['Each Story', 'Readiness Report', 0], ['Each Story', 'Story Key', 1], ['Story Key', 'Get Story'], ...g.links,
    ['Analyze Story', 'Score Story'], ['Score Story', 'Post Comment?'], ['Post Comment?', 'Comment on Jira', 0], ['Post Comment?', 'Pause (rate limit)', 1],
    ['Comment on Jira', 'Pause (rate limit)'], ['Pause (rate limit)', 'Next Story'], ['Next Story', 'Each Story'],
    ['Readiness Report', 'Notify Chat?'], ['Notify Chat?', 'Send to Slack / Teams', 0],
  ];
  const ai = [...g.ai, ['AI Model (Gemini)', 'ai_languageModel', 'Analyze Story']];
  return assemble('Sprint Readiness Report', nodes, links, ai);
}

function assemble(name, nodes, links, ai) {
  // Form trigger and form pages need a webhookId (it is their URL path). Derive a stable one from names.
  const crypto = require('crypto');
  nodes.filter(n => /formTrigger|.form$/.test(n.type)).forEach(n => {
    const h = crypto.createHash('sha1').update(name + '/' + n.name).digest('hex');
    n.webhookId = [h.slice(0, 8), h.slice(8, 12), '4' + h.slice(13, 16), '8' + h.slice(17, 20), h.slice(20, 32)].join('-');
  });
  const connections = {};
  const add = (from, type, out, to) => {
    const c = (connections[from] = connections[from] || {});
    const outs = (c[type] = c[type] || []);
    while (outs.length <= out) outs.push([]);
    outs[out].push({ node: to, type, index: 0 });
  };
  links.forEach(([from, to, out = 0]) => add(from, 'main', out, to));
  ai.forEach(([from, type, to]) => add(from, type, 0, to));
  const names = new Set(nodes.map(n => n.name));
  if (names.size !== nodes.length) throw new Error(name + ': duplicate node names');
  for (const [from, c] of Object.entries(connections)) {
    if (!names.has(from)) throw new Error(`${name}: unknown node ${from}`);
    Object.values(c).flat(2).forEach(l => { if (!names.has(l.node)) throw new Error(`${name}: unknown node ${l.node}`); });
  }
  // Every Code node must at least parse.
  nodes.filter(n => n.type === 'n8n-nodes-base.code').forEach(n => {
    try { new Function('$', '$input', `return (async () => { ${n.parameters.jsCode} })`); } catch (e) { throw new Error(`${name} / ${n.name}: ${e.message}`); }
  });
  return { name, nodes, connections, settings: { executionOrder: 'v1' }, pinData: {}, meta: { templateCredsSetupCompleted: false }, tags: [] };
}

const outDir = path.join(root, 'workflow');
fs.mkdirSync(outDir, { recursive: true });
for (const [file, wf] of [['story-qa-review.json', reviewWorkflow()], ['sprint-readiness.json', sprintWorkflow()]]) {
  fs.writeFileSync(path.join(outDir, file), JSON.stringify(wf, null, 2) + '\n');
  console.log('Wrote workflow/' + file + ' - ' + wf.nodes.length + ' nodes');
}
