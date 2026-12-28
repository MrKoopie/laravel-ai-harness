import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('../bin/preview.mjs', import.meta.url));
const origin = 'https://preview.example';

// Run the public CLI with a temporary project. Only Playwright and the application are doubles.
function run(t, scenario, host = origin) {
    const cwd = mkdtempSync(join(tmpdir(), 'preview-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    mkdirSync(join(cwd, 'dev'));
    mkdirSync(join(cwd, 'node_modules/playwright'), { recursive: true });
    writeFileSync(join(cwd, 'dev/preview.mjs'), `
        import assert from 'node:assert/strict';
        import { EventEmitter } from 'node:events';
        import tls from 'node:tls';
        const scenario = process.env.SCENARIO;
        let calls = 0;
        export function preflight(origin) {
            if (scenario.startsWith('tls-')) {
                tls.connect = options => {
                    assert.equal(options.servername, 'local.test');
                    assert.equal(options.port, 8443);
                    assert.equal(options.host, '127.0.0.1');
                    assert.equal(options.rejectUnauthorized, true);
                    assert.deepEqual(options.ca, tls.getCACertificates('system'));
                    const socket = new EventEmitter();
                    socket.setTimeout = () => {};
                    socket.destroy = () => {};
                    socket.authorized = scenario === 'tls-ok';
                    socket.getPeerX509Certificate = () => ({
                        publicKey: { export: () => Buffer.from('local test public key') }
                    });
                    queueMicrotask(() => socket.emit('secureConnect'));
                    return socket;
                };
            } else {
                assert.equal(origin, 'https://preview.example');
            }
            if (['WORKTREE', 'API', 'DATA'].includes(scenario)) {
                throw Object.assign(new Error('secret'), { code: scenario });
            }
        }
        export function mint(origin) {
            if (scenario === 'socket-ok') assert.ok(globalThis.connected);
            ++calls;
            if (calls > 1) assert.ok(globalThis.checked && globalThis.closed);
            const expiry = scenario === 'expired' ? 1 : Math.floor(Date.now() / 1000) + 300;
            if (scenario === 'wrong-host' && calls > 1) origin += '.invalid';
            const token = scenario === 'reuse' || (scenario === 'collision' && calls === 2) ? 1 : calls;
            const path = scenario === 'wrong-user' && calls > 1 ? '/other' : '/login';
            const suffix = scenario === 'unsigned' ? '' : '&signature=token' + token;
            return origin + path + '?expires=' + expiry + suffix;
        }
        export async function exercise(page, origin) {
            assert.equal(page.url(), origin + '/account');
            if (scenario === 'logout') throw new Error('secret');
            globalThis.checked = true;
        }
    `);
    writeFileSync(join(cwd, 'node_modules/playwright/index.js'), `
        const assert = require('node:assert/strict');
        const { createHash } = require('node:crypto');
        exports.chromium = { launch: async ({ args }) => ({
            check: process.env.SCENARIO === 'tls-ok'
                ? assert.deepEqual(args, [
                    '--host-resolver-rules=MAP local.test 127.0.0.1',
                    '--ignore-certificate-errors-spki-list=' + createHash('sha256').update('local test public key').digest('base64'),
                ])
                : assert.deepEqual(args, []),
            async newContext(options) {
                assert.equal(options.storageState, undefined);
                assert.ok(!options.ignoreHTTPSErrors);
                return {
                    async route(pattern, callback) { this.intercept = callback; },
                    async routeWebSocket(pattern, handle) {
                        const scenario = process.env.SCENARIO;
                        if (!scenario.startsWith('socket-')) return;
                        const url = { 'socket-wrong': 'wss://other.test', 'socket-insecure': 'ws://preview.example',
                            'socket-port': 'wss://preview.example:8443' }[scenario] || 'wss://preview.example';
                        await handle({
                            url: () => url + '/events',
                            close() { assert.notEqual(scenario, 'socket-ok'); },
                            connectToServer() { globalThis.connected = true; },
                        });
                    },
                    on(type, handle) {
                        const scenario = process.env.SCENARIO;
                        if (type === 'requestfailed') {
                            globalThis.rejectRequest = handle;
                            if (['xhr', 'fetch'].includes(scenario)) handle({ resourceType: () => scenario });
                        }
                        if (type === 'request' && scenario === 'pending') {
                            const request = { resourceType: () => 'script' };
                            handle(request);
                            setTimeout(() => globalThis.rejectRequest(request), 50);
                        }
                        if (type === 'response' && process.env.SCENARIO === 'missing-asset') {
                            handle({ url: () => 'https://preview.example/app.css', status: () => 404 });
                        }
                    },
                    async newPage() {
                        return {
                            goto: async url => {
                                assert.ok(url.endsWith('signature=token1'));
                                if (process.env.SCENARIO === 'off-origin') {
                                    await this.intercept({
                                        request: () => ({ url: () => 'https://external.test/a.js' }),
                                        abort() {},
                                        continue() { throw new Error('secret'); },
                                    });
                                }
                                return { ok: () => process.env.SCENARIO !== '404' };
                            },
                            url: () => process.argv[2] + '/account',
                            async waitForLoadState() {},
                        };
                    },
                };
            },
            async close() {
                if (process.env.SCENARIO === 'late') globalThis.rejectRequest({ resourceType: () => 'image' });
                globalThis.closed = true;
            },
        }) };
    `);
    return spawnSync(process.execPath, [runner, host], {
        cwd, env: { SCENARIO: scenario, XDG_CONFIG_HOME: cwd, AI_HARNESS_PREVIEW_MODE: 'remote' }, encoding: 'utf8', timeout: 5000,
    });
}

for (const [scenario, stage] of [
    ['socket-wrong', 'resources'], ['socket-port', 'resources'], ['socket-insecure', 'resources'],
    ['xhr', 'resources'], ['fetch', 'resources'], ['late', 'resources'], ['pending', 'resources'],
    ['WORKTREE', 'WORKTREE'], ['API', 'API'], ['DATA', 'DATA'],
    ['expired', 'diagnostic'], ['404', 'login'], ['logout', 'scenario'],
    ['wrong-host', 'handoff'], ['wrong-user', 'handoff'], ['reuse', 'handoff'],
    ['unsigned', 'diagnostic'], ['missing-asset', 'resources'], ['off-origin', 'resources'],
]) {
    test('withholds the URL on ' + scenario, t => {
        const result = run(t, scenario);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, '');
        assert.match(result.stderr, new RegExp(stage));
        assert.doesNotMatch(result.stderr, /token|secret|https:/);
    });
}

test('rejects a host with credentials, HTTP or a path', t => {
    for (const host of ['https://user@preview.test', 'http://preview.test', origin + '/login']) {
        const result = run(t, 'ok', host);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /origin/);
    }
});

