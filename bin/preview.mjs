#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import { checkLocal, previewTarget, share } from './expose.mjs';

const checks = new Set(['WORKTREE', 'DATABASE', 'API', 'DATA', 'ASSETS', 'ROLE', 'SESSION']);

// Headless Chromium may not share the OS trust store used by a local Yerd site.
// Verify the host and chain on loopback before trusting only that leaf key for this run.
async function localBrowserArgs(hostname, port) {
    if (!/^[a-z0-9.-]+$/.test(hostname)) throw new Error();
    const socket = tls.connect({
        host: '127.0.0.1', port: Number(port || 443), servername: hostname,
        ca: tls.getCACertificates('system'), rejectUnauthorized: true,
    });
    try {
        socket.setTimeout(5000, () => socket.destroy(new Error()));
        await once(socket, 'secureConnect');
        if (!socket.authorized) throw new Error();
        const key = socket.getPeerX509Certificate().publicKey.export({ type: 'spki', format: 'der' });
        return [
            '--host-resolver-rules=MAP ' + hostname + ' 127.0.0.1',
            '--ignore-certificate-errors-spki-list=' + createHash('sha256').update(key).digest('base64'),
        ];
    } finally {
        socket.destroy();
    }
}

function signedLink(value, origin) {
    const url = new URL(value);
    const params = url.searchParams;
    const expires = params.get('expires');
    if (url.origin !== origin || url.username || url.password || url.hash ||
        params.getAll('signature').length !== 1 || !params.get('signature') ||
        params.getAll('expires').length !== 1 || !/^\d+$/.test(expires) ||
        !Number.isSafeInteger(Number(expires)) || Number(expires) <= Date.now() / 1000) {
        throw new Error();
    }
    return url;
}

function destination(url) {
    const copy = new URL(url);
    copy.searchParams.delete('signature');
    copy.searchParams.delete('expires');
    copy.searchParams.sort();
    return copy.href;
}

const monitored = new Set(['stylesheet', 'script', 'font', 'image', 'xhr', 'fetch']);
let deadline;
let tunnel;
let stage = 'origin';
try {
    const { input, remote } = previewTarget(process.argv[2]);
    const { origin: localOrigin, protocol, hostname, port } = new URL(input);
    let origin = localOrigin;
    if (process.argv.length > 3 || protocol !== 'https:' ||
        (input !== origin && input !== origin + '/')) {
        throw new Error();
    }

    // Playwright's debug output may contain the diagnostic URL.
    stage = 'environment';
    if (process.env.DEBUG || process.env.PWDEBUG) throw new Error();
    stage = 'adapter';
    const adapter = pathToFileURL(resolve('dev/preview.mjs'));
    const { preflight, mint, exercise } = await import(adapter.href);
    stage = 'preflight';
    await preflight(origin);

    if (remote) {
        stage = 'local';
        await checkLocal(origin);
        stage = 'expose';
        tunnel = share(origin);
        deadline = setTimeout(() => {
            tunnel.stop();
            console.error('Preview failed at deadline. No link released.');
            process.exitCode = 1;
            // Allow the child its three-second termination grace period even if
            // an adapter has left a live handle behind.
            setTimeout(() => process.exit(1), 4000).unref();
        }, 180000);
        origin = await tunnel.ready;
        stage = 'tunnel';
        await preflight(origin);
    }

    stage = 'certificate';
    const args = !remote && hostname.endsWith('.test') ? await localBrowserArgs(hostname, port) : [];
    stage = 'browser';
    const { chromium } = createRequire(adapter)('playwright');
    const browser = await chromium.launch({ args });
    let diagnostic;
    let failed = false;
    const pending = new Set();
    try {
        const context = await browser.newContext({ serviceWorkers: 'block' });
        context.on('request', request => {
            if (monitored.has(request.resourceType())) pending.add(request);
        });
        context.on('requestfinished', request => pending.delete(request));
        await context.route('**/*', route => {
            if (new URL(route.request().url()).origin === origin) return route.continue();
            failed = true;
            return route.abort();
        });
        context.on('response', response => {
            if (new URL(response.url()).origin !== origin || response.status() >= 400) failed = true;
        });
        context.on('requestfailed', request => {
            pending.delete(request);
            if (monitored.has(request.resourceType())) failed = true;
        });

        const page = await context.newPage();
        stage = 'diagnostic';
        diagnostic = signedLink(await mint(origin), origin);
        stage = 'login';
        const login = await page.goto(diagnostic.href);
        if (!login?.ok() || new URL(page.url()).origin !== origin) throw new Error();

        stage = 'scenario';
        await exercise(page, origin);
        await page.waitForLoadState('load');
        if (new URL(page.url()).origin !== origin) throw new Error();
        stage = 'resources';
        const until = performance.now() + 10000;
        while (pending.size && !failed && performance.now() < until) await delay(25);
        if (pending.size) throw new Error();
    } finally {
        await browser.close();
    }
    // Include events delivered while Chromium was closing.
    if (failed || pending.size) throw new Error();

    stage = 'handoff';
    let fresh = signedLink(await mint(origin), origin);
    const used = diagnostic.searchParams.get('signature');
    if (fresh.searchParams.get('signature') === used) {
        // Laravel temporary signed routes can be identical within a single second.
        await delay(1000 - Date.now() % 1000);
        fresh = signedLink(await mint(origin), origin);
    }
    if (fresh.searchParams.get('signature') === used || destination(fresh) !== destination(diagnostic)) {
        throw new Error();
    }
    if (tunnel) {
        stage = 'tunnel';
        if (!tunnel.active()) throw new Error();
        process.stdout.once('error', () => {
            tunnel.stop();
            process.exitCode = 1;
        });
    }
    process.stdout.write(fresh.href + '\n', () => clearTimeout(deadline));
} catch (error) {
    clearTimeout(deadline);
    tunnel?.stop();
    // Neither application output nor Playwright exception messages are safe to echo.
    const code = checks.has(error?.code) ? ' (' + error.code + ')' : '';
    console.error('Preview failed at ' + stage + code + '. No link released.');
    process.exitCode = 1;
}
