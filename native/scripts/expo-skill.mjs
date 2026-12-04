#!/usr/bin/env node
// Prints one of Expo's official agent skills (github.com/expo/skills) so it
// can be read on demand, without installing Expo's plugin.
//
//   pnpm skill                                  list the skills
//   pnpm skill eas-simulator                    print a skill, and name its reference files
//   pnpm skill eas-simulator references/commands.md
//   pnpm skill --ref main eas-update            read the latest instead of the pinned copy
//
// This only ever prints text. Some skills ship helper scripts; they are shown
// like any other file and never run from here.

const REPOSITORY = 'expo/skills';
const SKILLS_DIR = 'plugins/expo/skills';

/**
 * The commit skills are read from. Pinned, because an agent treats what this
 * prints as guidance: a moving branch would let that guidance change without
 * anyone here having looked at it. Move it forward when upgrading the Expo
 * SDK (`gh api repos/expo/skills/commits/main --jq .sha`), and skim the diff.
 */
const PINNED_REF = '1223b9b2e3e2081f6728369472601990515d9c58';

/** Listing fetches every skill's description; this many requests at a time. */
const LIST_CONCURRENCY = 6;

const SKILL_NAME = /^[a-z0-9][a-z0-9-]*$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv) {
  const args = [...argv];
  let ref = PINNED_REF;
  const refFlag = args.indexOf('--ref');
  if (refFlag !== -1) {
    ref = args[refFlag + 1];
    args.splice(refFlag, 2);
    if (!ref || !REF.test(ref) || ref.includes('..')) {
      fail('--ref needs a branch, tag or commit');
    }
  }
  const [skill, file] = args;
  return { ref, skill, file };
}

/** A file inside one skill: no leaving its directory, no odd characters. */
function isSafeFilePath(path) {
  return (
    /^[A-Za-z0-9._/-]+$/.test(path) &&
    !path.startsWith('/') &&
    !path
      .split('/')
      .some((part) => part === '' || part === '.' || part === '..')
  );
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'expo-skill-reader' },
  });
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText} for ${url}`);
  }
  return response.text();
}

function rawUrl(ref, path) {
  return `https://raw.githubusercontent.com/${REPOSITORY}/${ref}/${SKILLS_DIR}/${path}`;
}

/** Every file under the skills directory at `ref`, relative to it. */
async function skillFiles(ref) {
  const tree = JSON.parse(
    await fetchText(
      `https://api.github.com/repos/${REPOSITORY}/git/trees/${ref}?recursive=1`,
    ),
  );
  if (tree.truncated) throw new Error('The repository listing was truncated');
  const prefix = `${SKILLS_DIR}/`;
  return tree.tree
    .filter((entry) => entry.type === 'blob' && entry.path.startsWith(prefix))
    .map((entry) => entry.path.slice(prefix.length));
}

function descriptionOf(skillMarkdown) {
  const frontmatter = /^---\n([\s\S]*?)\n---/.exec(skillMarkdown)?.[1] ?? '';
  const match = /^description:\s*([\s\S]*?)(?=^[\w-]+:|$(?![\s\S]))/m.exec(
    frontmatter,
  );
  return (match?.[1] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["']|["']$/g, '');
}

async function listSkills(ref) {
  const names = (await skillFiles(ref))
    .filter((path) => /^[^/]+\/SKILL\.md$/.test(path))
    .map((path) => path.split('/')[0])
    .sort();
  const descriptions = new Map();
  // Bounded: the names came from one listing, and each is fetched once.
  for (let start = 0; start < names.length; start += LIST_CONCURRENCY) {
    const batch = names.slice(start, start + LIST_CONCURRENCY);
    const texts = await Promise.all(
      batch.map((name) => fetchText(rawUrl(ref, `${name}/SKILL.md`))),
    );
    batch.forEach((name, index) => {
      descriptions.set(name, descriptionOf(texts[index]));
    });
  }
  for (const name of names) {
    console.log(`${name}\n    ${descriptions.get(name)}\n`);
  }
  console.log(`${names.length} skills at ${REPOSITORY}@${ref}`);
}

async function printSkillFile(ref, skill, file) {
  if (!SKILL_NAME.test(skill)) fail(`Not a skill name: ${skill}`);
  if (file !== undefined && !isSafeFilePath(file)) {
    fail(`Not a file inside the skill: ${file}`);
  }
  const path = `${skill}/${file ?? 'SKILL.md'}`;
  let text;
  try {
    text = await fetchText(rawUrl(ref, path));
  } catch (error) {
    fail(
      `Could not read ${path}: ${error.message}\nRun \`pnpm skill\` to list the skills.`,
    );
  }
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
  if (file !== undefined) return;

  // A skill's own text points at its reference files by relative path; name
  // them so the next command is obvious.
  const others = (await skillFiles(ref))
    .filter((entry) => entry.startsWith(`${skill}/`))
    .map((entry) => entry.slice(skill.length + 1))
    .filter((entry) => entry !== 'SKILL.md' && !entry.startsWith('agents/'));
  if (others.length > 0) {
    console.log(
      `\n---\nOther files in this skill (pnpm skill ${skill} <file>):`,
    );
    for (const entry of others) console.log(`  ${entry}`);
  }
}

const { ref, skill, file } = parseArgs(process.argv.slice(2));
try {
  if (skill === undefined) await listSkills(ref);
  else await printSkillFile(ref, skill, file);
} catch (error) {
  fail(error.message);
}