test('the only output is a fresh, unopened link after a successful exercise', t => {
    for (const [scenario, suffix] of [['socket-ok', 2], ['ok', 2], ['collision', 3]]) {
        const result = run(t, scenario);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stderr, '');
        assert.equal(new URL(result.stdout.trim()).searchParams.get('signature'), 'token' + suffix);
        assert.equal(result.stdout.trim().split('\n').length, 1);
    }
});

test('local TLS must verify before Chromium gets the leaf public key', t => {
    const untrusted = run(t, 'tls-invalid', 'https://local.test:8443');
    assert.equal(untrusted.status, 1);
    assert.equal(untrusted.stdout, '');
    assert.match(untrusted.stderr, /certificate/);
    const trusted = run(t, 'tls-ok', 'https://local.test:8443');
    assert.equal(trusted.status, 0, trusted.stderr);
    assert.equal(new URL(trusted.stdout).origin, 'https://local.test:8443');
});

const cli = fileURLToPath(new URL('../bin/ai-harness', import.meta.url));

function machine(t, scenario, args = [], overrides = {}) {
    const site = scenario === 'port' ? 'https://demo.test:8443' : 'https://demo.test';
    const cwd = mkdtempSync(join(tmpdir(), 'harness-remote-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    for (const dir of ['ai-harness', 'dev', 'node_modules/playwright']) {
        mkdirSync(join(cwd, dir), { recursive: true });
    }
    writeFileSync(join(cwd, 'ai-harness/preview-mode'), 'remote\n');
    writeFileSync(join(cwd, '.env'), `APP_ENV=local\nAPP_URL="${site}"\n`);
    writeFileSync(join(cwd, 'mock.cjs'), `
        const https = require('node:https');
        if (['stalled', 'blocking', 'initial', 'cancel'].includes(process.env.SCENARIO)) {
            const schedule = global.setTimeout;
            global.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 180000 ? 800 : ms, ...args);
        }
        const tls = require('node:tls');
        const assert = require('node:assert/strict');
        const { EventEmitter } = require('node:events');
        const timeout = AbortSignal.timeout.bind(AbortSignal);
        const durations = new WeakMap();
        AbortSignal.timeout = ms => {
            const signal = timeout(ms);
            durations.set(signal, ms);
            return signal;
        };
        https.get = (origin, opts, cb) => {
            assert.equal(origin, '${site}');
            assert.equal(opts.family, 4);
            let resolved;
            opts.lookup(new URL(origin).hostname, {}, (...args) => { resolved = args; });
            assert.deepEqual(resolved, [null, '127.0.0.1', 4]);
            assert.deepEqual(opts.ca, tls.getCACertificates('system'));
            assert.equal(durations.get(opts.signal), 10000);
            cb({ resume() {}, statusCode: process.env.SCENARIO === 'down' ? 500 : 200 });
            return new EventEmitter();
        };
        tls.connect = () => { throw Error('local certificate probe'); };
        require('node:module').syncBuiltinESMExports();
    `);
    writeFileSync(join(cwd, 'yerd'), `#!/bin/sh
[ "$*" = "--json status" ] || exit 1
echo '{"report":{"dns_addr":"127.0.0.1:1081"}}'
`, { mode: 0o700 });
    writeFileSync(join(cwd, 'expose'), `#!/bin/sh
[ "$*" = "share ${site} --dns=127.0.0.1:1081 --no-interaction --no-ansi" ] || exit 2
trap 'echo done > stopped; exit 0' TERM
touch started
echo 'secret'
[ "$SCENARIO" != offline ] || exit 1
printf 'https://demo.sharedwithexpose.com\\n' >&2
while true; do sleep 0.05; done
`, { mode: 0o700 });
    writeFileSync(join(cwd, 'dev/preview.mjs'), `
        import { existsSync } from 'node:fs';
        let verified = false, i = 0;
        export function preflight(origin) {
            if (process.env.SCENARIO === 'initial') {
                return new Promise(resolve => setTimeout(resolve, 2000));
            }
            if (origin === '${site}' && !existsSync('started')) return;
            if (origin !== 'https://demo.sharedwithexpose.com' || process.env.SCENARIO === 'mismatch') throw Error();
            if (process.env.SCENARIO === 'cancel') {
                process.kill(process.pid, 'SIGTERM');
                return new Promise(() => {});
            }
            if (process.env.SCENARIO === 'stalled') return new Promise(() => {});
            verified = true;
        }
        export function mint(origin) {
            if (!verified) throw Error();
            if (i && process.env.SCENARIO === 'blocking') {
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200);
            }
            return origin + '/login?expires=4102444800&signature=token' + ++i;
        }
        export function exercise() { if (process.env.SCENARIO === 'logout') throw Error(); }
    `);
    writeFileSync(join(cwd, 'node_modules/playwright/index.js'), `
        exports.chromium = { launch: async () => ({
            close() {},
            newContext: async () => ({
                route() {}, routeWebSocket() {}, on() {},
                newPage: async () => ({
                    goto: async () => ({ ok: () => true }),
                    url: () => 'https://demo.sharedwithexpose.com/account',
                    waitForLoadState() {},
                }),
            }),
        }) };
    `);
    return { cwd, env: {
        PATH: cwd + ':' + process.env.PATH, XDG_CONFIG_HOME: cwd, SCENARIO: scenario,
        NODE_OPTIONS: '--require=' + join(cwd, 'mock.cjs'), ...overrides,
    }, args: ['preview', ...args] };
}

test('remote machine starts Expose automatically and keeps it alive until stopped', async t => {
    const { cwd, env, args } = machine(t, 'ok');
    const child = spawn(cli, args, { cwd, env, signal: AbortSignal.timeout(6000) });
    t.after(() => child.kill());
    const closed = once(child, 'close');
    const [data] = await once(child.stdout, 'data');
    assert.equal(String(data), 'https://demo.sharedwithexpose.com/login?expires=4102444800&signature=token2\n');
    assert.ok(existsSync(join(cwd, 'started')));
    assert.ok(!existsSync(join(cwd, 'stopped')));
    child.kill('SIGTERM');
    assert.equal((await closed)[0], 0);
    assert.ok(existsSync(join(cwd, 'stopped')));
});

for (const [scenario, stage, started, args, overrides] of [
    ['initial', 'deadline', false],
    ['cancel', 'cancelled', true],
    ['stalled', 'deadline', true],
    ['blocking', 'deadline', true],
    ['port', 'expose', true, [], { SCENARIO: 'offline' }],
    ['down', 'local', false],
    ['offline', 'expose', true],
    ['mismatch', 'tunnel', true],
    ['logout', 'scenario', true],
    ['invalid', 'origin', false, [], { AI_HARNESS_PREVIEW_MODE: 'typo' }],
    ['env-local', 'certificate', false, [], { AI_HARNESS_PREVIEW_MODE: 'local' }],
    ['flag-local', 'certificate', false, ['--local'], { AI_HARNESS_PREVIEW_MODE: 'remote' }],
    ['flag-remote', 'expose', true, ['--remote'], { AI_HARNESS_PREVIEW_MODE: 'local', SCENARIO: 'offline' }],
]) {
    test('machine mode withholds credentials on ' + scenario, t => {
        const fixture = machine(t, scenario, args, overrides);
        const result = spawnSync(cli, fixture.args, { ...fixture, timeout: 6000, encoding: 'utf8' });
        assert.equal(result.status, 1, result.stderr);
        assert.equal(result.stdout, '');
        assert.match(result.stderr, new RegExp('failed at ' + stage));
        assert.doesNotMatch(result.stderr, /secret|token|https:/);
        assert.equal(existsSync(join(fixture.cwd, 'started')), started);
        if (['mismatch', 'logout', 'stalled', 'blocking', 'cancel'].includes(scenario)) assert.ok(existsSync(join(fixture.cwd, 'stopped')));
    });
}

test('the preview command refuses an origin argument instead of bypassing remote mode', t => {
    const { cwd, env } = machine(t, 'ok');
    const result = spawnSync(cli, ['preview', 'https://demo.test'], { cwd, env, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.ok(!existsSync(join(cwd, 'started')));
});

test('an unconfigured machine defaults to local without starting Expose', t => {
    const { cwd, env, args } = machine(t, 'ok');
    rmSync(join(cwd, 'ai-harness/preview-mode'));
    const result = spawnSync(cli, args, { cwd, env, encoding: 'utf8', timeout: 6000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /failed at certificate/);
    assert.ok(!existsSync(join(cwd, 'started')));
});

test('the native command refuses conflicting modes before starting Expose', t => {
    const { cwd, env } = machine(t, 'ok');
    const result = spawnSync(cli, ['preview', '--local', '--remote'], { cwd, env, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Choose either --local or --remote/);
    assert.equal(result.stdout, '');
    assert.ok(!existsSync(join(cwd, 'started')));
});

test('killing only the fallback PHP launcher closes an active tunnel', async t => {
    const { cwd, env, args } = machine(t, 'ok');
    const php = spawn('php', ['-d', 'disable_functions=pcntl_exec', cli, ...args], {
        cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    t.after(() => {
        try { process.kill(-php.pid, 'SIGTERM'); } catch { /* group already exited */ }
    });
    const output = await Promise.race([
        once(php.stdout, 'data'),
        once(php, 'exit').then(() => []),
    ]);
    assert.ok(output.length);
    php.kill('SIGKILL');
    const limit = Date.now() + 3000;
    while (!existsSync(join(cwd, 'stopped')) && Date.now() < limit) {
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(existsSync(join(cwd, 'stopped')));
});
