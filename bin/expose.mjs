import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { get } from 'node:https';
import { parseEnv, stripVTControlCharacters } from 'node:util';
import { getCACertificates } from 'node:tls';

function configuredMode() {
    if (process.env.AI_HARNESS_PREVIEW_MODE !== undefined) return process.env.AI_HARNESS_PREVIEW_MODE;
    try {
        const config = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
        return readFileSync(join(config, 'ai-harness', 'preview-mode'), 'utf8').trim();
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return 'local';
    }
}

export function previewTarget(input) {
    // The original explicit-origin runner is also used for internal checks.
    // Only the preview command (no origin) may start a public tunnel.
    if (input !== undefined && !['--remote', '--local'].includes(input)) return { input, remote: false };
    const mode = input === '--remote' ? 'remote' : input === '--local' ? 'local' : configuredMode();
    if (!['local', 'remote'].includes(mode)) throw new Error();
    const env = parseEnv(readFileSync('.env', 'utf8'));
    if (env.APP_ENV !== 'local' || !/^https:\/\/[a-z0-9.-]+\.test(?::[1-9]\d{0,4})?\/?$/.test(env.APP_URL)) throw new Error();
    const origin = new URL(env.APP_URL).origin;
    return { input: origin, remote: mode === 'remote' };
}

export async function checkLocal(origin) {
    await new Promise((resolve, reject) => {
        const req = get(origin, {
            lookup: (_name, _opts, done) => done(null, '127.0.0.1', 4),
            family: 4, ca: getCACertificates('system'), signal: AbortSignal.timeout(10000),
        }, response => {
            response.resume();
            if (response.statusCode >= 200 && response.statusCode < 400) resolve();
            else reject(new Error());
        });
        req.on('error', reject);
    });
}

export function share(origin) {
    const status = execFileSync('yerd', ['--json', 'status'], {
        encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const dns = JSON.parse(status).report.dns_addr;
    if (!/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(dns) || Number(dns.split(':')[1]) > 65535) throw new Error();
    const child = spawn('expose', ['share', origin, '--dns=' + dns, '--no-interaction', '--no-ansi'], {
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let closed = false;
    let stopping = false;
    function stop() {
        if (closed || stopping) return;
        stopping = true;
        child.kill('SIGTERM');
        const force = setTimeout(() => { if (!closed) child.kill('SIGKILL'); }, 3000);
        force.unref();
    }
    // Drain both streams for the tunnel lifetime. Never forward Expose request logs.
    const ready = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error()), 30000);
        const ended = () => {
            closed = true;
            clearTimeout(timeout);
            reject(new Error());
            if (!stopping) process.exitCode = 1;
        };
        child.once('error', ended);
        child.once('close', ended);
        for (const stream of [child.stdout, child.stderr]) {
            let buffer = '';
            const inspect = chunk => {
                buffer = (buffer + chunk).slice(-8192);
                const match = stripVTControlCharacters(buffer).match(/https:\/\/(?:[a-z0-9-]+\.)+sharedwithexpose\.com(?=[\s/])/i);
                if (!match) return;
                clearTimeout(timeout);
                for (const pipe of [child.stdout, child.stderr]) {
                    pipe.removeAllListeners('data');
                    pipe.resume();
                }
                resolve(new URL(match[0]).origin);
            };
            stream.on('data', inspect);
        }
    });
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, stop);
    return { ready, stop, active: () => !closed && !stopping && child.exitCode === null && child.signalCode === null };
}
