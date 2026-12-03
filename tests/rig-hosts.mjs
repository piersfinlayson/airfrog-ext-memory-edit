// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// What rig.test.mjs and rig-flash.test.mjs share. A local HTTPS server stands
// in for the hosts the editor's UI reads: memory-edit.ext.airfrog.org (this
// repository's ui/), meta.piers.rocks (the Airfrog manifest),
// images.airfrog.org (the released client library and airfrog-site's setup
// module) and picoflash.org (the released picoflash package). A version that
// isn't released is served from airfrog-site or the picoflash checkout.
// Chrome maps the hosts to it with `resolverRules`.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT = path.resolve(HERE, '..');
export const ROOT = path.resolve(process.env.AIRFROG_SITE ?? path.join(PROJECT, '../airfrog-site'));
const PICOFLASH = path.resolve(process.env.PICOFLASH ?? path.join(PROJECT, '../../picoflash'));
if (!fs.existsSync(path.join(PICOFLASH, 'pkg/airfrog-transport.js'))) {
    process.stdout.write(`FAIL ${PICOFLASH}/pkg/airfrog-transport.js not found. Set PICOFLASH to a picoflash checkout `
        + 'that contains it.\n');
    process.exit(1);
}
const { releasedFile } = await import(path.join(ROOT, 'tests/js/chrome/harness.mjs'));
const HTTPS_PORT = 18212;
const EDITOR_HOST = new URL(JSON.parse(fs.readFileSync(path.join(PROJECT, 'extension-meta.json'), 'utf8')).ui).hostname;
// The address of picoflash's package in deps.js.
const PICOFLASH_PACKAGE = new URL(fs.readFileSync(path.join(PROJECT, 'ui/deps.js'), 'utf8')
    .match(/^export const PICOFLASH_PACKAGE = '([^']*)'/m)[1]);

/** The address of the editor's UI, as the installed extension has it. */
export const UI = JSON.parse(fs.readFileSync(path.join(PROJECT, 'extension-meta.json'), 'utf8')).ui;

/** Chrome's --host-resolver-rules for the hosts the server stands in for. */
export const resolverRules = ['meta.piers.rocks', 'images.airfrog.org', PICOFLASH_PACKAGE.hostname, EDITOR_HOST]
    .map(h => `MAP ${h} 127.0.0.1:${HTTPS_PORT}`).join();

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

/** Starts the server. Returns a function that stops it. */
export async function startHosts() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-edit-hosts-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test',
        '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem')], { stdio: 'ignore' });
    const server = https.createServer({ key: fs.readFileSync(path.join(tmp, 'key.pem')),
        cert: fs.readFileSync(path.join(tmp, 'cert.pem')) }, (req, res) => {
        const host = (req.headers.host ?? '').split(':')[0];
        const p = decodeURIComponent(new URL(req.url, 'https://localhost').pathname);
        if (host === 'meta.piers.rocks' && p === '/airfrog/manifest.json') {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
                .end(JSON.stringify({ js_library: 'https://images.airfrog.org/js/' }));
            return;
        }
        let file = null;
        if (p.includes('..')) file = null;
        else if (host === EDITOR_HOST) file = path.join(PROJECT, 'ui', p.slice(1) || 'index.html');
        else if (host === PICOFLASH_PACKAGE.hostname && p.startsWith(PICOFLASH_PACKAGE.pathname)) {
            file = releasedFile(host, p, PICOFLASH) ?? path.join(PICOFLASH, 'pkg', p.slice(PICOFLASH_PACKAGE.pathname.length));
        } else if (host === 'images.airfrog.org') {
            if (/^\/js\/v[^/]+\//.test(p)) file = releasedFile(host, p) ?? path.join(ROOT, 'js', p.replace(/^\/js\/v[^/]+\//, ''));
            else if (/^\/firmware\/airfrog-[^/]+\/v[^/]+\/setup\.js$/.test(p)) file = path.join(ROOT, 'build/setup/setup.js');
        }
        if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            res.writeHead(404, { 'Access-Control-Allow-Origin': '*' }).end();
            return;
        }
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
            'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }).end(fs.readFileSync(file));
    });
    await new Promise(r => server.listen(HTTPS_PORT, '127.0.0.1', r));
    return () => {
        server.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    };
}
