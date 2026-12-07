import * as fs from 'node:fs';
import * as path from 'node:path';
import { logger } from '../../utils/logger.js';
import { parseFrontmatter, stringifyFrontmatter, validateSkillFrontmatter } from '../../utils/frontmatter.js';
import { syncSkillsToAgentsFolder } from '../../adapters/manager.js';

export interface SkillsCommandOptions {
  json?: boolean;
  quiet?: boolean;
  verbose?: boolean;
}

export interface SkillResources {
  scripts: string[];
  references: string[];
  assets: string[];
}

export interface SkillSummary {
  name: string;
  description: string;
  license?: string;
  compatibility?: string;
  valid: boolean;
  errors: string[];
  warnings: string[];
  resources: SkillResources;
  syncedToAgents: boolean;
  path: string;
}

const SKILL_NAME_REGEX = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function listSubdirFiles(skillDir: string, subdir: 'scripts' | 'references' | 'assets'): string[] {
  const dir = path.join(skillDir, subdir);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
}

function collectSkillSummary(skillDir: string, dirName: string, syncedToAgents: boolean): SkillSummary | null {
  const file = path.join(skillDir, 'SKILL.md');
  if (!fs.existsSync(file)) return null;

  const raw = fs.readFileSync(file, 'utf8');
  const validation = validateSkillFrontmatter(raw, file);

  return {
    name: validation.manifest?.name || dirName,
    description: validation.manifest?.description || '',
    license: validation.manifest?.license,
    compatibility: validation.manifest?.compatibility,
    valid: validation.valid,
    errors: validation.errors,
    warnings: validation.warnings,
    resources: {
      scripts: listSubdirFiles(skillDir, 'scripts'),
      references: listSubdirFiles(skillDir, 'references'),
      assets: listSubdirFiles(skillDir, 'assets'),
    },
    syncedToAgents,
    path: file,
  };
}

