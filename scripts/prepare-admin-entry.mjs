import { copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const outputDirectory = resolve('dist');
const appEntry = resolve(outputDirectory, 'index.html');
const adminEntry = resolve(outputDirectory, 'admin.html');

await copyFile(appEntry, adminEntry);
console.log('Created dist/admin.html for Vercel clean-URL routing.');
