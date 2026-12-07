// Pure helpers used inside the n8n Code nodes. Kept here so they can be unit-tested;
// scripts/build-workflow.js inlines each function's source into the workflows.
// Each function must be self-contained (no closures over module scope) except where
// it calls another helper that the builder inlines alongside it.

/** Converts a Jira description or comment body (ADF object, or plain/wiki string) to text. */
function adfToText(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(adfToText).join('');
  const kids = () => (node.content || []).map(adfToText).join('');
  switch (node.type) {
    case 'text': return node.text || '';
    case 'hardBreak': return '\n';
    case 'mention': return (node.attrs && node.attrs.text) || '@user';
    case 'emoji': return (node.attrs && node.attrs.text) || '';
    case 'inlineCard': case 'blockCard': return (node.attrs && node.attrs.url) || '';
    case 'heading': return '#'.repeat((node.attrs && node.attrs.level) || 2) + ' ' + kids() + '\n\n';
    case 'paragraph': return kids() + '\n\n';
    case 'listItem': return '- ' + kids().trim().replace(/\n+/g, '\n  ') + '\n';
    case 'bulletList': case 'orderedList': return kids() + '\n';
    case 'codeBlock': return '```\n' + kids() + '\n```\n\n';
    case 'tableRow': return '| ' + (node.content || []).map(c => adfToText(c).trim()).join(' | ') + ' |\n';
    default: return kids();
  }
}

/** Builds the text the analyse prompt reads from a Jira issue, its comments and an optional design summary. */
function storyToText(issue, comments, design) {
  const f = issue.fields || {};
  const links = (f.issuelinks || []).map(l => {
    const o = l.outwardIssue || l.inwardIssue || {};
    const of = o.fields || {};
    return `- ${o.key} [${(of.issuetype || {}).name || '?'}] [${(of.status || {}).name || '?'}] ${of.summary || ''}`;
  });
  const cm = (comments || []).map(c =>
    `### ${(c.author || {}).displayName || 'Unknown'} — ${(c.created || '').slice(0, 10)}\n${adfToText(c.body).trim()}`);
  const parts = [
    `# ${issue.key}: ${f.summary || ''}`,
    `Type: ${(f.issuetype || {}).name || '?'} | Status: ${(f.status || {}).name || '?'} | Components: ${(f.components || []).map(c => c.name).join(', ') || '-'}`,
    '## Description', adfToText(f.description).trim() || '(empty)',
    '## Linked issues', links.join('\n') || '(none)',
    '## Comments (oldest first)', cm.join('\n\n') || '(none)',
  ];
  if (design) parts.push('## Design (from Figma)', design);
  return parts.join('\n\n');
}

/** Finds Figma file/design links (with node ids) anywhere in the issue fields and comments. */
function extractFigmaLinks(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value || '');
  const re = /https?:\/\/(?:www\.)?figma\.com\/(?:file|design|proto)\/([A-Za-z0-9]{10,})[^\s"'<>)\]]*/g;
  const out = new Map();
  let m;
  while ((m = re.exec(text))) {
    const url = m[0].replace(/\\u0026/g, '&').replace(/&amp;/g, '&');
    const node = /node-id=([0-9]+(?:%3A|:|-)[0-9]+)/i.exec(url);
    const nodeId = node ? decodeURIComponent(node[1]).replace('-', ':') : '';
    const k = m[1] + '|' + nodeId;
    if (!out.has(k)) out.set(k, { fileKey: m[1], nodeId, url });
  }
  return [...out.values()];
}

/** Turns a Figma /v1/files/:key/nodes response into a short outline: frame names and their texts. */
function summarizeFigma(resp, maxChars) {
  const limit = maxChars || 6000;
  const lines = [];
  const walk = (n, depth) => {
    if (!n || n.visible === false) return;
    if (['CANVAS', 'FRAME', 'SECTION', 'COMPONENT', 'COMPONENT_SET'].includes(n.type) && depth <= 2) lines.push('  '.repeat(depth) + '[' + n.type + '] ' + n.name);
    if (n.type === 'TEXT' && n.characters && n.characters.trim()) lines.push('  '.repeat(Math.min(depth, 4)) + '- "' + n.characters.trim().replace(/\s+/g, ' ').slice(0, 160) + '"');
    (n.children || []).forEach(c => walk(c, depth + 1));
  };
  Object.values((resp && resp.nodes) || {}).forEach(v => v && walk(v.document, 0));
  if (resp && resp.document) walk(resp.document, 0);
  const seen = new Set();
  const text = lines.filter(l => (seen.has(l) ? false : seen.add(l))).join('\n');
  return text.length > limit ? text.slice(0, limit) + '\n…(truncated)' : text;
}

