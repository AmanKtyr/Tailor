import { describe, it, expect } from 'vitest';
import { parseFrontmatter, validateSkillFrontmatter } from '../../src/utils/frontmatter.js';

describe('Frontmatter Parser & Validator', () => {
  it('parses valid YAML frontmatter', () => {
    const raw = `---
name: sample-skill
description: A sample test skill
---
# Content Body`;

    const parsed = parseFrontmatter(raw);
    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.data).toEqual({ name: 'sample-skill', description: 'A sample test skill' });
    expect(parsed.content.trim()).toBe('# Content Body');
  });

  it('validates compliant SKILL.md files', () => {
    const validRaw = `---
name: tailor-core
description: Core Tailor operational skill
---
# Body`;
    const result = validateSkillFrontmatter(validRaw, 'skills/tailor-core/SKILL.md');
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.manifest?.name).toBe('tailor-core');
  });

  it('flags invalid skill names that violate lowercase-hyphenated standard', () => {
    const invalidRaw = `---
name: Invalid_Skill_Name!
description: Some description
---
# Body`;
    const result = validateSkillFrontmatter(invalidRaw, 'skills/bad/SKILL.md');
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('lowercase-hyphenated'))).toBe(true);
  });

  it('enforces agentskills.io directory match, length limits, and optional fields', () => {
    const mismatchRaw = `---
name: other-name
description: Valid description. Use when testing.
---
# Body`;
    const mismatch = validateSkillFrontmatter(mismatchRaw, 'skills/expected-name/SKILL.md');
    expect(mismatch.valid).toBe(false);
    expect(mismatch.errors.some((e) => e.includes('must match its parent directory'))).toBe(true);

    const longDesc = 'x'.repeat(1025);
    const overLimitRaw = `---
name: valid-skill
description: ${longDesc}
compatibility: ${'y'.repeat(501)}
---
# Body`;
    const overLimit = validateSkillFrontmatter(overLimitRaw, 'skills/valid-skill/SKILL.md');
    expect(overLimit.valid).toBe(false);
    expect(overLimit.errors.some((e) => e.includes('1024'))).toBe(true);
    expect(overLimit.errors.some((e) => e.includes('500'))).toBe(true);

    const fullValidRaw = `---
name: full-skill
description: Full spec compliant skill. Use when validating.
license: MIT
compatibility: Node.js 18+
metadata:
  author: tailor
  version: "1.0.0"
allowed-tools: Bash ReadFile
---
# Body`;
    const fullValid = validateSkillFrontmatter(fullValidRaw, 'skills/full-skill/SKILL.md');
    expect(fullValid.valid).toBe(true);
    expect(fullValid.warnings).toHaveLength(0);
    expect(fullValid.manifest?.license).toBe('MIT');
    expect(fullValid.manifest?.allowedTools).toBe('Bash ReadFile');
  });
});
