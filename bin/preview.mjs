#!/usr/bin/env node
import { Worker, parentPort, workerData } from 'node:worker_threads';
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
let stage = 'origin';

async function verify(origin, remote) {
    const { hostname, port } = new URL(origin);
    stage = 'adapter';
    const adapter = pathToFileURL(resolve('dev/preview.mjs'));
    const { preflight, mint, exercise } = await import(adapter.href);
    stage = 'preflight';
    await preflight(origin);

    if (remote) {
        parentPort.postMessage({ ready: true });
        [origin] = await once(parentPort, 'message');
        parentPort.ref(); // Keep an idle adapter alive until the supervisor times out.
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
        const expected = new URL(origin);
        await context.routeWebSocket('**', socket => {
            const target = new URL(socket.url());
            if (target.protocol === 'wss:' && target.host === expected.host) return socket.connectToServer();
            failed = true;
            return socket.close();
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
    return fresh.href;
}

// The supervisor never executes project code. Synchronous adapter work cannot
// block its deadline, PHP parent checks or tunnel shutdown.
async function supervise(origin) {
    const parent = Number(process.env.AI_HARNESS_PREVIEW_PARENT);
    const worker = new Worker(new URL(import.meta.url), { workerData: { origin } });
    let tunnel, deadline, monitor;
    const timeout = 180000;
    const { promise: failed, reject } = Promise.withResolvers();
    function cancel(reason) {
        stage = reason;
        stop();
        reject(new Error());
    }
    function stop() {
        clearTimeout(deadline);
        clearInterval(monitor);
        tunnel?.stop();
        void worker.terminate();
    }
    function hasParent() {
        return !parent || process.ppid === parent;
    }
    try {
        worker.once('exit', () => reject(new Error()));
        if (parent) monitor = setInterval(() => {
            if (!hasParent()) cancel('parent');
        }, 250);
        const receive = async () => {
            const [message] = await Promise.race([once(worker, 'message'), failed]);
            if (message.failure) {
                stage = message.failure;
                throw Object.assign(new Error(), { code: message.code });
            }
            return message;
        };
        deadline = setTimeout(cancel, timeout, 'deadline');
        if (!(await receive()).ready || !hasParent()) throw new Error();
        clearTimeout(deadline);
        stage = 'local';
        await Promise.race([checkLocal(origin), failed]);
        if (!hasParent()) throw new Error();
        stage = 'expose';
        tunnel = share(origin);
        for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
            process.once(signal, () => cancel('cancelled'));
        }
        const limit = performance.now() + timeout;
        deadline = setTimeout(cancel, timeout, 'deadline');
        const publicOrigin = await Promise.race([tunnel.ready, failed]);
        const result = receive();
        worker.postMessage(publicOrigin);
        const { link } = await result;
        if (performance.now() >= limit) {
            stage = 'deadline';
            throw new Error();
        }
        if (!link || !hasParent() || !tunnel.active()) throw new Error();
        process.stdout.once('error', () => {
            stop();
            process.exitCode = 1;
        });
        process.stdout.write(link + '\n', () => clearTimeout(deadline));
        void worker.terminate();
        monitor?.unref();
    } catch (error) {
        stop();
        throw error;
    }
}

try {
    if (parentPort && workerData?.origin) {
        const link = await verify(workerData.origin, true);
        parentPort.postMessage({ link });
    } else {
        const { input, remote } = previewTarget(process.argv[2]);
        const { origin, protocol } = new URL(input);
        if (process.argv.length > 3 || protocol !== 'https:' ||
            (input !== origin && input !== origin + '/')) {
            throw new Error();
        }

        // Playwright's debug output may contain the diagnostic URL.
        stage = 'environment';
        if (process.env.DEBUG || process.env.PWDEBUG) throw new Error();
        if (remote) await supervise(origin);
        else process.stdout.write(await verify(origin, false) + '\n');
    }
} catch (error) {
    // Never echo adapter output, browser exceptions or credentials.
    const code = checks.has(error?.code) ? error.code : undefined;
    if (parentPort) parentPort.postMessage({ failure: stage, code });
    else console.error('Preview failed at ' + stage + (code ? ' (' + code + ')' : '') + '. No link released.');
    process.exitCode = 1;
}