/** Recomputes the quality score from the model's breakdown so the total is never the model's arithmetic. */
function scoreTotal(breakdown) {
  const rows = (breakdown || []).map(b => ({ ...b, score: Math.max(0, Math.min(Number(b.score) || 0, Number(b.max) || 0)) }));
  const max = rows.reduce((s, b) => s + (Number(b.max) || 0), 0);
  const got = rows.reduce((s, b) => s + b.score, 0);
  const total = max ? Math.round((got / max) * 100) : 0;
  const grade = total >= 80 ? 'Ready' : total >= 60 ? 'Needs work' : 'Not ready';
  return { total, grade, breakdown: rows };
}

/** Checks test-case refs against known ids and reports what is uncovered. */
function coverage(requirements, answered, open, testCases) {
  const must = [...requirements.map(r => r.id), ...answered.map(a => a.id)];
  const known = new Set([...must, ...open.map(q => q.id)]);
  const map = {};
  const invalid = [];
  testCases.forEach((tc, i) => {
    const refs = (tc.refs || []).filter(r => known.has(r));
    (tc.refs || []).filter(r => !known.has(r)).forEach(r => invalid.push(`${tc.title || 'TC ' + (i + 1)}: ${r}`));
    tc.refs = refs;
    refs.forEach(r => (map[r] = map[r] || []).push(i));
  });
  const uncovered = must.filter(id => !map[id]);
  const covered = must.length - uncovered.length;
  return { map, uncovered, invalid, percent: must.length ? Math.round((covered / must.length) * 100) : 100, total: must.length, covered };
}

/** Short stable hash of a test case's content, used to detect changes between runs. */
function tcHash(tc) {
  const s = [tc.title, tc.preconditions, tc.steps, tc.testData, tc.expected, (tc.refs || []).join(',')].join('\u0001');
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * Assigns stable TC ids and a change status against the previous run.
 * prev: { testCases: [{ id, title, hash }], openQuestions: [{ id, question }] } or null.
 * current test cases may carry previousId (set by the model when it kept a case) and changeReason.
 */
function diffRuns(prev, testCases, openQuestions) {
  const prevTcs = (prev && prev.testCases) || [];
  const byId = Object.fromEntries(prevTcs.map(t => [t.id, t]));
  let next = prevTcs.reduce((m, t) => Math.max(m, Number(String(t.id).replace(/\D/g, '')) || 0), 0);
  const used = new Set();
  const rows = testCases.map(tc => {
    const p = tc.previousId && byId[tc.previousId] && !used.has(tc.previousId) ? byId[tc.previousId] : null;
    let id;
    if (p) { id = p.id; used.add(p.id); } else { next += 1; id = 'TC-' + String(next).padStart(3, '0'); }
    const hash = tcHash(tc);
    // Rewording is not a change: the model states what changed in changeReason (empty = same behaviour and expected result).
    const reason = String(tc.changeReason || '').trim();
    const change = !p ? 'New' : reason ? 'Updated' : 'Unchanged';
    return { ...tc, id, hash, change, changeReason: p ? reason : '' };
  });
  const removed = prevTcs.filter(t => !used.has(t.id));
  const openNow = new Set((openQuestions || []).map(q => q.id));
  const resolved = ((prev && prev.openQuestions) || []).filter(q => !openNow.has(q.id));
  const count = c => rows.filter(r => r.change === c).length;
  return { rows, removed, resolved, isRerun: !!prev,
    summary: { new: count('New'), updated: count('Updated'), unchanged: count('Unchanged'), removed: removed.length, resolvedQuestions: resolved.length } };
}

/** Builds a Gherkin .feature file. Tags carry the TC id, requirement refs and blocking questions. */
function buildFeature(storyKey, summary, rows) {
  const esc = s => String(s || '').replace(/\s+/g, ' ').trim();
  const lines = [`@${storyKey}`, `Feature: ${esc(summary)}`, ''];
  for (const r of rows) {
    const g = r.gherkin || {};
    const tags = [r.id, ...(r.refs || [])].map(t => '@' + t.replace(/\s+/g, '_'));
    lines.push('  ' + tags.join(' '));
    lines.push(`  Scenario: ${esc(r.title)}`);
    const block = (kw, arr) => (arr || []).filter(Boolean).forEach((s, i) => lines.push(`    ${i ? 'And' : kw} ${esc(s)}`));
    block('Given', g.given); block('When', g.when); block('Then', g.then);
    lines.push('');
  }
  return lines.join('\n');
}

/** Builds a chat message payload for a Slack incoming webhook or a Teams Workflows webhook. */
function chatPayload(kind, title, lines, link) {
  if (kind === 'teams') {
    return { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: {
      $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
      body: [{ type: 'TextBlock', size: 'Medium', weight: 'Bolder', text: title, wrap: true },
        ...lines.map(l => ({ type: 'TextBlock', text: l, wrap: true, spacing: 'Small' }))],
      actions: link ? [{ type: 'Action.OpenUrl', title: 'Open in Jira', url: link }] : [] } }] };
  }
  const text = `*${title}*\n` + lines.map(l => '• ' + l).join('\n') + (link ? `\n<${link}|Open in Jira>` : '');
  return { text };
}

