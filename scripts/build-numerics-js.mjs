#!/usr/bin/env node
/**
 * Copies the installed numerics-js ESM output into static/js/numerics-js,
 * replacing the vendored library wholesale (this folder contains nothing else).
 */
import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const distDir = path.join(rootDir, 'node_modules', 'numerics-js', 'dist');
const targetDir = path.join(rootDir, 'static', 'js', 'numerics-js');

async function copyJs(srcDir, destDir) {
    await mkdir(destDir, { recursive: true });
    for (const entry of await readdir(srcDir, { withFileTypes: true })) {
        const srcPath = path.join(srcDir, entry.name);
        const destPath = path.join(destDir, entry.name);
        if (entry.isDirectory()) {
            await copyJs(srcPath, destPath);
        } else if (entry.name.endsWith('.js')) {
            await cp(srcPath, destPath);
        }
    }
}

await readdir(distDir);
console.log('Syncing numerics-js into static/js/numerics-js...');
await rm(targetDir, { recursive: true, force: true });
await copyJs(distDir, targetDir);

console.log('Done.');
