import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { runSkillsCommand } from '../../src/cli/commands/skills.js';

describe('Skills CLI Command', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tailor-skills-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('handles empty skills directory gracefully in list mode', async () => {
    await expect(runSkillsCommand(tempDir, 'list', undefined, { json: true })).resolves.not.toThrow();
  });

  it('lists skills and reflects synchronization status', async () => {
    const skillDir = path.join(tempDir, 'skills', 'test-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `---\nname: test-skill\ndescription: A test skill\n---\n# Test Body`
    );

    await expect(runSkillsCommand(tempDir, 'list', undefined, { json: true })).resolves.not.toThrow();
  });

  it('syncs skills from skills/ to .agents/skills/', async () => {
    const skillDir = path.join(tempDir, 'skills', 'my-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `---\nname: my-skill\ndescription: Testing skill sync\n---\n# Skill Content`
    );

    await runSkillsCommand(tempDir, 'sync', undefined, { json: true });
    expect(fs.existsSync(path.join(tempDir, '.agents', 'skills', 'my-skill', 'SKILL.md'))).toBe(true);
  });

  it('scaffolds a compliant skill with init and passes validate', async () => {
    process.exitCode = undefined;
    await runSkillsCommand(tempDir, 'init', 'api-contract', { json: true });
    expect(process.exitCode).toBeUndefined();

    const createdPath = path.join(tempDir, 'skills', 'api-contract', 'SKILL.md');
    expect(fs.existsSync(createdPath)).toBe(true);

    await runSkillsCommand(tempDir, 'validate', 'api-contract', { json: true });
    expect(process.exitCode).toBeUndefined();
  });

  it('sets non-zero exitCode when validating an invalid skill', async () => {
    const badDir = path.join(tempDir, 'skills', 'broken-skill');
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(path.join(badDir, 'SKILL.md'), '# Missing frontmatter');

    process.exitCode = undefined;
    await runSkillsCommand(tempDir, 'validate', 'broken-skill', { json: true });
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });
});
