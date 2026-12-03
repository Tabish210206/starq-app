const fs = require('node:fs');
const path = require('node:path');

const template = (title, content) => `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>STARQ - ${title}</title>
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; color: #333; max-width: 800px; margin: 0 auto; padding: 20px; }
        h1, h2, h3 { color: #1a1a1a; }
        h1 { border-bottom: 2px solid #0052cc; padding-bottom: 10px; }
        footer { margin-top: 40px; padding-top: 20px; border-top: 1px solid #ddd; color: #444; }
        a { color: #004ab5; }
    </style>
</head>
<body>
    <header><a href="index.html">STARQ · Legal and Privacy</a></header>
    <main>
${content}
    </main>
    <footer>
        <a href="privacy.html">Privacy Policy</a> ·
        <a href="delete-account.html">Delete account</a> ·
        <a href="terms.html">Terms</a> ·
        <a href="refund.html">Cancellation and refunds</a>
    </footer>
</body>
</html>`;

const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);

const fields = Object.fromEntries([
    'LEGAL_ENTITY_NAME', 'LEGAL_REGISTERED_ADDRESS', 'LEGAL_EFFECTIVE_DATE',
    'LEGAL_GRIEVANCE_OFFICER', 'LEGAL_SUPPORT_PHONE', 'LEGAL_JURISDICTION',
    'LEGAL_HOSTING_PROVIDER', 'LEGAL_SMS_PROVIDER', 'LEGAL_FINANCIAL_RETENTION',
    'LEGAL_BACKUP_RETENTION',
].map((name) => [name, process.env[name]?.trim() || `[${name}]`]));

for (const name of ['LEGAL_SUPPORT_EMAIL', 'LEGAL_GRIEVANCE_EMAIL']) {
    const email = process.env[name]?.trim() || (name === 'LEGAL_SUPPORT_EMAIL'
        ? 'support@example.invalid' : 'grievance@example.invalid');
    if (!/^[\w.+-]+@[\w.-]+\.[a-z]+$/i.test(email)) {
        throw new Error(`${name} must be a plain email address`);
    }
    fields[name] = email;
}

function inline(markdown) {
    return markdown.split(/(\[[^\]\n]+\]\((?:[a-z-]+\.html|mailto:[^)\s]+)\)|\*\*[^*]+\*\*|\*[^*]+\*)/g)
        .map((part) => {
            const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
            if (link) return `<a href="${escapeHtml(link[2])}">${escapeHtml(link[1])}</a>`;
            if (part.startsWith('**') && part.endsWith('**')) return `<strong>${escapeHtml(part.slice(2, -2))}</strong>`;
            if (part.startsWith('*') && part.endsWith('*')) return `<em>${escapeHtml(part.slice(1, -1))}</em>`;
            return escapeHtml(part);
        }).join('');
}

function parseMarkdown(markdown) {
    const rendered = [];
    let listTag;
    for (const rawLine of markdown.split(/\r?\n/)) {
        const line = rawLine.trim();
        const item = /^(?:([-])|(\d+\.)) (.+)$/.exec(line);
        const nextTag = item ? item[1] ? 'ul' : 'ol' : undefined;
        if (nextTag !== listTag) {
            if (listTag) rendered.push(`</${listTag}>`);
            if (nextTag) rendered.push(`<${nextTag}>`);
            listTag = nextTag;
        }
        if (item) {
            rendered.push(`<li>${inline(item[3])}</li>`);
        } else if (line) {
            const heading = /^(#{1,3}) (.+)$/.exec(line);
            const tag = heading ? `h${heading[1].length}` : 'p';
            rendered.push(`<${tag}>${inline(heading ? heading[2] : line)}</${tag}>`);
        }
    }
    if (listTag) rendered.push(`</${listTag}>`);
    return rendered.join('\n');
}

const files = [
    { in: 'TERMS_AND_CONDITIONS.md', out: 'terms.html', title: 'Terms and Conditions' },
    { in: 'PRIVACY_POLICY.md', out: 'privacy.html', title: 'Privacy Policy' },
    { in: 'CANCELLATION_REFUND_POLICY.md', out: 'refund.html', title: 'Cancellation & Refund Policy' },
    { in: 'ACCOUNT_DELETION.md', out: 'delete-account.html', title: 'Delete your STARQ account' },
    { in: 'VEHICLE_CONDITION_CONSENT.md', out: 'consent.html', title: 'Vehicle Condition Consent' },
];

const output = path.resolve(process.argv[2] || path.join(__dirname, 'legal-site'));
const source = path.join(__dirname, 'docs', 'legal');
fs.mkdirSync(output, { recursive: true });

const provided = Object.values(fields).every(value => !value.startsWith('[') && !value.endsWith('.invalid'));
const notice = provided ? '' : '<p><strong>Publication preview:</strong> Replace all owner placeholders, including the example email addresses, before publishing.</p>\n';
const indexLinks = files.map(file => `<li><a href="${file.out}">${escapeHtml(file.title)}</a></li>`).join('\n');
for (const file of files) {
    const markdown = fs.readFileSync(path.join(source, file.in), 'utf8')
        .replace(/\{\{(LEGAL_[A-Z_]+)\}\}/g, (_, field) => {
            if (!Object.hasOwn(fields, field)) throw new Error(`Unknown legal configuration field: ${field}`);
            return fields[field];
        });
    fs.writeFileSync(path.join(output, file.out), template(escapeHtml(file.title), notice + parseMarkdown(markdown)));
}
fs.writeFileSync(path.join(output, 'index.html'),
    template('Legal Directory', `${notice}<h1>STARQ Legal and Privacy</h1>\n<ul>\n${indexLinks}\n</ul>`));
console.log(`Legal site generated: ${output}`);
