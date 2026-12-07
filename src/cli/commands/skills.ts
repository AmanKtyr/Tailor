import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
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

export interface SkillLockEntry {
  name: string;
  version: string;
  source: string;
  digest: string;
}

export interface SkillsLockFile {
  lockfileVersion: 1;
  generatedBy: string;
  skills: Record<string, SkillLockEntry>;
}

export interface WellKnownSkillEntry {
  name: string;
  type: 'skill-md';
  description: string;
  url: string;
  digest: string;
}

export interface WellKnownSkillsIndex {
  $schema: string;
  skills: WellKnownSkillEntry[];
}

const SKILL_NAME_REGEX = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DISCOVERY_SCHEMA_URL = 'https://schemas.agentskills.io/discovery/0.2.0/schema.json';

export function computeFileSha256(filePath: string): string {
  const content = fs.readFileSync(filePath);
  return `sha256:${crypto.createHash('sha256').update(content).digest('hex')}`;
}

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

function writeSkillManifests(
  workspaceRoot: string,
  sourceOverrides: Record<string, string> = {}
): { lockfilePath: string; discoveryPath: string } {
  const skills = discoverSkills(workspaceRoot);
  const lockPath = path.join(workspaceRoot, 'skills-lock.json');
  const discoveryDir = path.join(workspaceRoot, '.well-known', 'agent-skills');
  const discoveryPath = path.join(discoveryDir, 'index.json');

  let existingLock: Partial<SkillsLockFile> = {};
  if (fs.existsSync(lockPath)) {
    try {
      existingLock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as Partial<SkillsLockFile>;
    } catch {
      existingLock = {};
    }
  }

  const lockSkills: Record<string, SkillLockEntry> = {};
  const discoverySkills: WellKnownSkillEntry[] = [];

  for (const s of skills) {
    const parsed = parseFrontmatter<{ metadata?: { version?: unknown } }>(fs.readFileSync(s.path, 'utf8'));
    const version =
      parsed.data?.metadata && typeof parsed.data.metadata.version === 'string'
        ? parsed.data.metadata.version
        : '1.0.0';
    const digest = computeFileSha256(s.path);
    const source = sourceOverrides[s.name] || existingLock.skills?.[s.name]?.source || 'local';

    lockSkills[s.name] = {
      name: s.name,
      version,
      source,
      digest,
    };

    const relUrl = '/' + path.relative(workspaceRoot, s.path).replace(/\\/g, '/');
    discoverySkills.push({
      name: s.name,
      type: 'skill-md',
      description: s.description,
      url: relUrl,
      digest,
    });
  }

  const lockPayload: SkillsLockFile = {
    lockfileVersion: 1,
    generatedBy: '@amanktyr/tailor',
    skills: lockSkills,
  };
  fs.writeFileSync(lockPath, JSON.stringify(lockPayload, null, 2) + '\n', 'utf8');

  fs.mkdirSync(discoveryDir, { recursive: true });
  const discoveryPayload: WellKnownSkillsIndex = {
    $schema: DISCOVERY_SCHEMA_URL,
    skills: discoverySkills,
  };
  fs.writeFileSync(discoveryPath, JSON.stringify(discoveryPayload, null, 2) + '\n', 'utf8');

  return { lockfilePath: lockPath, discoveryPath };
}

function copySkillDir(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copySkillDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function collectInstallableSkillDirs(root: string, targetSkill?: string): string[] {
  if (fs.existsSync(path.join(root, 'SKILL.md'))) {
    return [root];
  }

  const candidateBases = [
    path.join(root, 'skills'),
    path.join(root, '.agents', 'skills'),
    root,
  ];

  const found = new Map<string, string>();
  for (const base of candidateBases) {
    if (!fs.existsSync(base)) continue;
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (targetSkill && entry.name !== targetSkill) continue;
      const skillMd = path.join(base, entry.name, 'SKILL.md');
      if (fs.existsSync(skillMd) && !found.has(entry.name)) {
        found.set(entry.name, path.join(base, entry.name));
      }
    }
  }
  return Array.from(found.values());
}