/**
 * Builds the Jira review comment as an ADF document.
 * r: { score, testCount?, coverage?, diff?, open, answered?, designFindings, uncovered? }
 */
function buildReviewComment(r) {
  const t = (s, marks) => ({ type: 'text', text: String(s), ...(marks ? { marks } : {}) });
  const p = (...c) => ({ type: 'paragraph', content: c });
  const h = s => ({ type: 'heading', attrs: { level: 3 }, content: [t(s)] });
  const list = (kind, items) => ({ type: kind, content: items.map(c => ({ type: 'listItem', content: [p(...c)] })) });
  const b = [{ type: 'strong' }], em = [{ type: 'em' }];
  const s = r.score;
  let head = `Story quality ${s.total}/100 (${s.grade})`;
  if (r.testCount != null) head += ` · ${r.testCount} test cases · requirement coverage ${r.coverage.percent}% (${r.coverage.covered}/${r.coverage.total})`;
  const content = [p(t('QA story review: ', b), t(head + '.'))];
  if (r.diff && r.diff.isRerun) {
    const d = r.diff.summary;
    content.push(p(t('Since the last review: ', b), t(`${d.new} new, ${d.updated} updated, ${d.unchanged} unchanged, ${d.removed} removed test cases; ${d.resolvedQuestions} questions resolved` +
      (r.diff.resolved.length ? ' (' + r.diff.resolved.map(q => q.id).join(', ') + ')' : '') + '.')));
  }
  content.push(h('Quality score'), list('bulletList', s.breakdown.map(x => [t(`${x.criterion}: ${x.score}/${x.max}`, b), t(x.reason ? ' — ' + x.reason : '')])));
  if (r.open.length) content.push(h('Open questions'), list('orderedList', r.open.map(q => [t(q.id + ' ', b), t(q.question),
    t('  [' + q.category + ((q.related || []).length ? ', ' + q.related.join(', ') : '') + ']', em)])));
  if ((r.designFindings || []).length) content.push(h('Design findings'), list('bulletList', r.designFindings.map(f => [t('[' + f.type + '] ', b), t(f.finding),
    t((f.related || []).length ? '  (' + f.related.join(', ') + ')' : '', em)])));
  if ((r.answered || []).length) content.push(h('Assumptions used for test design (please confirm)'), list('orderedList', r.answered.map(x => [t(x.question + ': ', b), t(x.answer)])));
  if ((r.uncovered || []).length) content.push(p(t('Not covered: ' + r.uncovered.join(', '), em)));
  content.push(p(t('Generated by Story QA Review (n8n).', em)));
  return { type: 'doc', version: 1, content };
}

module.exports = { adfToText, storyToText, extractFigmaLinks, summarizeFigma, scoreTotal, coverage, tcHash, diffRuns, buildFeature, chatPayload, buildReviewComment };
