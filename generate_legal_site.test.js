const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const generator = path.join(__dirname, 'generate_legal_site.js');
const deployment = {
    LEGAL_ENTITY_NAME: 'Fixture & Publisher',
    LEGAL_REGISTERED_ADDRESS: 'Test address',
    LEGAL_EFFECTIVE_DATE: '2026-12-03',
    LEGAL_GRIEVANCE_OFFICER: 'Fixture Officer',
    LEGAL_SUPPORT_PHONE: 'Test phone',
    LEGAL_JURISDICTION: 'Test jurisdiction',
    LEGAL_HOSTING_PROVIDER: 'Fixture host',
    LEGAL_SMS_PROVIDER: 'Fixture SMS provider',
    LEGAL_FINANCIAL_RETENTION: 'Test financial duration',
    LEGAL_BACKUP_RETENTION: 'Test backup duration',
    LEGAL_SUPPORT_EMAIL: 'deletion@example.test',
    LEGAL_GRIEVANCE_EMAIL: 'grievance@example.test',
};

function generate(t, fields = {}) {
    const root = mkdtempSync(path.join(os.tmpdir(), 'starq-legal-fixture-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const target = path.join(root, 'subdir', 'policies');
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('LEGAL_')));
    assert.equal(existsSync(target), false);
    execFileSync(process.execPath, [generator, target], { cwd: root, env: { ...env, ...fields } });
    return (filename) => readFileSync(path.join(target, filename), 'utf8');
}

test('creates a relocatable legal site with a configured off-app request link', (t) => {
    const html = generate(t, deployment);
    const directory = html('index.html');
    for (const name of ['privacy.html', 'delete-account.html', 'terms.html', 'refund.html', 'consent.html']) {
        assert.ok(directory.includes(`href="${name}"`));
        assert.doesNotMatch(html(name), /Publication preview|example\.invalid|\[LEGAL_/);
    }
    const deletion = html('delete-account.html');
    assert.match(deletion, /href="mailto:deletion@example\.test\?subject=STARQ%20account%20deletion%20request"/);
    assert.match(deletion, /Fixture &amp; Publisher/);
    assert.match(html('privacy.html'), /href="delete-account\.html"/);
    assert.match(html('refund.html'), /more than 90 minutes/);
});

test('unconfigured output is labelled as a preview, including its unstaffed email', (t) => {
    const html = generate(t);
    assert.match(html('delete-account.html'), /Publication preview/);
    assert.match(html('delete-account.html'), /href="mailto:support@example\.invalid\?/);
});