function discoverSkills(workspaceRoot: string): SkillSummary[] {
  const skillsDir = path.join(workspaceRoot, 'skills');
  const agentsSkillsDir = path.join(workspaceRoot, '.agents', 'skills');
  const skillMap = new Map<string, SkillSummary>();

  if (fs.existsSync(skillsDir)) {
    const entries = fs.readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    for (const d of entries) {
      const skillDir = path.join(skillsDir, d.name);
      const synced = fs.existsSync(path.join(agentsSkillsDir, d.name, 'SKILL.md'));
      const summary = collectSkillSummary(skillDir, d.name, synced);
      if (summary) skillMap.set(d.name, summary);
    }
  }

  if (fs.existsSync(agentsSkillsDir)) {
    const entries = fs.readdirSync(agentsSkillsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    for (const d of entries) {
      if (!skillMap.has(d.name)) {
        const summary = collectSkillSummary(path.join(agentsSkillsDir, d.name), d.name, true);
        if (summary) skillMap.set(d.name, summary);
      }
    }
  }

  return Array.from(skillMap.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export async function runSkillsCommand(
  workspaceRoot: string,
  action: 'list' | 'sync' | 'info' | 'validate' | 'init',
  skillName?: string,
  options: SkillsCommandOptions = {}
): Promise<void> {
  logger.configure({ quiet: options.quiet, verbose: options.verbose, json: options.json });

  const skillsDir = path.join(workspaceRoot, 'skills');
  const agentsSkillsDir = path.join(workspaceRoot, '.agents', 'skills');

  if (action === 'sync') {
    const written = syncSkillsToAgentsFolder(workspaceRoot);
    if (options.json) {
      logger.rawJson({
        status: 'SUCCESS',
        syncedCount: written.length,
        files: written,
      });
      return;
    }
    logger.success(`Synchronized ${written.length} files to .agents/skills/`);
    return;
  }

  if (action === 'init') {
    if (!skillName || !SKILL_NAME_REGEX.test(skillName) || skillName.length > 64) {
      const msg = 'Provide a valid lowercase-hyphenated skill name (max 64 chars), e.g. `tailor skills init api-testing`.';
      if (options.json) {
        logger.rawJson({ status: 'ERROR', error: msg });
      } else {
        logger.error(msg);
      }
      process.exitCode = 1;
      return;
    }

    const targetDir = path.join(skillsDir, skillName);
    const targetFile = path.join(targetDir, 'SKILL.md');
    if (fs.existsSync(targetFile)) {
      const msg = `Skill "${skillName}" already exists at ${targetFile}`;
      if (options.json) {
        logger.rawJson({ status: 'ERROR', error: msg });
      } else {
        logger.error(msg);
      }
      process.exitCode = 1;
      return;
    }

    fs.mkdirSync(targetDir, { recursive: true });
    const title = skillName
      .split('-')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
    const content = stringifyFrontmatter(
      {
        name: skillName,
        description: `Guides ${title.toLowerCase()} workflows and standards. Use when working on ${title.toLowerCase()} tasks or reviews.`,
        license: 'MIT',
        compatibility: 'Agent Skills (agentskills.io) compatible coding agents',
        metadata: {
          author: 'tailor',
          version: '1.0.0',
        },
      },
      `# ${title} Skill

## When to Use
- Activate when implementing, reviewing, or refactoring ${title.toLowerCase()} functionality.
- Do not use for unrelated domains.

## Core Rules
1. Follow existing project conventions and reuse existing utilities first.
2. Keep implementations minimal, testable, and free of speculative abstractions.

## Verification
- Run targeted tests and confirm exit code 0 before concluding.`
    );
    fs.writeFileSync(targetFile, content, 'utf8');

    if (options.json) {
      logger.rawJson({ status: 'SUCCESS', name: skillName, path: targetFile });
      return;
    }
    logger.success(`Scaffolded Agent Skills compliant skill at ${targetFile}`);
    logger.info('Run `tailor skills validate` to verify and `tailor skills sync` to publish to .agents/skills/.');
    return;
  }

  if (action === 'validate') {
    const allSkills = discoverSkills(workspaceRoot);
    const targets = skillName ? allSkills.filter((s) => s.name === skillName) : allSkills;

    if (targets.length === 0) {
      const msg = skillName
        ? `Skill "${skillName}" not found in skills/ or .agents/skills/.`
        : 'No skills found in skills/ or .agents/skills/.';
      if (options.json) {
        logger.rawJson({ status: 'ERROR', error: msg, validCount: 0, invalidCount: 0, skills: [] });
      } else {
        logger.error(msg);
      }
      process.exitCode = 1;
      return;
    }

    const invalid = targets.filter((s) => !s.valid);
    if (invalid.length > 0) {
      process.exitCode = 1;
    }

    if (options.json) {
      logger.rawJson({
        status: invalid.length === 0 ? 'SUCCESS' : 'FAILED',
        total: targets.length,
        validCount: targets.length - invalid.length,
        invalidCount: invalid.length,
        skills: targets,
      });
      return;
    }

    logger.banner();
    logger.info(`Validating ${targets.length} skill(s) against Agent Skills (agentskills.io) specification:`);
    console.log('');
    for (const s of targets) {
      const badge = s.valid ? '✔ PASS' : '✖ FAIL';
      console.log(`  ${badge}  ${s.name}`);
      for (const err of s.errors) {
        console.log(`         ERROR: ${err}`);
      }
      for (const warn of s.warnings) {
        console.log(`         WARN:  ${warn}`);
      }
    }
    console.log('');
    if (invalid.length === 0) {
      logger.success(`All ${targets.length} skill(s) passed specification validation.`);
    } else {
      logger.error(`${invalid.length} skill(s) failed specification validation.`);
    }
    return;
  }

  if (action === 'info') {
    if (!skillName) {
      logger.error('Please specify a skill name: tailor skills info <skill-name>');
      process.exitCode = 1;
      return;
    }

    const skillDir = path.join(skillsDir, skillName);
    const agentSkillDir = path.join(agentsSkillsDir, skillName);
    const targetDir = fs.existsSync(path.join(skillDir, 'SKILL.md'))
      ? skillDir
      : fs.existsSync(path.join(agentSkillDir, 'SKILL.md'))
        ? agentSkillDir
        : null;

    if (!targetDir) {
      logger.error(`Skill "${skillName}" not found in skills/ or .agents/skills/`);
      process.exitCode = 1;
      return;
    }

    const targetPath = path.join(targetDir, 'SKILL.md');
    const content = fs.readFileSync(targetPath, 'utf8');
    const parsed = parseFrontmatter(content);
    const resources: SkillResources = {
      scripts: listSubdirFiles(targetDir, 'scripts'),
      references: listSubdirFiles(targetDir, 'references'),
      assets: listSubdirFiles(targetDir, 'assets'),
    };

    if (options.json) {
      logger.rawJson({
        name: parsed.data.name || skillName,
        description: parsed.data.description || '',
        license: parsed.data.license,
        compatibility: parsed.data.compatibility,
        metadata: parsed.data.metadata,
        resources,
        path: targetPath,
        content: parsed.content,
      });
      return;
    }

    logger.banner();
    logger.info(`Skill: ${parsed.data.name || skillName}`);
    logger.info(`Description: ${parsed.data.description || 'No description'}`);
    if (parsed.data.license) logger.info(`License: ${parsed.data.license}`);
    if (parsed.data.compatibility) logger.info(`Compatibility: ${parsed.data.compatibility}`);
    logger.info(`Path: ${targetPath}`);
    console.log('\n' + content);
    return;
  }

  // Action: list
  if (!fs.existsSync(skillsDir) && !fs.existsSync(agentsSkillsDir)) {
    if (options.json) {
      logger.rawJson({ status: 'EMPTY', skills: [] });
      return;
    }
    logger.warn('No skills/ or .agents/skills/ directory found in current workspace.');
    return;
  }

  const skills = discoverSkills(workspaceRoot);

  if (options.json) {
    logger.rawJson({
      status: 'SUCCESS',
      count: skills.length,
      skills,
    });
    return;
  }

  logger.banner();
  logger.info(`Tailor Engineering Skills (${skills.length} available):`);
  console.log('');
  for (const s of skills) {
    const syncBadge = s.syncedToAgents ? '✔ synced' : '⚠ not synced';
    const validBadge = s.valid ? 'spec:OK' : 'spec:ERR';
    console.log(`  • ${s.name.padEnd(25)} [${syncBadge}] [${validBadge}]`);
    console.log(`    ${s.description}`);
  }
  console.log('');
  logger.info('Use `tailor skills info <name>` to view detailed directives for any skill.');
  logger.info('Use `tailor skills validate` to check Agent Skills (agentskills.io) compliance.');
  logger.info('Use `tailor skills sync` to synchronize all skills into .agents/skills/.');
}
