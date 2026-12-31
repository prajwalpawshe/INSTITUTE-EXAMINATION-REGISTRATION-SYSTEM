// Builds the site and publishes it to the gh-pages branch (GitHub Pages).
import { execFileSync } from 'node:child_process';
import { copyFileSync, rmSync, writeFileSync } from 'node:fs';

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const origin = git(['remote', 'get-url', 'origin']);
const repo = origin.replace(/\/$/, '').replace(/\.git$/, '').split('/').pop();

execFileSync('npx vite build', { stdio: 'inherit', shell: true, env: { ...process.env, BASE_PATH: `/${repo}/` } });
copyFileSync('dist/index.html', 'dist/404.html'); // lets deep links load the app
writeFileSync('dist/.nojekyll', '');

git(['init', '-q', '-b', 'gh-pages'], 'dist');
git(['add', '-A'], 'dist');
git(['commit', '-q', '-m', 'Publish site'], 'dist');
git(['push', '-q', '-f', origin, 'gh-pages'], 'dist');
rmSync('dist/.git', { recursive: true, force: true });
console.log('Published to the gh-pages branch.');