export async function runSkillsCommand(
  workspaceRoot: string,
  action: 'list' | 'sync' | 'info' | 'validate' | 'init' | 'find' | 'check' | 'add' | 'remove',
  skillArg?: string,
  options: SkillsCommandOptions = {}
): Promise<void> {
  logger.configure({ quiet: options.quiet, verbose: options.verbose, json: options.json });

  const skillsDir = path.join(workspaceRoot, 'skills');
  const agentsSkillsDir = path.join(workspaceRoot, '.agents', 'skills');

  if (action === 'sync') {
    const written = syncSkillsToAgentsFolder(workspaceRoot);
    const manifests = writeSkillManifests(workspaceRoot);
    if (options.json) {
      logger.rawJson({
        status: 'SUCCESS',
        syncedCount: written.length,
        files: written,
        lockfile: manifests.lockfilePath,
        discoveryIndex: manifests.discoveryPath,
      });
      return;
    }
    logger.success(`Synchronized ${written.length} files to .agents/skills/`);
    logger.info(`Updated ${path.relative(workspaceRoot, manifests.lockfilePath)} and ${path.relative(workspaceRoot, manifests.discoveryPath)}`);
    return;
  }

  if (action === 'init') {
    if (!skillArg || !SKILL_NAME_REGEX.test(skillArg) || skillArg.length > 64) {
      const msg = 'Provide a valid lowercase-hyphenated skill name (max 64 chars), e.g. `tailor skills init api-testing`.';
      if (options.json) {
        logger.rawJson({ status: 'ERROR', error: msg });
      } else {
        logger.error(msg);
      }
      process.exitCode = 1;
      return;
    }

    const targetDir = path.join(skillsDir, skillArg);
    const targetFile = path.join(targetDir, 'SKILL.md');
    if (fs.existsSync(targetFile)) {
      const msg = `Skill "${skillArg}" already exists at ${targetFile}`;
      if (options.json) {
        logger.rawJson({ status: 'ERROR', error: msg });
      } else {
        logger.error(msg);
      }
      process.exitCode = 1;
      return;
    }

    fs.mkdirSync(targetDir, { recursive: true });
    const title = skillArg
      .split('-')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
    const content = stringifyFrontmatter(
      {
        name: skillArg,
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
      logger.rawJson({ status: 'SUCCESS', name: skillArg, path: targetFile });
      return;
    }
    logger.success(`Scaffolded Agent Skills compliant skill at ${targetFile}`);
    logger.info('Run `tailor skills validate` to verify and `tailor skills sync` to publish to .agents/skills/.');
    return;
  }

  if (action === 'find') {
    const query = (skillArg || '').trim().toLowerCase();
    const allSkills = discoverSkills(workspaceRoot);
    const matches = query
      ? allSkills.filter(
          (s) =>
            s.name.toLowerCase().includes(query) ||
            s.description.toLowerCase().includes(query) ||
            s.resources.scripts.some((f) => f.toLowerCase().includes(query))
        )
      : allSkills;

    if (options.json) {
      logger.rawJson({ status: 'SUCCESS', query, count: matches.length, skills: matches });
      return;
    }

    logger.banner();
    logger.info(`Found ${matches.length} skill(s)${query ? ` matching "${query}"` : ''}:`);
    console.log('');
    for (const s of matches) {
      console.log(`  • ${s.name}`);
      console.log(`    ${s.description}`);
    }
    return;
  }

  if (action === 'add') {
    if (!skillArg) {
      const msg = 'Specify a local path or GitHub repo (e.g. `tailor skills add owner/repo` or `tailor skills add ./my-skill`).';
      if (options.json) logger.rawJson({ status: 'ERROR', error: msg });
      else logger.error(msg);
      process.exitCode = 1;
      return;
    }

    let sourceRoot = path.resolve(workspaceRoot, skillArg);
    let tempCloneDir: string | null = null;
    let requestedSkill: string | undefined;
    let sourceLabel = skillArg;

    if (!fs.existsSync(sourceRoot)) {
      const [repoPart, skillPart] = skillArg.split('@');
      if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repoPart)) {
        const msg = `Source "${skillArg}" not found locally and is not a valid GitHub owner/repo reference.`;
        if (options.json) logger.rawJson({ status: 'ERROR', error: msg });
        else logger.error(msg);
        process.exitCode = 1;
        return;
      }
      requestedSkill = skillPart;
      sourceLabel = `github:${repoPart}`;
      tempCloneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tailor-skill-add-'));
      try {
        execFileSync('git', ['clone', '--depth', '1', `https://github.com/${repoPart}.git`, tempCloneDir], {
          stdio: 'pipe',
        });
        sourceRoot = tempCloneDir;
      } catch (err) {
        fs.rmSync(tempCloneDir, { recursive: true, force: true });
        const msg = `Failed to clone ${repoPart}: ${(err as Error).message}`;
        if (options.json) logger.rawJson({ status: 'ERROR', error: msg });
        else logger.error(msg);
        process.exitCode = 1;
        return;
      }
    }

    try {
      const candidateDirs = collectInstallableSkillDirs(sourceRoot, requestedSkill);
      if (candidateDirs.length === 0) {
        const msg = `No valid SKILL.md found in "${skillArg}".`;
        if (options.json) logger.rawJson({ status: 'ERROR', error: msg });
        else logger.error(msg);
        process.exitCode = 1;
        return;
      }

      const installed: string[] = [];
      const sourceOverrides: Record<string, string> = {};

      for (const dir of candidateDirs) {
        const dirName = path.basename(dir);
        const skillFile = path.join(dir, 'SKILL.md');
        const validation = validateSkillFrontmatter(fs.readFileSync(skillFile, 'utf8'), skillFile);
        if (!validation.valid || !validation.manifest) {
          const msg = `Skill "${dirName}" failed validation: ${validation.errors.join('; ')}`;
          if (options.json) logger.rawJson({ status: 'ERROR', error: msg });
          else logger.error(msg);
          process.exitCode = 1;
          return;
        }
        const targetSkillDir = path.join(skillsDir, validation.manifest.name);
        copySkillDir(dir, targetSkillDir);
        installed.push(validation.manifest.name);
        sourceOverrides[validation.manifest.name] = sourceLabel;
      }

      syncSkillsToAgentsFolder(workspaceRoot);
      writeSkillManifests(workspaceRoot, sourceOverrides);

      if (options.json) {
        logger.rawJson({ status: 'SUCCESS', installed, source: sourceLabel });
        return;
      }
      logger.success(`Installed ${installed.length} skill(s): ${installed.join(', ')}`);
    } finally {
      if (tempCloneDir) {
        fs.rmSync(tempCloneDir, { recursive: true, force: true });
      }
    }
    return;
  }

  if (action === 'remove') {
    if (!skillArg) {
      const msg = 'Specify a skill name to remove: `tailor skills remove <skill-name>`.';
      if (options.json) logger.rawJson({ status: 'ERROR', error: msg });
      else logger.error(msg);
      process.exitCode = 1;
      return;
    }

    const skillPath = path.join(skillsDir, skillArg);
    const agentSkillPath = path.join(agentsSkillsDir, skillArg);
    const existed = fs.existsSync(skillPath) || fs.existsSync(agentSkillPath);

    if (!existed) {
      const msg = `Skill "${skillArg}" is not installed.`;
      if (options.json) logger.rawJson({ status: 'ERROR', error: msg });
      else logger.error(msg);
      process.exitCode = 1;
      return;
    }

    fs.rmSync(skillPath, { recursive: true, force: true });
    fs.rmSync(agentSkillPath, { recursive: true, force: true });
    writeSkillManifests(workspaceRoot);

    if (options.json) {
      logger.rawJson({ status: 'SUCCESS', removed: skillArg });
      return;
    }
    logger.success(`Removed skill "${skillArg}" and updated lockfile/discovery index.`);
    return;
  }

  if (action === 'check') {
    const skills = discoverSkills(workspaceRoot);
    const issues: string[] = [];

    for (const s of skills) {
      if (!s.valid) {
        issues.push(`${s.name}: invalid SKILL.md (${s.errors.join('; ')})`);
      }
      if (!s.syncedToAgents) {
        issues.push(`${s.name}: not synchronized to .agents/skills/`);
      }
    }

    const lockPath = path.join(workspaceRoot, 'skills-lock.json');
    if (!fs.existsSync(lockPath)) {
      issues.push('Missing skills-lock.json (run `tailor skills sync`).');
    } else {
      try {
        const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as SkillsLockFile;
        for (const s of skills) {
          const entry = lock.skills?.[s.name];
          if (!entry) {
            issues.push(`${s.name}: missing from skills-lock.json`);
          } else if (entry.digest !== computeFileSha256(s.path)) {
            issues.push(`${s.name}: SHA-256 digest mismatch in skills-lock.json`);
          }
        }
      } catch {
        issues.push('skills-lock.json is malformed JSON.');
      }
    }

    const discoveryPath = path.join(workspaceRoot, '.well-known', 'agent-skills', 'index.json');
    if (!fs.existsSync(discoveryPath)) {
      issues.push('Missing .well-known/agent-skills/index.json (run `tailor skills sync`).');
    } else {
      try {
        const index = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as WellKnownSkillsIndex;
        const byName = new Map(index.skills.map((entry) => [entry.name, entry]));
        for (const s of skills) {
          const entry = byName.get(s.name);
          if (!entry) {
            issues.push(`${s.name}: missing from .well-known/agent-skills/index.json`);
          } else if (entry.digest !== computeFileSha256(s.path)) {
            issues.push(`${s.name}: SHA-256 digest mismatch in .well-known/agent-skills/index.json`);
          }
        }
      } catch {
        issues.push('.well-known/agent-skills/index.json is malformed JSON.');
      }
    }

    if (issues.length > 0) {
      process.exitCode = 1;
    }

    if (options.json) {
      logger.rawJson({
        status: issues.length === 0 ? 'SUCCESS' : 'DRIFT_DETECTED',
        skillCount: skills.length,
        issueCount: issues.length,
        issues,
      });
      return;
    }

    if (issues.length === 0) {
      logger.success(`All ${skills.length} skill(s) pass spec, sync, lockfile, and .well-known discovery checks.`);
    } else {
      logger.error(`Skill integrity check failed with ${issues.length} issue(s):`);
      for (const issue of issues) {
        console.log(`  ✖ ${issue}`);
      }
      logger.info('Run `tailor skills sync` to regenerate .agents/skills/, skills-lock.json, and .well-known/agent-skills/index.json.');
    }
    return;
  }

  if (action === 'validate') {
    const allSkills = discoverSkills(workspaceRoot);
    const targets = skillArg ? allSkills.filter((s) => s.name === skillArg) : allSkills;

    if (targets.length === 0) {
      const msg = skillArg
        ? `Skill "${skillArg}" not found in skills/ or .agents/skills/.`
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
    if (!skillArg) {
      logger.error('Please specify a skill name: tailor skills info <skill-name>');
      process.exitCode = 1;
      return;
    }

    const skillDir = path.join(skillsDir, skillArg);
    const agentSkillDir = path.join(agentsSkillsDir, skillArg);
    const targetDir = fs.existsSync(path.join(skillDir, 'SKILL.md'))
      ? skillDir
      : fs.existsSync(path.join(agentSkillDir, 'SKILL.md'))
        ? agentSkillDir
        : null;

    if (!targetDir) {
      logger.error(`Skill "${skillArg}" not found in skills/ or .agents/skills/`);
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
        name: parsed.data.name || skillArg,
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
    logger.info(`Skill: ${parsed.data.name || skillArg}`);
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
  logger.info('Use `tailor skills validate` or `tailor skills check` to verify spec, lockfile, and discovery integrity.');
  logger.info('Use `tailor skills sync` to synchronize .agents/skills/, skills-lock.json, and .well-known/agent-skills/index.json.');
}
