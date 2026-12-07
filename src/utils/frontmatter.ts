import * as path from 'node:path';
import yaml from 'js-yaml';
import { SkillManifest } from '../core/types.js';

export interface ParsedFrontmatter<T = Record<string, unknown>> {
  data: T;
  content: string;
  hasFrontmatter: boolean;
}

export interface SkillValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  manifest?: SkillManifest;
}

interface RawSkillFrontmatter {
  name?: unknown;
  description?: unknown;
  license?: unknown;
  compatibility?: unknown;
  metadata?: unknown;
  'allowed-tools'?: unknown;
}

const SKILL_NAME_REGEX = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_SKILL_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const MAX_COMPATIBILITY_LENGTH = 500;
const RECOMMENDED_MAX_BODY_LINES = 500;

export function parseFrontmatter<T = Record<string, unknown>>(rawContent: string): ParsedFrontmatter<T> {
  const normalized = rawContent.replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);

  if (!match) {
    return {
      data: {} as T,
      content: normalized,
      hasFrontmatter: false,
    };
  }

  try {
    const parsedData = (yaml.load(match[1]) || {}) as T;
    return {
      data: parsedData,
      content: match[2],
      hasFrontmatter: true,
    };
  } catch {
    return {
      data: {} as T,
      content: normalized,
      hasFrontmatter: false,
    };
  }
}

export function stringifyFrontmatter(data: Record<string, unknown>, content: string): string {
  const yamlString = yaml.dump(data, { lineWidth: 1000, noRefs: true }).trim();
  const normalizedContent = content.replace(/\r\n/g, '\n').trim();
  return `---\n${yamlString}\n---\n\n${normalizedContent}\n`;
}

export function validateSkillFrontmatter(rawContent: string, filePath: string): SkillValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const parsed = parseFrontmatter<RawSkillFrontmatter>(rawContent);

  if (!parsed.hasFrontmatter) {
    errors.push(`Missing YAML frontmatter delimiters (---) in ${filePath}`);
    return { valid: false, errors, warnings };
  }

  const { name, description, license, compatibility, metadata } = parsed.data;
  const allowedTools = parsed.data['allowed-tools'];

  if (typeof name !== 'string' || !name.trim()) {
    errors.push(`Frontmatter in ${filePath} is missing required 'name' field.`);
  } else {
    if (name.length > MAX_SKILL_NAME_LENGTH) {
      errors.push(`Skill name "${name}" exceeds ${MAX_SKILL_NAME_LENGTH} characters (${name.length}).`);
    }
    if (!SKILL_NAME_REGEX.test(name)) {
      errors.push(`Skill name "${name}" should be lowercase-hyphenated (e.g. "tailor-core").`);
    }
    const parentDir = path.basename(path.dirname(filePath));
    if (parentDir && parentDir !== '.' && parentDir !== '/' && parentDir !== '\\' && parentDir !== name) {
      errors.push(`Skill name "${name}" must match its parent directory "${parentDir}".`);
    }
  }

  if (typeof description !== 'string' || !description.trim()) {
    errors.push(`Frontmatter in ${filePath} is missing required 'description' field.`);
  } else {
    if (description.length > MAX_DESCRIPTION_LENGTH) {
      errors.push(`Skill description in ${filePath} exceeds ${MAX_DESCRIPTION_LENGTH} characters (${description.length}).`);
    }
    if (!/\bwhen\b/i.test(description)) {
      warnings.push(`Description in ${filePath} should state when to use the skill (e.g., "Use when...").`);
    }
  }

  if (license !== undefined && (typeof license !== 'string' || !license.trim())) {
    errors.push(`Optional 'license' field in ${filePath} must be a non-empty string.`);
  }

  if (compatibility !== undefined) {
    if (typeof compatibility !== 'string' || !compatibility.trim()) {
      errors.push(`Optional 'compatibility' field in ${filePath} must be a non-empty string.`);
    } else if (compatibility.length > MAX_COMPATIBILITY_LENGTH) {
      errors.push(`Optional 'compatibility' field in ${filePath} exceeds ${MAX_COMPATIBILITY_LENGTH} characters.`);
    }
  }

  if (allowedTools !== undefined && typeof allowedTools !== 'string') {
    errors.push(`Optional 'allowed-tools' field in ${filePath} must be a space-separated string.`);
  }

  if (metadata !== undefined && (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata))) {
    errors.push(`Optional 'metadata' field in ${filePath} must be a key-value mapping.`);
  }

  if (!parsed.content.trim()) {
    errors.push(`Skill body in ${filePath} cannot be empty.`);
  } else {
    const bodyLines = parsed.content.trim().split('\n').length;
    if (bodyLines > RECOMMENDED_MAX_BODY_LINES) {
      warnings.push(`SKILL.md body has ${bodyLines} lines (recommended <= ${RECOMMENDED_MAX_BODY_LINES}); move deep docs to references/.`);
    }
  }

  if (!license) {
    warnings.push(`Consider adding 'license' (e.g., MIT) to ${filePath} for Agent Skills standard completeness.`);
  }

  if (errors.length > 0) {
    return { valid: false, errors, warnings };
  }

  return {
    valid: true,
    errors: [],
    warnings,
    manifest: {
      name: name as string,
      description: description as string,
      path: filePath,
      body: parsed.content,
      license: license as string | undefined,
      compatibility: compatibility as string | undefined,
      allowedTools: allowedTools as string | undefined,
      metadata: parsed.data as Record<string, unknown>,
    },
  };
}
