import { access, cp, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { mustRun } from '../run.js';
import { CliRefusal, emit, type Ctx } from '../output.js';

const REPO = /^[^/\s]+\/[^/\s]+$/;
const exists = (p: string) => access(p).then(() => true, () => false);

export function brandMarkdown(b: { name: string; voice: string; neverSay: string[] }): string {
  return [
    '# Brand', '', `Name: ${b.name}`, '',
    '## Voice', '', b.voice, '',
    '## Never say', '', ...b.neverSay.map((p) => `- ${p}`), '',
  ].join('\n');
}

/** Creates a hub from templates/hub. Touches no store; with --repo creates the private GitHub repo. */
export async function init(ctx: Ctx, dir: string, o: { repo?: string }): Promise<number> {
  const { d } = ctx;
  if (o.repo !== undefined && !REPO.test(o.repo)) throw new CliRefusal(`--repo must be owner/name, got ${JSON.stringify(o.repo)}`);
  const target = resolve(d.hubDir, dir);
  if (await exists(join(target, 'storehub.yml'))) throw new CliRefusal(`${target} already has a storehub.yml`);

  const name = (await d.prompt('Brand name: ')).trim() || basename(target);
  const voice = (await d.prompt('Voice, in one to three sentences: ')).trim() || 'Plain and friendly. Short sentences.';
  const neverSay = (await d.prompt('Words and claims never to use (comma-separated): '))
    .split(/[,;]/).map((s) => s.trim()).filter(Boolean);

  await cp(join(d.templatesDir, 'hub'), target, { recursive: true });
  // npm drops files named .gitignore from packages, so the template ships it as `gitignore`.
  await rename(join(target, 'gitignore'), join(target, '.gitignore'));
  const hubRepo = o.repo ?? 'OWNER/store-hub';
  const ymlPath = join(target, 'storehub.yml');
  await writeFile(ymlPath, (await readFile(ymlPath, 'utf8')).replace('OWNER/store-hub', hubRepo));
  await mkdir(join(target, 'brand', 'fonts'), { recursive: true });
  await writeFile(join(target, 'brand', 'fonts', 'README.md'), 'Add the font files named in tokens.yml here.\n');
  await writeFile(join(target, 'brand', 'brand.md'), brandMarkdown({ name, voice, neverSay }));

  await mustRun(d.run, 'git', ['init', '-b', 'main'], { cwd: target });
  if (o.repo) {
    await mustRun(d.run, 'gh', ['repo', 'create', o.repo, '--private', '--source', '.', '--remote', 'origin'], { cwd: target });
  }
  emit(ctx, { dir: target, hubRepo, repoCreated: Boolean(o.repo) }, [
    `Created the hub in ${target}.`,
    o.repo ? `Created the private repo ${o.repo} (not pushed yet).` : 'Set hubRepo in storehub.yml, or re-run with --repo owner/name.',
    'Next: storehub add <app-repo-path> --key <service-account.json>,',
    'then storehub connect play --app <id> --key <service-account.json> --set-github-secret.',
  ]);
  return 0;
}
